// The words of a reminder (automations spec 5.6): one push, and one line in a
// thread. No model runs.
import { REMINDER_TEXT_MAX } from "@jrnxf/tiller/chat/protocol"

import { LATE_AFTER_MS, lateWords } from "./late"

import type { FiredEvents } from "./first-message"
import type { AutomationPush } from "./push"

/** What a reminder says: the text of the owner, and what it fired on. */
export type ReminderWords = {
  prompt: string
  events?: Pick<FiredEvents, "words"> | undefined
}

/** The text of the line in the thread. */
export const reminderLine = (words: ReminderWords): string =>
  textOf(words, REMINDER_TEXT_MAX)

/** The push of a reminder. More than 1m after its due time, it says so. */
export function reminderPush(
  words: ReminderWords & { name: string; dueAt: Date; now: Date; url: string },
): AutomationPush {
  const { name, dueAt, now, url } = words
  const late = now.getTime() - dueAt.getTime()
  const text = textOf(words)
  return {
    title: name,
    body: late > LATE_AFTER_MS ? `${text} (late by ${lateWords(late)})` : text,
    url,
  }
}

/** The text of the owner, with one more line for the events. */
function textOf({ prompt, events }: ReminderWords, max = Infinity): string {
  if (events === undefined) return prompt
  const line = `\n${events.words}`
  if (prompt.length + line.length <= max) return prompt + line
  // The events are the news, so the text gives way.
  const room = Math.max(0, max - line.length - 1)
  const start = prompt.slice(0, room).replace(/[\uD800-\uDBFF]$/, "")
  return `${start}…${line}`.slice(0, max)
}
