import { Logger, makeWorkerUtils, run, type Runner } from "graphile-worker"

// The queue (graphile-worker) inside the service (spec 5.5, 5.9). It runs
// in this process through the library API, with one worker. It runs the tasks
// of automations and the old reminders, and it has no cron line.
//
// The database of an older version can hold jobs and cron lines of the agents
// in code. The queue asks only for the jobs of the tasks below, so such a job
// waits with no try and no error, and holds up no other job. Measured in
// docs/specs/remove-agents-in-code/issues/13-the-engine-no-longer-starts.md.
//
// Start order matters:
// 1. Take the single-process lock. A held lock means that a live service
//    runs on this database, and the start fails.
// 2. Release the jobs of dead workers. With the lock held, every job that a
//    worker holds belongs to a process that is gone (spec 5.5: only one
//    service process exists). The queue keeps such a job locked for 4 hours.
// 3. Start the queue, then write the first heartbeat. A start that fails
//    writes none. `tiller reset` reads it, to see that a service runs.
import { handleAutomationEvents } from "../automations/settle"
import { AUTOMATION_EVENTS_TASK } from "../db/automation-jobs"
import { repairAutomationJobs } from "../db/automation-runs"
import { createDb, type Db } from "../db/pool"
import { listJobLockers, tryServiceLock, writeHeartbeat } from "../db/triggers"
import {
  AUTOMATION_ASK_TASK,
  AUTOMATION_EXPIRE_TASK,
  AUTOMATION_TASK,
  handleAutomation,
  handleAutomationAsk,
  handleAutomationExpire,
  type AutomationDeps,
} from "./automation"
import { handleReminder, REMINDER_TASK } from "./reminder"

import type { NotificationChannel } from "../notify/channel"

const DEFAULT_HEARTBEAT_MS = 15_000
const DEFAULT_POLL_MS = 2_000

// The names show in pg_stat_activity.
const QUEUE_APP = "tiller-queue"
const LOCK_APP = "tiller-queue-lock"

export type TriggerOptions = {
  databaseUrl: string
  db: Db
  /** Milliseconds between two heartbeats. The default is 15 000. */
  heartbeatMs?: number
  /** Milliseconds between two polls of the queue. The default is 2 000. */
  pollIntervalMs?: number
  /** The act, the limits and the mailbox listener of automations. */
  automations?: Pick<
    AutomationDeps,
    "act" | "limits" | "onMailboxChange" | "isWatched"
  >
  /** The push channel of reminders. Undefined when push is not set up. */
  channel?: NotificationChannel
  log?: (message: string) => void
}

export type Triggers = {
  /** Stops the queue and the heartbeat and closes the connections. */
  stop(): Promise<void>
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function startTriggers(
  options: TriggerOptions,
): Promise<Triggers> {
  const { db } = options
  const log = options.log ?? ((message: string) => console.warn(message))
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS

  // A lost lock lets a new start free the jobs of this queue and run them
  // again, so the queue stops. The runs that it started go on.
  const lock = await tryServiceLock(options.databaseUrl, LOCK_APP, () => {
    log("The queue lock connection ended, so the queue stops.")
    void stop().catch((error: unknown) =>
      log(`The stop of the queue failed: ${describeError(error)}`),
    )
  })
  if (!lock) {
    throw new Error(
      "Another service instance holds the queue lock on this database.",
    )
  }
  // Five connections are enough: one worker, the cron loop and the listener.
  const queueDb = createDb(options.databaseUrl, {
    onError: (error) => log(`Queue pool error: ${error.message}`),
    pool: { application_name: QUEUE_APP, max: 5 },
  })
  const { pool } = queueDb
  // The queue checks for this listener. Without it a client error crashes.
  pool.on("connect", (client) =>
    client.on("error", (error) => log(`Queue client error: ${error.message}`)),
  )
  let runner: Runner | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  // The writes of the heartbeat go one after the other, so that the write of
  // the stop is the last one.
  let beating: Promise<void> = Promise.resolve()
  // True once the first heartbeat of this start is written.
  let started = false
  let stopped: Promise<void> | undefined
  const upSince = new Date()

  const stop = (): Promise<void> => {
    stopped ??= (async () => {
      if (timer) clearInterval(timer)
      try {
        await beating
        await runner?.stop()
      } finally {
        await queueDb.close()
        // The last heartbeat is the moment of the stop. A start that failed
        // has written none, and the stop writes none for it.
        if (started) await writeHeartbeat(db, new Date()).catch(() => undefined)
        await lock.release()
      }
    })()
    return stopped
  }

  try {
    // The library makes its schema on first use. The unlock needs it.
    const utils = await makeWorkerUtils({ pgPool: pool })
    try {
      // The queue locks a job with the random id of its worker pool, and
      // gives no way to set it, so the lock ids are read from the jobs.
      const dead = await listJobLockers(db)
      if (dead.length > 0) await utils.forceUnlockWorkers(dead)
      await repairAutomationJobs(db)
    } finally {
      await utils.release()
    }

    runner = await run({
      // One worker is enough: a task only starts a run and returns.
      concurrency: 1,
      pgPool: pool,
      noHandleSignals: true,
      pollInterval: options.pollIntervalMs ?? DEFAULT_POLL_MS,
      logger: new Logger(() => (level, message) => {
        if (level === "warning" || level === "error") log(message)
      }),
      // With no value, the library reads a `crontab` file of the working folder.
      parsedCronItems: [],
      taskList: {
        // A throw makes the queue run the job again later, so a fire that a
        // stop cut short still fires (reminders spec 4.5).
        [REMINDER_TASK]: async (payload, helpers) => {
          await handleReminder(
            {
              db,
              channel: options.channel,
              lastAttempt: helpers.job.attempts >= helpers.job.max_attempts,
            },
            payload,
          )
        },
        // A throw makes the queue run the job again later.
        [AUTOMATION_TASK]: async (payload, helpers) => {
          await handleAutomation(
            {
              ...options.automations,
              upSince,
              db,
              channel: options.channel,
              log,
              lastAttempt: helpers.job.attempts >= helpers.job.max_attempts,
            },
            payload,
          )
        },
        // The events of GitHub that wait for a run of their automation.
        [AUTOMATION_EVENTS_TASK]: async (payload, helpers) => {
          await handleAutomationEvents(
            {
              ...options.automations,
              upSince,
              db,
              channel: options.channel,
              log,
              lastAttempt: helpers.job.attempts >= helpers.job.max_attempts,
            },
            payload,
          )
        },
        [AUTOMATION_EXPIRE_TASK]: async (payload) => {
          await handleAutomationExpire(
            {
              ...options.automations,
              upSince,
              db,
              channel: options.channel,
              log,
            },
            payload,
          )
        },
        [AUTOMATION_ASK_TASK]: async (payload) => {
          await handleAutomationAsk(
            { ...options.automations, db, channel: options.channel, log },
            payload,
          )
        },
      },
    })

    await writeHeartbeat(db, new Date())
    started = true

    timer = setInterval(() => {
      beating = beating.then(() =>
        writeHeartbeat(db, new Date()).catch((error: unknown) =>
          log(`The heartbeat failed: ${describeError(error)}`),
        ),
      )
    }, heartbeatMs)

    return { stop }
  } catch (error) {
    await stop().catch(() => undefined)
    throw error
  }
}
