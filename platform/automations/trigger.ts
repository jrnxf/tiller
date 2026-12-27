// The due times and the words of an automation trigger (automations spec
// 5.2 and 5.3). The time math is that of `slots.ts`.
import { zoneWords } from "@jrnxf/tiller/chat/protocol"
import cronstrue from "cronstrue"

import {
  distinctSlots,
  nextSlots,
  slotsInRange,
  type LocalSlot,
} from "../triggers/slots"

import type { AutomationTrigger, OnceRule } from "@jrnxf/tiller/chat/protocol"

const DAY = 86_400_000

/**
 * The slot of a "once" rule. It is the slot of the cron rule of that minute
 * near that date, so a local time that a spring change skips or an autumn
 * change repeats gets the answer that a cron rule gets.
 */
function onceSlot(rule: OnceRule): LocalSlot | undefined {
  const wall = new Date(`${rule.at}Z`)
  const cron = `${wall.getUTCMinutes()} ${wall.getUTCHours()} ${wall.getUTCDate()} ${wall.getUTCMonth() + 1} *`
  // No zone is a day or more away from UTC.
  return slotsInRange(
    cron,
    rule.timeZone,
    wall.getTime() - DAY,
    wall.getTime() + DAY,
  )[0]
}

/**
 * The next `count` due times after `after`, in order. The key of each one is
 * its local time, and it names the due time also when the clock goes back.
 */
export function nextDueTimes(
  trigger: AutomationTrigger,
  after: Date,
  count: number,
): LocalSlot[] {
  const { rule } = trigger
  if (rule.type === "cron") {
    return nextSlots(rule.cron, rule.timeZone, after.getTime(), count)
  }
  const slot = onceSlot(rule)
  return slot !== undefined && slot.at > after.getTime() ? [slot] : []
}

/**
 * The due times from `from` to `to`, both included, in order. A "once" rule
 * gives its one due time when that is not after `to`.
 */
export function dueTimesUntil(
  trigger: AutomationTrigger,
  from: Date,
  to: Date,
): LocalSlot[] {
  const { rule } = trigger
  if (rule.type === "cron") {
    const { cron, timeZone } = rule
    return distinctSlots(cron, timeZone, from.getTime(), to.getTime() + 1)
  }
  const slot = onceSlot(rule)
  return slot !== undefined && slot.at <= to.getTime() ? [slot] : []
}

const onceFormat = new Intl.DateTimeFormat("en-US", {
  // `at` is read as UTC, so its digits show as they are.
  timeZone: "UTC",
  dateStyle: "long",
  timeStyle: "short",
})

/** The rule in words, with no zone: "At 9:00 AM, Monday through Friday". */
export function ruleWords({ rule }: AutomationTrigger): string {
  if (rule.type === "cron") {
    return cronstrue.toString(rule.cron, { trimHoursLeadingZero: true })
  }
  // The format of some runtimes has a narrow space before AM.
  const at = onceFormat
    .format(new Date(`${rule.at}Z`))
    .replaceAll("\u202F", " ")
  return `Once, on ${at}`
}

/**
 * What the owner reads about a trigger: the rule in words with its zone, and
 * the next three due times after `now`.
 */
export function describeTrigger(
  trigger: AutomationTrigger,
  now: Date,
): { words: string; next: LocalSlot[] } {
  return {
    words: `${ruleWords(trigger)}, ${zoneWords(trigger.rule.timeZone)}`,
    next: nextDueTimes(trigger, now, 3),
  }
}
