// The fire task of automations (automations spec 5.3 and 5.5). An active
// automation has one job in the queue, for its next due time. One transaction
// holds the whole fire: the claim of the due time, the next job, the checks
// and the act. So a fire that a stop cuts short leaves nothing behind, and
// the queue runs it again. A fire that committed never runs again.
//
// Due times that pass while the service is off, or while the runner is away,
// fold: the newest one can start a run, and the others are one missed row.
import { randomUUID } from "node:crypto"
import { z } from "zod"

import { actReminder } from "../automations/act-reminder"
import { actRun } from "../automations/act-run"
import { publishAutomationChange } from "../automations/changes"
import { lateWords } from "../automations/late"
import { defaultLimits, type AutomationLimits } from "../automations/limits"
import { LATE_AFTER_MS, trackRunIn, type Tracked } from "../automations/track"
import { dueTimesUntil, nextDueTimes } from "../automations/trigger"
import {
  addAskJobIn,
  addExpireJobIn,
  ASK_AGAIN_MS,
  AUTOMATION_ASK_TASK,
  AUTOMATION_EXPIRE_TASK,
  wakeEventsIn,
} from "../db/automation-jobs"
import {
  addPassedIn,
  armNextIn,
  claimRunIn,
  endReminderIn,
  endRunNowJobIn,
  failRunIn,
  lockAutomationIn,
  readCommandIn,
  readOpenRunIn,
  readRunIn,
  readRunnerIn,
  readRunTimesIn,
  setRunCommandIn,
  takeBackRunIn,
  type AutomationPassReason,
  type AutomationRunBy,
  type AutomationRunRow,
} from "../db/automation-runs"
import {
  AUTOMATION_TASK,
  syncJob,
  type AutomationRecord,
} from "../db/automations"
import { claimThreadPush, readLastPushAt } from "../db/push"
import { inTransaction, ormOf } from "../db/transaction"
import { automationUrl, threadUrl } from "../notify/urls"
import { localDay } from "./slots"

import type { GitHubEvent } from "@jrnxf/tiller/chat/protocol"

import type { Db, Orm } from "../db/pool"
import type { Notification, NotificationChannel } from "../notify/channel"

export { AUTOMATION_ASK_TASK, AUTOMATION_EXPIRE_TASK, AUTOMATION_TASK }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A run starts at most this long after its due time (spec 5.3). */
export const CATCH_UP_MS = 12 * HOUR

// The queue reads the clock of the database, so a job can come a moment
// before its time on the clock of the service.
const EARLY_SLACK_MS = 5_000

// A command that the hub sent has no receipt yet. When the line of the runner
// closes, the command waits again, so the take back tries again later.
const EXPIRE_AGAIN_MS = 10 * MINUTE

/** One firing of an automation, as the act gets it. */
export type AutomationFire = {
  automation: AutomationRecord
  /** The id of its row in the history. */
  run: string
  dueAt: Date
  by: AutomationRunBy
  /** The time of the fire. */
  now: Date
  /** What an event trigger fires on. Absent for a due time and "Run now". */
  events?: FiredEvents
}

/** The GitHub events of one run (event triggers spec 5.8 and 5.9). */
export type FiredEvents = {
  /** Oldest first, and at least one. */
  list: readonly GitHubEvent[]
  /** When the newest report of them came. */
  readAt: Date
  /** The events in one line, as the history shows them. */
  words: string
}

export type AutomationActed =
  /** The command of the run is in the mailbox of the runner. */
  | { kind: "sent"; command: string; thread: string }
  /**
   * The act has ended, as a reminder. `thread` is the thread of a command
   * that it put in the mailbox, which is never taken back (spec 5.6). The
   * push goes out after the commit.
   */
  | { kind: "done"; thread?: string; push?: Notification }
  /** The act cannot start. The history says why, and no retry follows. */
  | { kind: "refused"; code: string; message: string }

/**
 * Does the work of one firing. It writes only through `tx`, the transaction
 * of the fire, so a run is claimed and sent together or not at all. A throw
 * takes the whole fire back, and the queue tries it again later.
 */
export type AutomationAct = (
  tx: Orm,
  fire: AutomationFire,
  log: (message: string) => void,
) => Promise<AutomationActed>

