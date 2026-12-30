// The limits of automations (automations spec 5.10), and the refusals of a
// save. Each message is a sentence for the owner.
import { localDay, OFFSET_WINDOW_END, slotsInRange, wallOfKey } from "./slots"
import { nextDueTimes, ruleWords } from "./trigger"

import type { AutomationTrigger } from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "./record"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export type AutomationLimits = {
  /** The shortest time between two due times of one automation. */
  minGapMs: number
  /** Runs a day of one automation, and the highest `dailyCap`. */
  runsPerDay: number
  /** Active automations. A reminder does not count. */
  active: number
}

/** The limits until the owner sets others. No data stands behind them. */
export const defaultLimits: AutomationLimits = {
  minGapMs: HOUR,
  runsPerDay: 24,
  active: 20,
}

export type AutomationErrorCode =
  /** The trigger has no due time after now. */
  | "never_due"
  /** The time is after the years whose clock changes are known. */
  | "too_far"
  /** The due times are too close, or too many in a day. */
  | "too_often"
  /** The daily cap is over the limit. */
  | "daily_cap"
  | "too_many_active"
  /** A "once" automation that fired. Only a new trigger starts it again. */
  | "ended"
  /** The same thread made one with this kind and name. */
  | "name_taken"
  /** The permission mode is wider than the default of the owner. */
  | "mode_too_wide"
  /** A field is not valid, or does not fit the kind. */
  | "invalid"

/** A write that the rules refuse. The message says what to change. */
export class AutomationError extends Error {
  readonly code: AutomationErrorCode
  constructor(code: AutomationErrorCode, message: string) {
    super(message)
    this.name = "AutomationError"
    this.code = code
  }
}

/** A time as the UI writes it: `15m`, `2h`, `1h 30m`. */
function timeWords(ms: number): string {
  const hours = Math.floor(ms / HOUR)
  const minutes = Math.round((ms % HOUR) / MINUTE)
  return [hours > 0 && `${hours}h`, minutes > 0 && `${minutes}m`]
    .filter(Boolean)
    .join(" ")
}

/**
 * The first due time after `now`. Throws when there is none. An event trigger
 * has no due time by nature, so it gives null.
 */
export function dueAfter(trigger: AutomationTrigger, now: Date): Date | null {
  if (trigger.kind === "event") return null
  const { rule } = trigger
  if (rule.type === "once" && Date.parse(`${rule.at}Z`) >= OFFSET_WINDOW_END) {
    const year = new Date(OFFSET_WINDOW_END).getUTCFullYear()
    throw new AutomationError(
      "too_far",
      `This time is too far away. Choose a time before ${year}.`,
    )
  }
  const [due] = nextDueTimes(trigger, now, 1)
  if (due === undefined) {
    throw new AutomationError(
      "never_due",
      rule.type === "once"
        ? "The time of this automation has passed. Choose a later time."
        : "No date matches this schedule. Choose another one.",
    )
  }
  return new Date(due.at)
}

/** How close the due times of a rule are, and how many a day has. */
export type RulePace = {
  /** The shortest time between two due times. Infinity with only one. */
  gapMs: number
  /** The most due times of one day. */
  perDay: number
}

/**
 * The pace of a rule, or null when it has none. It reads the due times of the
 * 7 days before and after the next one, so a rule of one day a month shows
 * that day, and shows all of it when the read comes late on it.
 *
 * It compares the local times of the keys, not the instants. In a spring
 * change, two due times of an hourly rule can be 30m apart, and the rule is
 * still an hourly one.
 *
 * An event trigger has no gap to check (event triggers spec 5.8).
 */
export function paceOf(trigger: AutomationTrigger, now: Date): RulePace | null {
  if (trigger.kind === "event") return null
  const { rule } = trigger
  const [first] = nextDueTimes(trigger, now, 1)
  if (rule.type !== "cron" || first === undefined) return null
  const walls = [
    ...new Set(
      slotsInRange(
        rule.cron,
        rule.timeZone,
        first.at - 7 * DAY,
        first.at + 7 * DAY,
      ).map((slot) => wallOfKey(slot.key)),
    ),
  ].toSorted((a, b) => a - b)

  let gapMs = Infinity
  let perDay = 0
  const days = new Map<number, number>()
  for (const [index, wall] of walls.entries()) {
    const before = walls[index - 1]
    if (before !== undefined) gapMs = Math.min(gapMs, wall - before)
    const day = Math.floor(wall / DAY)
    const count = (days.get(day) ?? 0) + 1
    days.set(day, count)
    perDay = Math.max(perDay, count)
  }
  return { gapMs, perDay }
}

/** Refuses a rule of a run that breaks a limit. */
export function checkRunRule(
  trigger: AutomationTrigger,
  limits: AutomationLimits,
  now: Date,
): void {
  const pace = paceOf(trigger, now)
  if (pace === null) return
  const { gapMs, perDay } = pace
  const tooClose = gapMs < limits.minGapMs
  const tooMany = perDay > limits.runsPerDay
  if (!tooClose && !tooMany) return
  const found = tooMany
    ? `is ${perDay} runs a day`
    : `has runs ${timeWords(gapMs)} apart`
  const limit = tooClose
    ? limits.minGapMs === HOUR
      ? "one run an hour"
      : `one run every ${timeWords(limits.minGapMs)}`
    : `${limits.runsPerDay} runs a day`
  throw new AutomationError(
    "too_often",
    `${ruleWords(trigger)} ${found}. Your limit is ${limit} for each automation, so that runs do not use up your subscription.`,
  )
}

/**
 * How far back the runs of the day of a due time can be. No local day is
 * longer than two days.
 */
export const capSince = (dueAt: Date): Date =>
  new Date(dueAt.getTime() - 2 * DAY)

/**
 * Whether the runs of the day reached the limit at a due time. `times` are
 * the due times of the runs since `capSince`.
 */
export function isCapReached(
  { trigger, dailyCap }: Pick<AutomationRecord, "trigger" | "dailyCap">,
  times: readonly Date[],
  dueAt: Date,
  limits: AutomationLimits,
): boolean {
  // A run counts on the local day of its due time. An event has no zone, so
  // its day is the 24h before now.
  const sameDay = (at: Date) =>
    trigger.kind === "event"
      ? dueAt.getTime() - at.getTime() < DAY
      : localDay(trigger.rule.timeZone, at.getTime()) ===
        localDay(trigger.rule.timeZone, dueAt.getTime())
  const cap = Math.min(dailyCap ?? limits.runsPerDay, limits.runsPerDay)
  return times.filter(sameDay).length >= cap
}
