// What becomes of the GitHub events that wait for a run (event triggers spec
// 5.8).

import { CATCH_UP_MS } from "./late"

import type { AutomationRecord } from "./record"
import type { AutomationPassReason, RunState } from "./run"

// A runner reads each repository at least every 5m. An event that it reports
// later than this happened while it was away.
const AWAY_AFTER_MS = 10 * 60_000

export type WaitingEvent = {
  /** The time of the event on GitHub. */
  at: Date
  /** When the runner told of it. */
  reportedAt: Date
}

/** How long after an event the runner told of it. */
const toldAfter = ({ at, reportedAt }: WaitingEvent) =>
  reportedAt.getTime() - at.getTime()

/** True when the owner paused or changed the automation since the claim. */
export function isOver(
  {
    trigger,
    state,
    eventsSince,
  }: Pick<AutomationRecord, "trigger" | "state" | "eventsSince">,
  { reportedAt }: WaitingEvent,
): boolean {
  if (trigger.kind !== "event" || state !== "active") return true
  return eventsSince !== null && reportedAt < eventsSince
}

/** Too old to start a run. */
export const isTooOld = ({ at }: WaitingEvent, now: Date): boolean =>
  now.getTime() - at.getTime() >= CATCH_UP_MS

/** Several events of one run, and the runner was away for one of them. */
export const isCatchUp = (events: readonly WaitingEvent[]): boolean =>
  events.length > 1 && events.some((event) => toldAfter(event) >= AWAY_AFTER_MS)

/** Why events waited for more than 12h, in a sentence for the owner. */
export const MISSED_WORDS = {
  runner_away: "The machine was away.",
  waits_on_you: "The last run waits on you.",
  still_working: "The last run still works.",
  hub_away: "The machine was away.",
} satisfies Partial<Record<AutomationPassReason, string>>

export function missedReason(
  event: WaitingEvent,
  state: RunState,
  upSince: Date | undefined,
): keyof typeof MISSED_WORDS | "changed" {
  if (toldAfter(event) >= CATCH_UP_MS || state === "held") return "runner_away"
  if (state === "waits") return "waits_on_you"
  if (state === "works") return "still_working"
  // With no run and a runner that was up, a deleted automation held the event.
  return upSince !== undefined && upSince > event.at ? "hub_away" : "changed"
}
