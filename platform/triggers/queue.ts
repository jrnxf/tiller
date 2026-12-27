import {
  Logger,
  makeWorkerUtils,
  parseCrontab,
  run,
  type Runner,
  type TaskList,
  type WorkerEvents,
} from "graphile-worker"
// The queue (graphile-worker) inside the service (spec 5.5, 5.9). It runs
// in this process through the library API, with one worker. It runs the tasks
// of automations, and the tasks and the cron lines that the agents in code
// add (./engine-tasks.ts). Its cron backfills the slots of a short stop.
//
// Start order matters:
// 1. Take the single-process lock. A held lock means that a live service
//    runs on this database, and the start fails.
// 2. Release the jobs of dead workers. With the lock held, every job that a
//    worker holds belongs to a process that is gone (spec 5.5: only one
//    service process exists). The queue keeps such a job locked for 4 hours.
// 3. Read the last heartbeat, and run the hook `beforeSlots` (the recovery of
//    the runs of the last process).
// 4. Start the queue. Its cron backfills the slots inside the window and
//    reports the time it started. The slots between the heartbeat and that
//    time that the window does not cover become the missed entries.
// 5. Write a new heartbeat, only after the missed entries are stored. A start
//    that fails before this step leaves the old heartbeat, so the next start
//    still sees the whole outage. The stop writes one only after this step.
import { EventEmitter } from "node:events"

import { handleAutomationEvents } from "../automations/settle"
import { AUTOMATION_EVENTS_TASK } from "../db/automation-jobs"
import { repairAutomationJobs } from "../db/automation-runs"
import { createDb, type Db } from "../db/pool"
import {
  listJobLockers,
  readHeartbeat,
  tryServiceLock,
  writeHeartbeat,
  type MissedSlots,
} from "../db/triggers"
import {
  AUTOMATION_ASK_TASK,
  AUTOMATION_EXPIRE_TASK,
  AUTOMATION_TASK,
  handleAutomation,
  handleAutomationAsk,
  handleAutomationExpire,
  type AutomationDeps,
} from "./automation"
import { handleReminder, REMINDER_TASK, type ReminderDeps } from "./reminder"

import type { NotificationChannel } from "../notify/channel"

const DEFAULT_HEARTBEAT_MS = 15_000
const DEFAULT_POLL_MS = 2_000
// The queue reports that cron started after the backfill. A start that takes
// longer than this has a problem that the caller must see.
const CRON_START_TIMEOUT_MS = 30_000

// The names show in pg_stat_activity.
const QUEUE_APP = "tiller-queue"
const LOCK_APP = "tiller-queue-lock"

/** What the agents in code add to the queue, for one start. */
export type EngineTasks = {
  /** The handler of each task, by the name of the task. */
  tasks: TaskList
  /**
   * The cron lines, one per line. It runs just before the queue starts, so a
   * bad line stops the start and leaves the old heartbeat.
   */
  crontab(): string
  /** Starts the run of a wake reminder. */
  wake: Pick<ReminderDeps, "registry" | "submit">
  /**
   * Stores the slots that no job covers. `now` is the time the cron started,
   * so it runs after that.
   */
  recordMissed(range: { lastBeat: Date; now: Date }): Promise<MissedSlots[]>
  /** The stop began: a task starts no more work beside the worker. */
  close(): void
  /** Resolves when the work beside the worker has ended. */
  settled(): Promise<void>
}

export type TriggerOptions = {
  databaseUrl: string
  db: Db
  /** With none, the queue runs the tasks of automations only. */
  engine?: EngineTasks
  /** Milliseconds between two heartbeats. The default is 15 000. */
  heartbeatMs?: number
  /** Milliseconds between two polls of the queue. The default is 2 000. */
  pollIntervalMs?: number
  /**
   * Runs once the lock is held and the dead workers are released, and
   * before the queue starts. No slot submits a run before it ends, so the
   * recovery of the executor goes first and the recovered runs keep their
   * place in the queue for a live slot.
   */
  beforeSlots?: () => Promise<void>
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
  /** The missed entries that this start stored. */
  readonly missed: readonly MissedSlots[]
  /** Stops the queue and the heartbeat and closes the connections. */
  stop(): Promise<void>
}

// With no agents, a wake reminder finds no agent and ends as failed.
const noWake: EngineTasks["wake"] = {
  registry: { getAgent: () => undefined },
  submit: () => Promise.reject(new Error("The service has no agents.")),
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function startTriggers(
  options: TriggerOptions,
): Promise<Triggers> {
  const { db, engine } = options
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
      engine?.close()
      if (timer) clearInterval(timer)
      try {
        await beating
        await runner?.stop()
      } finally {
        await engine?.settled()
        await queueDb.close()
        // The last heartbeat is the moment of the stop, so a short stop
        // shows no gap to the next start. A start that failed has stored no
        // heartbeat, and the stop keeps the old one, so the outage stays.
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

    const lastBeat = await readHeartbeat(db)
    await options.beforeSlots?.()

    const events = new EventEmitter() as WorkerEvents
    const cronStarted = new Promise<Date>((resolve) => {
      events.once("cron:started", ({ start }) => resolve(start))
    })

    runner = await run({
      // One worker is enough: a task only starts a run and returns.
      concurrency: 1,
      pgPool: pool,
      noHandleSignals: true,
      pollInterval: options.pollIntervalMs ?? DEFAULT_POLL_MS,
      events,
      logger: new Logger(() => (level, message) => {
        if (level === "warning" || level === "error") log(message)
      }),
      parsedCronItems: parseCrontab(engine?.crontab() ?? ""),
      taskList: {
        ...engine?.tasks,
        // A throw makes the queue run the job again later, so a fire that a
        // stop cut short still fires (reminders spec 4.5).
        [REMINDER_TASK]: async (payload, helpers) => {
          await handleReminder(
            {
              db,
              ...(engine?.wake ?? noWake),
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

    let startTimer: ReturnType<typeof setTimeout> | undefined
    const start = await Promise.race([
      cronStarted,
      new Promise<never>((_, reject) => {
        startTimer = setTimeout(
          () => reject(new Error("The queue cron did not start in time.")),
          CRON_START_TIMEOUT_MS,
        )
      }),
    ]).finally(() => clearTimeout(startTimer))

    const missed =
      engine && lastBeat
        ? await engine.recordMissed({ lastBeat, now: start })
        : []
    await writeHeartbeat(db, new Date())
    started = true

    timer = setInterval(() => {
      beating = beating.then(() =>
        writeHeartbeat(db, new Date()).catch((error: unknown) =>
          log(`The heartbeat failed: ${describeError(error)}`),
        ),
      )
    }, heartbeatMs)

    return { missed, stop }
  } catch (error) {
    await stop().catch(() => undefined)
    throw error
  }
}
