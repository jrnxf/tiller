// Whether a text in the palette asks for an automation (automations spec
// 5.15). The palette searches with each text, and a read of a sentence is a
// model turn of the owner. So only a text that names a time, a GitHub event
// or a reminder reaches the reader. The rule is plain words, with no call.
//
// It says yes only to what a search seldom holds. A sentence that it misses
// still works on the Automations page, which reads each text.
import { isReadable } from "./sentence-draft"

const DAY =
  "(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|weekday|weekend"
const WEEKDAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?"
const PART = "morning|noon|afternoon|evening|night|midnight"
const COUNT = String.raw`\d+|other|second|two|three|four|six|eight|twelve`
const CLOCK = String.raw`(?:\d{1,2}(?::\d{2})?(?:\s?[ap]\.?m\b\.?)?|noon|midnight)`

const cues: readonly RegExp[] = [
  // "remind me to check the deploy"
  /\bremind me\b/i,
  // "every weekday", "each morning", "every 2 hours"
  new RegExp(
    String.raw`\b(?:every|each)\s+(?:(?:${COUNT})\s+)?(?:${DAY}|${PART}|min(?:ute)?|h(?:ou)?r|day|week|month|quarter|year)s?\b`,
    "i",
  ),
  // "mondays at 9", "weekdays at noon", "daily at 9", "tomorrow at 14:00"
  new RegExp(
    String.raw`\b(?:${DAY}|${PART}|day|today|tonight|tomorrow|daily|nightly|weekly|monthly|hourly)s?,?\s+at\s+${CLOCK}(?!\S*[a-z])`,
    "i",
  ),
  // "at 9am", "at 17:30", "at noon"
  /\bat\s+(?:\d{1,2}(?::\d{2})?\s?[ap]\.?m\b|\d{1,2}:\d{2}\b|noon\b|midnight\b)/i,
  // "tomorrow morning"
  new RegExp(String.raw`\b(?:today|tomorrow|this)\s+(?:${PART})\b`, "i"),
  // "on friday check the deploy", "check the deploy next monday": the day is
  // the start or the end. "bug on monday view" is a search.
  new RegExp(
    String.raw`^\s*(?:on|next)\s+${WEEKDAY}\b|\b(?:on|next)\s+${WEEKDAY}[\s.!]*$`,
    "i",
  ),
  // A text that starts with its day: "tomorrow check the deploy", "daily, …"
  /^\s*(?:(?:tomorrow|tonight)\b[\s,]|(?:daily|nightly|hourly|weekly|monthly),)/i,
  // "in 2 hours", "in an hour"
  /\bin\s+(?:\d+|an?|two|three)\s+(?:min(?:ute)?|h(?:ou)?r|day|week|month)s?\b/i,
  // "when a pull request opens, review it", "tell me when main goes red",
  // "review it when a pull request opens in acme/web". With no such start and
  // no repository it is a search: "crash when tests fail".
  /(?:^\s*|\b(?:tell|notify|ping|warn|alert|remind) me\s+|\blet me know\s+|^(?=.*\s[\w.-]+\/[\w.-]+).*\b)(?:when(?:ever)?|if|every time|each time)\b(?=.*\b(?:pull requests?|prs?|issues?|labels?|checks?|builds?|tests?|ci|main|master|branch)\b).*\b(?:opens?|opened|open|new|fails?|failed|breaks?|red|labels?|labell?ed|added|adds?)\b/i,
  // "on every new pull request", "for each issue"
  /\b(?:every|each)\s+(?:new\s+)?(?:pull request|pr|issue|failed check|failed build)\b/i,
  // Five cron fields with a star. The runner reads them with no model.
  /(?:^|[\s"'`(])(?=(?:\S+\s+){0,4}\S*\*)[\d*][\d*,/-]*(?:\s+[\d*][\d*,/-]*){4}(?=$|[\s"'`),.:;])/,
]

/** True when the palette reads the text as an automation. */
export function asksForAutomation(text: string): boolean {
  return isReadable(text) && cues.some((cue) => cue.test(text))
}
