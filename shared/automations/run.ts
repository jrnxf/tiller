// The words that the rules and the history of a run share.
import type { AutomationRecord } from "./record"

/** Why a due time started no run. The words of each one are in the UI. */
export type AutomationPassReason =
  /** Skipped: the last run of this automation still works. */
  | "still_working"
  /** Skipped: the last run waits on an approval or an answer. */
  | "waits_on_you"
  /** Skipped: a "Run now" while a command waits for the runner already. */
  | "waits_for_runner"
  /** Skipped: the runs of the day reached the limit. */
  | "daily_cap"
  /** Skipped: the owner paused or changed it while the events waited. */
  | "changed"
  /**
   * Missed: the runner was offline. Events that waited too long for a run
   * are missed with the reason of that run.
   */
  | "runner_away"
  /** Missed: the service did not run, or its fire failed on each try. */
  | "hub_away"

/** Who started a run: the trigger, or the owner with "Run now". */
export type AutomationRunBy = "trigger" | "owner"

/**
 * - held: the command waits for its runner, or for the receipt of it.
 * - works: the runner has it, or can have it.
 * - waits: its turn asks the owner, and nobody answered.
 * - ended: the run has an end.
 */
export type RunState = "held" | "works" | "waits" | "ended"

/** How a due time or a run ended. `waits`: the run asks the owner. */
export type AutomationOutcome =
  | "ran"
  | "quiet"
  | "failed"
  | "skipped"
  | "missed"
  | "waits"

/** A row of the history, as each store gives it. */
export type AutomationRunRecord = {
  id: string
  dueAt: Date
  dueTo: Date | null
  count: number
  outcome: string | null
  reason: string | null
  detail: string | null
  startedAt: Date | null
  endedAt: Date | null
  lateMs: number | null
  waitsSince: Date | null
  waitedMs: number | null
  thread: string | null
  by: string
  events: number | null
  eventWords: string | null
  catchUp: boolean
}

/**
 * True when due times that started no run join this row: it says the same of
 * them (spec 5.11). `events`: the row counts events, not due times.
 */
export function isSamePass(
  row: Pick<AutomationRunRecord, "by" | "outcome" | "reason" | "events">,
  passed: { by: AutomationRunBy; outcome: string; reason: string },
  events = false,
): boolean {
  return (
    row.by === passed.by &&
    row.outcome === passed.outcome &&
    row.reason === passed.reason &&
    (row.events !== null) === events
  )
}

/**
 * "Check the deploy, Dec 26": the day of the due time, in its own zone. An
 * event has no zone, and nobody knows the one of the owner, so it is UTC.
 */
export function runTitle(
  { name, trigger }: Pick<AutomationRecord, "name" | "trigger">,
  dueAt: Date,
): string {
  const day = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: trigger.kind === "time" ? trigger.rule.timeZone : "UTC",
  }).format(dueAt)
  return `${name}, ${day}`
}
