// What the agents in code added to the queue. The queue (./queue.ts) takes it
// no longer, so nothing runs these tasks: the slots of the
// schedules, the runs of findings, the ticket loop, the sweep of the pull
// requests, and the wake of the old reminders.
import { proposeTask, type ProposeJob } from "../db/ticket-watches"
import {
  PULL_STATES_TASK,
  pullStatesCrontab,
  sweepPullStates,
  type PullReader,
} from "../runs/pull-states"
import {
  DISPATCH_TASK,
  dispatchCrontab,
  dispatchTickets,
  type DispatchDeps,
} from "../tickets/dispatch"
import { proposeSpec } from "../tickets/watch"
import { FINDING_TASK, handleFindingJob } from "./finding"
import { createWake } from "./reminder-wake"
import {
  crontabFor,
  handleSlot,
  recordMissedSlots,
  SCHEDULE_TASK,
} from "./schedule"

import type { TaskList } from "graphile-worker"

import type { Db } from "../db/pool"
import type { MissedSlots } from "../db/triggers"
import type { Registry } from "../registry"
import type { Executor } from "../runs/executor"
import type { Wake } from "./reminder"

/** The tasks of the agents in code, for one start of a queue. */
export type EngineTasks = {
  /** The handler of each task, by the name of the task. */
  tasks: TaskList
  /** The cron lines, one per line. */
  crontab(): string
  /** The start of a wake. */
  wake: Wake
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

export type EngineTaskOptions = {
  db: Db
  registry: Registry
  executor: Pick<Executor, "submit">
  /**
   * The ticket dispatcher (ticket loop spec 5.2). With none, the GitHub App
   * or the owner login is not set, and the queue has no dispatcher line.
   */
  tickets?: Pick<
    DispatchDeps,
    "reader" | "specs" | "executor" | "ownerLogin" | "channel" | "pickModel"
  >
  /**
   * The pull request read of the sweep (run outcomes spec 5.1). With none,
   * the GitHub App is not set, and the queue has no sweep line.
   */
  pullReader?: PullReader
  log?: (message: string) => void
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The tasks for one start of the queue. A stop ends them for good. */
export function engineTasks(options: EngineTaskOptions): EngineTasks {
  const { db, registry, executor, tickets, pullReader } = options
  const log = options.log ?? ((message: string) => console.warn(message))
  let stopped = false
  // The tick of the ticket dispatcher runs beside the worker, not in it. It
  // reads GitHub, which can take a minute, and a schedule slot that waited
  // behind it would count as missed. A fire while a tick runs is skipped.
  let dispatching: Promise<void> | undefined
  // The messages of the last tick. A tick logs a message only when the last
  // one did not, so a lasting state gives one line, not one each minute.
  let lastSaid = new Set<string>()
  // A propose that a webhook scheduled runs beside the worker too, as it
  // reads GitHub and can ask the model router. It waits for the tick in
  // hand, and a tick waits for it, so two of them never propose one spec
  // at once.
  let proposing: Promise<void> = Promise.resolve()
  // The pull request sweep runs beside the worker too, as it reads GitHub. A
  // fire while a sweep runs is skipped.
  let sweeping: Promise<void> | undefined

  return {
    crontab: () =>
      [
        crontabFor(registry),
        tickets ? dispatchCrontab : "",
        pullReader ? pullStatesCrontab : "",
      ]
        .filter((line) => line !== "")
        .join("\n"),
    tasks: {
      [SCHEDULE_TASK]: async (payload) => {
        await handleSlot(
          { db, registry, submit: (input) => executor.submit(input) },
          payload,
        )
      },
      // A throw makes the queue run the job again later. The job checks
      // the finding each time, so a retry starts no second run.
      [FINDING_TASK]: async (payload) => {
        await handleFindingJob(
          {
            db,
            registry,
            submit: (input, lock) => executor.submit(input, lock),
            log,
          },
          payload,
        )
      },
      [proposeTask]: (payload) => {
        if (!tickets || stopped) return
        const job = payload as ProposeJob
        const tick = dispatching
        proposing = proposing
          .then(() => tick)
          .then(() =>
            proposeSpec(
              { db, registry, log, ...tickets },
              {
                repository: job.repository,
                specIssue: job.specIssue,
              },
            ),
          )
          .then(
            () => undefined,
            (error: unknown) =>
              log(
                `The propose of ${job.repository}#${job.specIssue} failed: ${describeError(error)}`,
              ),
          )
      },
      [DISPATCH_TASK]: () => {
        if (!tickets || dispatching || stopped) return
        const said = new Set<string>()
        const quiet = (message: string) => {
          said.add(message)
          if (!lastSaid.has(message)) log(message)
        }
        dispatching = proposing
          .then(() =>
            dispatchTickets({
              db,
              registry,
              log: quiet,
              ...tickets,
            }),
          )
          .then(
            () => undefined,
            (error: unknown) =>
              log(`The ticket dispatcher failed: ${describeError(error)}`),
          )
          .finally(() => {
            lastSaid = said
            dispatching = undefined
          })
      },
      // With no GitHub App, the sweep is not a task at all.
      ...(pullReader === undefined
        ? {}
        : {
            [PULL_STATES_TASK]: () => {
              if (sweeping || stopped) return
              sweeping = sweepPullStates({ db, read: pullReader, log })
                .catch((error: unknown) =>
                  log(`The pull request sweep failed: ${describeError(error)}`),
                )
                .finally(() => {
                  sweeping = undefined
                })
            },
          }),
    },
    wake: createWake({ registry, executor }),
    recordMissed: (range) => recordMissedSlots({ db, registry }, range),
    close() {
      stopped = true
    },
    async settled() {
      await dispatching
      await proposing
      await sweeping
    },
  }
}
