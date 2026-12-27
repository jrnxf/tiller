// The fire task of reminders (reminders spec 4.5). The queue runs the job of
// a reminder at its time. A push sends its text through the notification
// channel, and no model runs. A wake starts a fresh run of its agent, run B,
// which passes the normal admission. The row decides, not the job: a job
// whose row is no longer pending does nothing.
import { z } from "zod"

import {
  getReminder,
  lockPendingReminderIn,
  markReminderEnded,
  markReminderFiredIn,
  REMINDER_TASK,
  type ReminderRecord,
} from "../db/reminders"
import { inTransaction } from "../db/transaction"
import {
  checkWakeInput,
  checkWakeRepository,
  reminderLimits,
} from "../reminders/check"
import { RunRejectedError, type Executor } from "../runs/executor"

import type { Db } from "../db/pool"
import type { NotificationChannel } from "../notify/channel"
import type { Registry } from "../registry"

export { REMINDER_TASK }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// A push that fires later than this says how late it is. The queue polls
// every few seconds, so a short delay is normal.
const LATE_AFTER_MS = MINUTE

// A move of a reminder whose job runs at that moment adds a new job and
// leaves the old one to finish. The old one finds the row due later than now
// and leaves it to the new job. A move sets a time at least a minute ahead,
// so this slack only covers the gap between the two clocks.
const EARLY_SLACK_MS = MINUTE

// The page of the reminders, for a push with no URL of its own.
const REMINDERS_PAGE = "/schedule"

const payloadSchema = z.object({ id: z.uuid() })

export type ReminderDeps = {
  db: Db
  registry: Pick<Registry, "getAgent">
  submit: Executor["submit"]
  /** The push channel. Undefined when push is not set up. */
  channel?: NotificationChannel
  /** The clock. A test sets it. */
  now?: () => Date
  /**
   * True on the last try of the queue. A fire that fails then ends the
   * reminder as `failed`, so it does not stay pending for good.
   */
  lastAttempt?: boolean
}

export type ReminderOutcome =
  /** The row is gone or not pending: a cancel, or a fire that already ended. */
  | "skipped"
  /** The row was moved later, and its new job fires it. */
  | "early"
  | "fired"
  | "missed"
  | "failed"

/** A delay as the UI writes it: `18m`, `3h`, `2d`. */
export function lateWords(ms: number): string {
  if (ms >= DAY) return `${Math.floor(ms / DAY)}d`
  if (ms >= HOUR) return `${Math.floor(ms / HOUR)}h`
  return `${Math.max(1, Math.floor(ms / MINUTE))}m`
}

async function push(
  deps: ReminderDeps,
  title: string,
  body: string,
  url: string,
): Promise<void> {
  await deps.channel?.send({ title, body, url })
}

/**
 * Ends a wake as missed or failed, and tells the owner why. The push holds
 * the text of the reminder, never its note (owner decision 6).
 */
async function endWake(
  deps: ReminderDeps,
  reminder: ReminderRecord,
  status: "missed" | "failed",
  failure: string,
): Promise<ReminderOutcome> {
  if (!(await markReminderEnded(deps.db, reminder.id, status, failure))) {
    return "skipped"
  }
  const agent = reminder.agentId ?? "an agent"
  await push(
    deps,
    status === "missed" ? "Reminder missed" : "Reminder failed",
    status === "missed"
      ? `Missed reminder for ${agent}: ${reminder.text}`
      : `The reminder for ${agent} failed: ${failure}`,
    REMINDERS_PAGE,
  )
  return status
}

/**
 * The row changed while the fire ran: a cancel, a move or a fire of another
 * job. The fire stores nothing.
 */
class ReminderChanged extends Error {}

/** Throws when the locked row is gone or moved later than now. */
async function lockForFire(
  client: Parameters<typeof lockPendingReminderIn>[0],
  id: string,
  now: Date,
): Promise<ReminderRecord> {
  const row = await lockPendingReminderIn(client, id)
  if (row === null || isEarly(row, now)) throw new ReminderChanged()
  return row
}

function isEarly(reminder: ReminderRecord, now: Date): boolean {
  return reminder.fireAt.getTime() - now.getTime() > EARLY_SLACK_MS
}

