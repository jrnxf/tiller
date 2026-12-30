// What each write of the owner makes of an automation (automations spec 5.1
// and 5.3). The store of the caller holds the row still, writes `set`, and
// counts the active ones when `starts` is true.
import { AutomationError, checkRunRule, dueAfter } from "./limits"
import { nextDueTimes } from "./trigger"

import type { AutomationLimits } from "./limits"
import type { AutomationRecord } from "./record"

/** The fields that a change can set. An absent field stays. */
export type AutomationChange = Partial<
  Pick<
    AutomationRecord,
    | "name"
    | "prompt"
    | "trigger"
    | "runner"
    | "place"
    | "result"
    | "thread"
    | "provider"
    | "model"
    | "effort"
    | "permissionMode"
    | "quiet"
    | "dailyCap"
  >
>

export type AutomationWrite = {
  /** The fields to write. Null: the row is as asked already. */
  set:
    | (AutomationChange &
        Partial<
          Pick<
            AutomationRecord,
            "state" | "nextAt" | "eventsSince" | "deletedAt"
          >
        >)
    | null
  /** One more run becomes active, so the limit of them counts. */
  starts: boolean
}

const only = (set: AutomationWrite["set"]): AutomationWrite => ({
  set,
  starts: false,
})

export function checkDailyCap(
  dailyCap: number,
  limits: Pick<AutomationLimits, "runsPerDay">,
): void {
  if (dailyCap > limits.runsPerDay) {
    throw new AutomationError(
      "daily_cap",
      `${dailyCap} runs a day is over your limit of ${limits.runsPerDay} runs a day for each automation.`,
    )
  }
}

/** Refuses one more active automation over the limit. */
export function checkActive(
  active: number,
  limits: Pick<AutomationLimits, "active">,
): void {
  if (active >= limits.active) {
    throw new AutomationError(
      "too_many_active",
      `You have ${active} active automations. Your limit is ${limits.active}. Pause or delete one first.`,
    )
  }
}

export const nameTaken = () =>
  new AutomationError(
    "name_taken",
    "This thread made another one with the same name. Change that one, or choose another name.",
  )

/**
 * A new trigger gives a new due time, and starts an ended one again. A paused
 * one stays paused.
 */
export function changeOf(
  row: AutomationRecord,
  change: AutomationChange,
  { limits, now }: { limits: AutomationLimits; now: Date },
): AutomationWrite {
  // A form sends each field, also the ones that stay. A cap from before a
  // lower limit, or a "once" time that has passed, must not refuse a new name.
  const { dailyCap, trigger } = change
  if (typeof dailyCap === "number" && dailyCap !== row.dailyCap) {
    checkDailyCap(dailyCap, limits)
  }
  if (trigger === undefined || Bun.deepEquals(trigger, row.trigger)) {
    return only(change)
  }
  const nextAt = dueAfter(trigger, now)
  if (row.kind === "run") checkRunRule(trigger, limits, now)
  if (row.state === "paused") return only({ ...change, eventsSince: now })
  return {
    set: { ...change, state: "active", nextAt, eventsSince: now },
    starts: row.kind === "run" && row.state === "ended",
  }
}

function refuseEnded({ state }: AutomationRecord): void {
  if (state === "ended") {
    throw new AutomationError(
      "ended",
      "This automation fired and has no more times. Choose a new time.",
    )
  }
}

export function pauseOf(row: AutomationRecord): AutomationWrite {
  refuseEnded(row)
  return only(row.state === "paused" ? null : { state: "paused", nextAt: null })
}

/** The due times of the pause are gone: the next one is after now. */
export function resumeOf(row: AutomationRecord, now: Date): AutomationWrite {
  refuseEnded(row)
  if (row.state === "active") return only(null)
  return {
    set: {
      state: "active",
      nextAt: dueAfter(row.trigger, now),
      eventsSince: now,
    },
    starts: row.kind === "run",
  }
}

/**
 * Takes back a delete, with the state of before. A "once" automation whose
 * time passed in between comes back paused: it did not fire, and it has no
 * time to fire at.
 */
export function restoreOf(row: AutomationRecord, now: Date): AutomationWrite {
  if (row.deletedAt === null) return only(null)
  if (row.state !== "active") return only({ deletedAt: null })
  const [due] = nextDueTimes(row.trigger, now, 1)
  if (row.trigger.kind === "time" && due === undefined) {
    return only({ deletedAt: null, state: "paused" })
  }
  return {
    set: { deletedAt: null, nextAt: due ? new Date(due.at) : null },
    starts: row.kind === "run",
  }
}