export type AutomationDeps = {
  db: Db
  /** A test replaces it. The default is the act of the kind. */
  act?: AutomationAct
  /** The limits of the owner. The default is `defaultLimits`. */
  limits?: () => Promise<AutomationLimits>
  /** The push channel. Undefined when push is not set up. */
  channel?: NotificationChannel
  /**
   * Called after the commit that put a command in the mailbox of a runner or
   * took one back, so the hub sends the first and wakes the open pages.
   */
  onMailboxChange?: (runner: string, thread: string) => void
  /** True while an app shows this thread, so the owner needs no push. */
  isWatched?: (thread: string) => boolean
  log: (message: string) => void
  /**
   * When the service started. The hub was away for a part of the wait of a
   * command that is older.
   */
  upSince?: Date
  /** The clock. A test sets it. */
  now?: () => Date
  /**
   * True on the last try of the queue. A fire that fails then goes in the
   * history as failed, and the next due time is armed.
   */
  lastAttempt?: boolean
}

const firePayload = z.union([
  z.object({
    id: z.uuid(),
    by: z.literal("owner"),
    run: z.uuid(),
    at: z.number(),
  }),
  z.strictObject({ id: z.uuid() }),
])
type FirePayload = z.infer<typeof firePayload>

/** The payload of a job of one run (`RunJob`). */
const runPayload = z.object({ id: z.uuid(), run: z.uuid() })

const actOfKind: AutomationAct = (tx, fire, log) =>
  fire.automation.kind === "run"
    ? actRun(tx, fire, log)
    : actReminder(tx, fire, log)

const noPush = {
  code: "push_not_set_up",
  message:
    "Push is not set up on the service, so the reminder could not be sent.",
}

/** What to do after the commit. */
type Effects = {
  /** The history changed, whatever the work says. */
  changed?: boolean
  mailbox: { runner: string; thread: string }[]
  /** What was missed. At most one: a fire can find two misses of one outage. */
  missed?: Notification
  /** What the work itself says. */
  push?: Notification
}

/** A piece of work under the lock of its automation. */
export type Work = {
  tx: Orm
  now: Date
  automation: AutomationRecord
  effects: Effects
  /** When the service started. */
  upSince: Date | undefined
  /** True while the push channel is set up. */
  canPush: boolean
}

/** The task of the job of an automation, and of its "Run now". */
export async function handleAutomation(
  deps: AutomationDeps,
  rawPayload: unknown,
): Promise<void> {
  const payload = firePayload.parse(rawPayload)
  await withLastTry(deps, payload.id, (limits, act) =>
    fire(deps, payload, limits, act),
  )
}

/**
 * Runs a fire with its limits and its act. On the last try of the queue, a
 * fire that throws runs once more with an act that writes the failure.
 */
export async function withLastTry(
  deps: AutomationDeps,
  id: string,
  fireWith: (limits: AutomationLimits, act: AutomationAct) => Promise<void>,
): Promise<void> {
  try {
    const limits = (await deps.limits?.()) ?? defaultLimits
    await fireWith(limits, deps.act ?? actOfKind)
  } catch (error) {
    if (!deps.lastAttempt) throw error
    // The queue gives up after this try. Without this, the automation would
    // have no job, and it would never fire again.
    const message = error instanceof Error ? error.message : String(error)
    deps.log(`The automation ${id} failed on each try: ${message}`)
    // No limit of a day here: a cap would hide the error.
    const limits = { ...defaultLimits, runsPerDay: Infinity }
    await fireWith(limits, () =>
      Promise.resolve({ kind: "refused", code: "fire_failed", message }),
    )
  }
}

/** The task that takes back a command that its runner never took. */
export async function handleAutomationExpire(
  deps: AutomationDeps,
  rawPayload: unknown,
): Promise<void> {
  const target = runPayload.parse(rawPayload)
  await inWork(deps, target.id, async (work) => {
    const row = await readRunIn(work.tx, target.run)
    const state = row === null ? null : await settleCommand(work, row)
    if (state !== "held") return state === "ended"
    const again = new Date(work.now.getTime() + EXPIRE_AGAIN_MS)
    await addExpireJobIn(work.tx, target, again)
    return false
  })
}

/**
 * The task that tells the owner again of an ask that nobody answered (spec
 * 5.9). A push lives 24h, so one more goes each 24h. The next job is in the
 * transaction of this one, so a retry or a restart never makes a second push.
 */