async function firePush(
  deps: ReminderDeps,
  reminder: ReminderRecord,
  late: number,
  now: Date,
): Promise<ReminderOutcome> {
  const channel = deps.channel
  if (channel === undefined) {
    const ended = await markReminderEnded(
      deps.db,
      reminder.id,
      "failed",
      "Push is not set up on the service, so the reminder could not be sent.",
    )
    return ended ? "failed" : "skipped"
  }
  // The send happens under the lock of the row, so a cancel waits for it. A
  // crash after the send and before the commit sends the push again on the
  // retry: a second push is better than none.
  await inTransaction(deps.db, async (client) => {
    await lockForFire(client, reminder.id, now)
    // A push never expires: its text stays useful (spec 4.5).
    await channel.send({
      title: "Reminder",
      body:
        late > LATE_AFTER_MS
          ? `${reminder.text} (late by ${lateWords(late)})`
          : reminder.text,
      url: reminder.url ?? REMINDERS_PAGE,
    })
    await markReminderFiredIn(client, reminder.id, { at: now, runId: null })
  })
  return "fired"
}

// A reason of the executor that can pass: the service stops, or GitHub did
// not answer. The queue tries the job again.
const passingRejections = new Set(["closed", "unavailable"])

async function fireWake(
  deps: ReminderDeps,
  reminder: ReminderRecord,
  late: number,
  now: Date,
): Promise<ReminderOutcome> {
  const agentId = reminder.agentId ?? ""
  if (late > reminderLimits.catchUpMs) {
    return endWake(
      deps,
      reminder,
      "missed",
      `It was due ${lateWords(late)} ago, past the catch-up window of ${lateWords(reminderLimits.catchUpMs)}.`,
    )
  }
  // A deploy can change the agent between the set and the fire (owner
  // decision 8): its input, or whether it has a fixed repository.
  const agent = deps.registry.getAgent(agentId)
  let input
  let repository
  try {
    input = checkWakeInput(agentId, agent, reminder.input ?? undefined)
    repository = checkWakeRepository(
      agentId,
      agent,
      reminder.repository ?? undefined,
    )
  } catch (error) {
    return endWake(deps, reminder, "failed", describe(error))
  }
  try {
    // At most once: the run and the mark commit in one transaction, under
    // the lock of the row. A crash before the commit stores neither, and a
    // retry after it finds the row fired.
    await deps.submit(
      {
        agentId,
        trigger: {
          kind: "reminder",
          detail: { reminderId: reminder.id, late },
        },
        ...(input === null ? {} : { input }),
        ...(repository === null ? {} : { repository }),
      },
      {
        before: async (client) => {
          await lockForFire(client, reminder.id, now)
        },
        after: (client, run) =>
          markReminderFiredIn(client, reminder.id, { at: now, runId: run.id }),
      },
    )
  } catch (error) {
    if (
      error instanceof RunRejectedError &&
      !passingRejections.has(error.reason)
    ) {
      return endWake(deps, reminder, "failed", error.message)
    }
    throw error
  }
  return "fired"
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The task of the job of one reminder. */
export async function handleReminder(
  deps: ReminderDeps,
  rawPayload: unknown,
): Promise<ReminderOutcome> {
  const { id } = payloadSchema.parse(rawPayload)
  const reminder = await getReminder(deps.db, id)
  if (reminder === null || reminder.status !== "pending") return "skipped"
  const now = (deps.now ?? (() => new Date()))()
  if (isEarly(reminder, now)) return "early"
  const late = Math.max(0, now.getTime() - reminder.fireAt.getTime())
  try {
    return reminder.kind === "push"
      ? await firePush(deps, reminder, late, now)
      : await fireWake(deps, reminder, late, now)
  } catch (error) {
    // A cancel or a move during the fire of a push or a wake: the new state
    // of the row wins, and the last try must not mark it failed.
    if (error instanceof ReminderChanged) return "skipped"
    if (!deps.lastAttempt) throw error
    // The queue gives up after this try. The row says why, and the owner
    // gets a push if the channel works.
    const failure = `The fire failed on each try. The last error: ${describe(error)}`
    if (!(await markReminderEnded(deps.db, reminder.id, "failed", failure))) {
      return "skipped"
    }
    await push(
      deps,
      "Reminder failed",
      `The reminder "${reminder.text}" failed: ${failure}`,
      REMINDERS_PAGE,
    ).catch(() => undefined)
    return "failed"
  }
}
