// The due times and the words of an automation trigger (automations spec
// 5.2 and 5.3, event triggers spec 5.1). An event trigger has no due time. The time math is that of `slots.ts`.
import { zoneWords } from "@jrnxf/tiller/chat/protocol"
import cronstrue from "cronstrue"

import {
  distinctSlots,
  nextSlots,
  slotsInRange,
  type LocalSlot,
} from "../triggers/slots"

import type {
  AutomationTrigger,
  EventTrigger,
  OnceRule,
} from "@jrnxf/tiller/chat/protocol"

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
  if (trigger.kind === "event") return []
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
  if (trigger.kind === "event") return []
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

/** "When a pull request opens in owner/name". */
function eventWords({ event, filter }: EventTrigger): string {
  const { repository } = filter
  switch (event) {
    case "pull_request.opened":
      return `When a pull request opens in ${repository}`
    case "issue.opened":
      return `When an issue opens in ${repository}`
    case "label.added":
      return `When the label ${filter.label} is added in ${repository}`
    case "check.failed":
      return filter.pullRequests
        ? `When a check fails on a pull request of ${repository}`
        : `When a check fails on ${filter.branch ?? "the default branch"} of ${repository}`
  }
}

/**
 * The trigger in words, with no zone: "At 9:00 AM, Monday through Friday",
 * or "When a pull request opens in owner/name".
 */
export function ruleWords(trigger: AutomationTrigger): string {
  if (trigger.kind === "event") return eventWords(trigger)
  const { rule } = trigger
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
 * the next three due times after `now`. An event has no zone and no times.
 */
export function describeTrigger(
  trigger: AutomationTrigger,
  now: Date,
): { words: string; next: LocalSlot[] } {
  return {
    words:
      trigger.kind === "event"
        ? ruleWords(trigger)
        : `${ruleWords(trigger)}, ${zoneWords(trigger.rule.timeZone)}`,
    next: nextDueTimes(trigger, now, 3),
  }
}