export async function handleAutomationAsk(
  deps: AutomationDeps,
  rawPayload: unknown,
): Promise<void> {
  const target = runPayload.parse(rawPayload)
  await inWork(deps, target.id, async ({ tx, now, automation, effects }) => {
    const row = await readRunIn(tx, target.run)
    if (row === null) return false
    const { ask, changed, removed } = await trackRunIn(tx, row, now)
    const { thread } = row
    if (thread === null) return changed
    if (removed && automation.runner !== null) {
      effects.mailbox.push({ runner: automation.runner, thread })
    }
    // A restore of the automation makes the job again.
    if (ask === undefined || automation.deletedAt !== null) return changed
    // The newest push about the thread can be younger than the ask: a Mac that
    // was away told of it late, or another ask was open beside this one.
    const pushed = await readLastPushAt(tx, thread)
    const last = Math.max(ask.since.getTime(), pushed?.getTime() ?? 0)
    const due = last + ASK_AGAIN_MS
    if (due - now.getTime() > EARLY_SLACK_MS) {
      await addAskJobIn(tx, target, new Date(due))
      return changed
    }
    const next = new Date(now.getTime() + ASK_AGAIN_MS)
    await addAskJobIn(tx, target, next)
    const key = `waits:${target.run}:${now.getTime()}`
    await claimThreadPush({ orm: tx }, { thread, key, at: now })
    if (deps.isWatched?.(thread) !== true) {
      const waited = lateWords(
        now.getTime() - ask.since.getTime() + EARLY_SLACK_MS,
      )
      effects.push = {
        title: automation.name,
        body: `Still waits on you after ${waited}. ${ask.push}.`,
        url: threadUrl(thread),
      }
    }
    return changed
  })
}

/**
 * Runs `work` under the lock of the automation, then its effects. `work` says
 * whether the automation or its history changed.
 */
export async function inWork(
  deps: AutomationDeps,
  id: string,
  work: (work: Work) => Promise<boolean>,
): Promise<void> {
  const now = (deps.now ?? (() => new Date()))()
  const effects: Effects = { mailbox: [] }
  const changed = await inTransaction(deps.db, async (client) => {
    const tx = ormOf(client)
    const automation = await lockAutomationIn(tx, id)
    if (automation === null) return false
    return work({
      tx,
      now,
      automation,
      effects,
      upSince: deps.upSince,
      canPush: deps.channel !== undefined,
    })
  })
  if (changed || effects.changed) publishAutomationChange()
  for (const { runner, thread } of effects.mailbox) {
    deps.onMailboxChange?.(runner, thread)
  }
  for (const push of [effects.missed, effects.push]) {
    if (push === undefined) continue
    await deps.channel?.send(push).catch((error: unknown) => {
      deps.log(`The push of an automation failed: ${String(error)}`)
    })
  }
}

function fire(
  deps: AutomationDeps,
  payload: FirePayload,
  limits: AutomationLimits,
  act: AutomationAct,
): Promise<void> {
  return inWork(deps, payload.id, async (work) => {
    const { tx, automation } = work
    const due =
      "by" in payload ? await dueNow(tx, payload) : await dueOfTrigger(work)
    if (due === null || automation.deletedAt !== null) return false
    const stop =
      automation.kind === "run" ? await stopOf(work, due, limits) : null

    // Each due time before the newest one is missed, whatever the newest does.
    const [first] = due.slots
    const newest = due.slots.at(-1)
    if (first === undefined || newest === undefined) return true
    const passed = (
      outcome: "skipped" | "missed",
      reason: AutomationPassReason,
      slots: readonly DueSlot[],
      waiting?: string,
    ) => {
      const [from] = slots
      const to = slots.at(-1)
      if (from === undefined || to === undefined) return undefined
      return addPassedIn(
        tx,
        {
          automationId: automation.id,
          by: due.by,
          outcome,
          reason,
          slotKey: from.key,
          from: from.at,
          to: to.at,
          count: slots.length,
        },
        waiting,
      )
    }
    if (stop?.outcome === "missed") {
      await passed("missed", stop.reason, due.slots, stop.waiting)
      return true
    }
    await passed("missed", "hub_away", due.slots.slice(0, -1))
    if (stop !== null) {
      await passed("skipped", stop.reason, [newest])
      return true
    }

    const { by, run } = due
    const { at: dueAt, key: slotKey } = newest
    await startRun(work, { run, by, dueAt, slotKey }, act, deps.log)
    return true
  })
}

