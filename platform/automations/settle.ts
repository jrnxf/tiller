// The settle of an automation with an event trigger (event triggers spec
// 5.8): what becomes of the events that wait. A job of the queue does it, so
// it has the retries, the push and the mailbox of each other fire. The door
// adds the job in the transaction of its claim, and the run tracker in the
// transaction that ends a run (`wakeEventsIn`). So no stop of the service
// loses an event.
//
// Each settle holds the lock of the automation row, as the door, the tracker
// and each write of the owner do, and takes that lock first.
import { randomUUID } from "node:crypto"
import { z } from "zod"

import {
  readWaitingEventsIn,
  setEventsRunIn,
  type TakenEvent,
} from "../db/automation-events"
import { syncEventsJobIn } from "../db/automation-jobs"
import {
  addPassedEventsIn,
  eventWordsOf,
  readOpenRunIn,
  type AutomationPassReason,
} from "../db/automation-runs"
import {
  CATCH_UP_MS,
  inWork,
  isCapped,
  missedPush,
  settleCommand,
  startRun,
  withLastTry,
  type AutomationAct,
  type AutomationDeps,
  type Work,
} from "../triggers/automation"

import type { AutomationRecord } from "../db/automations"
import type { AutomationLimits } from "./limits"
import type { Tracked } from "./track"

// A runner reads each repository at least every 5m. An event that it reports
// later than this happened while it was away.
const AWAY_AFTER_MS = 10 * 60_000

const eventsPayload = z.object({ id: z.uuid() })

/** The task that settles the events of an automation that wait. */
export async function handleAutomationEvents(
  deps: AutomationDeps,
  rawPayload: unknown,
): Promise<void> {
  const { id } = eventsPayload.parse(rawPayload)
  await withLastTry(deps, id, (limits, act) =>
    inWork(deps, id, (work) => settle(work, limits, act, deps.log)),
  )
}

/** How long after an event the runner told of it. */
const toldAfter = ({ at, reportedAt }: TakenEvent) =>
  reportedAt.getTime() - at.getTime()

/** True when the owner paused or changed the automation since the claim. */
function isOver(
  { trigger, state, eventsSince }: AutomationRecord,
  { reportedAt }: TakenEvent,
): boolean {
  if (trigger.kind !== "event" || state !== "active") return true
  return eventsSince !== null && reportedAt < eventsSince
}

/** Settles the events that wait. True when the history changed. */
async function settle(
  work: Work,
  limits: AutomationLimits,
  act: AutomationAct,
  log: (message: string) => void,
): Promise<boolean> {
  const { tx, now, automation } = work
  const { id } = automation
  // The events of a deleted one wait for a restore, which wakes this again.
  if (automation.deletedAt !== null) return false
  const waiting = await readWaitingEventsIn(tx, id)
  if (waiting.length === 0) return false
  const skip = (reason: AutomationPassReason, events: TakenEvent[]) =>
    addPassedEventsIn(
      tx,
      { automationId: id, outcome: "skipped", reason },
      events,
    )

  const over = waiting.filter((event) => isOver(automation, event))
  await skip("changed", over)
  const kept = waiting.filter((event) => !over.includes(event))

  const open = await readOpenRunIn(tx, id)
  const state = open === null ? "ended" : await settleCommand(work, open)
  const isOld = ({ at }: TakenEvent) =>
    now.getTime() - at.getTime() >= CATCH_UP_MS
  const old = kept.filter(isOld)
  // They waited behind a run that this settle found to be over.
  const isOverNow = open !== null && state === "ended"
  await miss(work, old, isOverNow ? "works" : state, skip)
  const fresh = kept.filter((event) => !isOld(event))

  const [first] = fresh
  if (first === undefined) {
    await syncEventsJobIn(tx, id, null)
    return over.length + old.length > 0
  }
  if (automation.kind === "run" && state !== "ended") {
    // The end of that run wakes this again. When none comes, the first event
    // is too old at this time.
    const at = new Date(first.at.getTime() + CATCH_UP_MS)
    await syncEventsJobIn(tx, id, at)
    return over.length + old.length > 0
  }
  await syncEventsJobIn(tx, id, null)
  if (automation.kind === "run" && (await isCapped(work, now, limits))) {
    await skip("daily_cap", fresh)
    return true
  }

  const run = randomUUID()
  const reported = fresh.map(({ reportedAt }) => reportedAt.getTime())
  const started = await startRun(
    work,
    {
      run,
      by: "trigger",
      dueAt: now,
      // One more guard: an event starts one run at most.
      slotKey: first.key,
      events: {
        list: fresh.map(({ event }) => event),
        readAt: new Date(Math.max(...reported)),
        words: eventWordsOf(fresh) ?? "",
      },
      catchUp:
        fresh.length > 1 &&
        fresh.some((event) => toldAfter(event) >= AWAY_AFTER_MS),
    },
    act,
    log,
  )
  // A throw keeps the events. A silent end would leave them with no job.
  if (!started) throw new Error(`The event ${first.key} has a run already.`)
  await setEventsRunIn(tx, id, fresh, { run, state: "sent" })
  return true
}

/** Why events waited for more than 12h, in a sentence for the owner. */
const MISSED_WORDS = {
  runner_away: "The Mac was away.",
  waits_on_you: "The last run waits on you.",
  still_working: "The last run still works.",
  hub_away: "The hub was away.",
} satisfies Partial<Record<AutomationPassReason, string>>

function missedReason(
  event: TakenEvent,
  state: Tracked["state"],
  upSince: Date | undefined,
): keyof typeof MISSED_WORDS | "changed" {
  if (toldAfter(event) >= CATCH_UP_MS || state === "held") return "runner_away"
  if (state === "waits") return "waits_on_you"
  if (state === "works") return "still_working"
  // With no run and a hub that was up, a deleted automation held the event.
  return upSince !== undefined && upSince > event.at ? "hub_away" : "changed"
}

/**
 * Moves events that are too old to missed rows, with one push for them all.
 * Events that get too old one after the other, behind one long run, join one
 * row. Only the first of them pushes, and then one each 12h at most.
 */
async function miss(
  { tx, automation, effects, upSince }: Work,
  old: readonly TakenEvent[],
  state: Tracked["state"],
  skip: (reason: AutomationPassReason, events: TakenEvent[]) => unknown,
): Promise<void> {
  const reasonOf = (event: TakenEvent) => missedReason(event, state, upSince)
  for (const reason of new Set(old.map(reasonOf))) {
    const events = old.filter((event) => reasonOf(event) === reason)
    if (reason === "changed") {
      await skip(reason, events)
      continue
    }
    const detail = MISSED_WORDS[reason]
    const before = await addPassedEventsIn(
      tx,
      { automationId: automation.id, outcome: "missed", reason, detail },
      events,
    )
    const [first] = events
    const told =
      before !== null &&
      first !== undefined &&
      first.at.getTime() - before.getTime() < CATCH_UP_MS
    if (told) continue
    effects.missed ??= missedPush(
      automation,
      `${eventWordsOf(old) ?? "An event"}. ${detail}`,
    )
  }
}