/**
 * Claims a run, does its act and stores what came of it. Nothing happens when
 * a row holds its due time already.
 */
export async function startRun(
  work: Work,
  {
    slotKey,
    catchUp,
    ...start
  }: Pick<AutomationFire, "run" | "by" | "dueAt" | "events"> & {
    slotKey: string | null
    catchUp?: boolean
  },
  act: AutomationAct,
  log: (message: string) => void,
): Promise<boolean> {
  const { tx, now, automation } = work
  const { run, by, dueAt, events } = start
  const claimed = await claimRunIn(tx, {
    id: run,
    automationId: automation.id,
    by,
    dueAt,
    slotKey,
    events: events?.list.length,
    eventWords: events?.words,
    catchUp,
  })
  if (!claimed) return false
  // The check of the last run can end it, and store its note for this one.
  const fresh = (await lockAutomationIn(tx, automation.id)) ?? automation
  await store(
    work,
    run,
    dueAt,
    await act(tx, { ...start, automation: fresh, now }, log),
  )
  return true
}

async function store(
  work: Work,
  runId: string,
  dueAt: Date,
  acted: AutomationActed,
): Promise<void> {
  const { tx, now, automation, effects } = work
  switch (acted.kind) {
    case "refused":
      await failRunIn(tx, runId, acted, now)
      return
    case "done": {
      // It reached nobody, so the history must not say that it was sent.
      if (acted.thread === undefined && !work.canPush) {
        await failRunIn(tx, runId, noPush, now)
        return
      }
      const late = now.getTime() - dueAt.getTime()
      await endReminderIn(tx, runId, now, late > LATE_AFTER_MS ? late : null)
      if (automation.runner !== null && acted.thread !== undefined) {
        effects.mailbox.push({
          runner: automation.runner,
          thread: acted.thread,
        })
      }
      if (acted.push !== undefined) effects.push = acted.push
      return
    }
    case "sent": {
      const { command, thread } = acted
      await setRunCommandIn(tx, runId, { command, thread })
      await addExpireJobIn(
        tx,
        { id: automation.id, run: runId },
        new Date(dueAt.getTime() + CATCH_UP_MS),
      )
      if (automation.runner !== null) {
        effects.mailbox.push({ runner: automation.runner, thread })
      }
    }
  }
}

/** A due time. The key is null for a "Run now". */
type DueSlot = { at: Date; key: string | null }

/** The due times of one fire, oldest first, and the id of its run. */
type Due = { by: AutomationRunBy; run: string; slots: DueSlot[] }

async function dueNow(
  tx: Orm,
  payload: Extract<FirePayload, { by: "owner" }>,
): Promise<Due> {
  await endRunNowJobIn(tx, payload.run)
  return {
    by: "owner",
    run: payload.run,
    slots: [{ at: new Date(payload.at), key: null }],
  }
}

/** The due times that have come, with the next job armed. Null for none. */
async function dueOfTrigger(work: Work): Promise<Due | null> {
  const { tx, now, automation } = work
  const { id, nextAt, trigger } = automation
  // Paused, ended or deleted.
  if (nextAt === null) return null
  if (nextAt.getTime() - now.getTime() > EARLY_SLACK_MS) {
    // Its time is still to come, so a job must stay for it.
    await syncJob(tx, automation)
    return null
  }
  // The later of the two: a fire that comes a moment early must not arm the
  // same due time again.
  const until = nextAt > now ? nextAt : now
  const [next] = nextDueTimes(trigger, until, 1)
  await armNextIn(tx, id, next === undefined ? null : new Date(next.at))
  return {
    by: "trigger",
    run: randomUUID(),
    slots: dueTimesUntil(trigger, nextAt, until).map(({ at, key }) => ({
      at: new Date(at),
      key,
    })),
  }
}

/** Why a due time starts no run. */
type Stop =
  | { outcome: "skipped"; reason: AutomationPassReason }
  | { outcome: "missed"; reason: AutomationPassReason; waiting?: string }

/** The checks of a run (spec 5.3). The first one that holds decides. */
async function stopOf(
  work: Work,
  due: Due,
  limits: AutomationLimits,
): Promise<Stop | null> {
  const { tx, now, automation, effects } = work
  const newest = due.slots.at(-1)
  if (newest === undefined) return null

  const open = await readOpenRunIn(tx, automation.id)
  if (open !== null) {
    const state = await settleCommand(work, open)
    if (state === "held") {
      return due.by === "owner"
        ? { outcome: "skipped", reason: "waits_for_runner" }
        : { outcome: "missed", reason: "runner_away", waiting: open.id }
    }
    if (state === "waits") {
      return { outcome: "skipped", reason: "waits_on_you" }
    }
    if (state === "works") {
      return { outcome: "skipped", reason: "still_working" }
    }
  }

  const late = now.getTime() - newest.at.getTime()
  if (late >= CATCH_UP_MS) {
    effects.missed ??= missedPush(
      automation,
      `It was due ${lateWords(late)} ago, while the hub was away.`,
    )
    return { outcome: "missed", reason: "hub_away" }
  }

  return (await isCapped(work, newest.at, limits))
    ? { outcome: "skipped", reason: "daily_cap" }
    : null
}

/** Whether the runs of the day reached the limit at a due time. */
export async function isCapped(
  { tx, automation }: Work,
  dueAt: Date,
  limits: AutomationLimits,
): Promise<boolean> {
  // A run counts on the local day of its due time. No local day is longer
  // than two days. An event has no zone, so its day is the 24h before now.
  const { trigger } = automation
  const sameDay = (at: Date) =>
    trigger.kind === "event"
      ? dueAt.getTime() - at.getTime() < DAY
      : localDay(trigger.rule.timeZone, at.getTime()) ===
        localDay(trigger.rule.timeZone, dueAt.getTime())
  const since = new Date(dueAt.getTime() - 2 * DAY)
  const times = await readRunTimesIn(tx, automation.id, since)
  const today = times.filter(sameDay).length
  const cap = Math.min(
    automation.dailyCap ?? limits.runsPerDay,
    limits.runsPerDay,
  )
  return today >= cap
}

/**
 * Finds where an open run is (`trackRunIn`), and ends one that can no longer
 * start. A command that waited for more than 12h comes back here, and its run
 * becomes a missed due time.
 */
export async function settleCommand(
  work: Work,
  row: AutomationRunRow,
): Promise<Tracked["state"]> {
  const { tx, now, automation, effects } = work
  const { state, changed, removed } = await trackRunIn(tx, row, now)
  if (changed) effects.changed = true
  const command =
    row.command === null || state !== "held"
      ? null
      : await readCommandIn(tx, row.command)
  if (removed && row.thread !== null && automation.runner !== null) {
    effects.mailbox.push({ runner: automation.runner, thread: row.thread })
  }
  if (state !== "held" || command === null) return state
  if (now.getTime() - row.dueAt.getTime() < CATCH_UP_MS) return "held"
  const { runner } = command
  const why = await awayWords(work, runner, row.dueAt)
  if (!(await takeBackRunIn(tx, row, why))) return "held"
  // The events that came after it get a run of their own.
  await wakeEventsIn(tx, automation.id, now)
  if (row.thread !== null) {
    effects.mailbox.push({ runner, thread: row.thread })
  }
  if (automation.deletedAt === null) {
    effects.missed ??= missedPush(automation, why)
  }
  return "ended"
}

/** "Work Mac was offline for 14h." `runner` is the one of the command. */
async function awayWords(
  { tx, now, upSince }: Work,
  runner: string,
  dueAt: Date,
): Promise<string> {
  const waited = lateWords(now.getTime() - dueAt.getTime())
  // The runner can have been online while the hub was away.
  if (upSince !== undefined && upSince > dueAt) {
    return `It was due ${waited} ago, and the hub was away for a part of that time.`
  }
  const found = await readRunnerIn(tx, runner)
  if (found === null) return `The runner did not take it for ${waited}.`
  const since = Math.min(found.heardAt.getTime(), dueAt.getTime())
  return `${found.name} was offline for ${lateWords(now.getTime() - since)}.`
}

export function missedPush(
  automation: AutomationRecord,
  why: string,
): Notification {
  return {
    title: automation.name,
    body: `Missed. ${why}`,
    url: automationUrl(automation.id),
  }
}
