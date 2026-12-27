// The summary of the form as plain data (automations spec 5.15): one text
// with the source of each part, and the next times. It reads the values that
// the save sends, so it cannot show another automation than the one that is
// saved. The words of a rule and its times come from `describeTrigger`, as in
// each answer of the service.
import { modeName, repositoryLabel } from "@jrnxf/tiller/chat/client"
import { zoneWords, type AutomationTrigger } from "@jrnxf/tiller/chat/protocol"
import { describeTrigger, ruleWords } from "@platform/automations/trigger"

import { lowerFirst } from "./automation-view"
import { clockOf, nextTimes } from "./receipt-view"

import type { FormField, FormValues, Mark } from "./automation-form"

/** A part of the summary. With no `field`, it is a word of tiller. */
export type SummaryPart = { text: string; field?: FormField }

export type SummaryNames = {
  runner: (id: string) => string
  model: (provider: string, model: string) => string
  /**
   * The thread that the runs continue, or that gets the line of a reminder,
   * in words: "the thread “Standup”".
   */
  thread: string | null
}

export function resultPart(
  { result }: Pick<FormValues, "result">,
  thread: string | null,
): { lead: string; text: string } {
  if (result === "new_thread") {
    return { lead: "starts", text: "a new thread each run" }
  }
  const where = thread ?? "one thread"
  return {
    lead: "posts to",
    text:
      result === "continue"
        ? `${where}, which each run continues`
        : `${where}, a fresh session each run`,
  }
}

export function summaryOf(
  values: FormValues,
  names: SummaryNames,
): SummaryPart[] {
  const { kind, trigger, timeZone, place, runner, model, mode } = values
  const name = values.name.trim()
  const when: SummaryPart[] =
    trigger === null
      ? [{ text: "At a time that you choose", field: "schedule" }]
      : [
          { text: ruleWords(trigger), field: "schedule" },
          ...(trigger.kind === "event"
            ? []
            : [
                { text: ", " },
                { text: zoneWords(timeZone), field: "timeZone" as const },
              ]),
        ]
  if (kind === "reminder") {
    const text = values.prompt.trim()
    return [
      ...when,
      { text: ", tiller sends you " },
      text === ""
        ? { text: "a push", field: "prompt" }
        : { text: `“${text}”`, field: "prompt" },
      {
        text:
          names.thread === null
            ? " as a push. "
            : ` as a push, and adds a line to ${names.thread}. `,
      },
      { text: "No model runs.", field: "kind" },
    ]
  }
  const result = resultPart(values, names.thread)
  return [
    ...when,
    { text: ", tiller works on " },
    name === ""
      ? { text: "your prompt", field: "prompt" }
      : { text: `“${name}”`, field: "name" },
    { text: place === null ? " with " : " in " },
    {
      text: repositoryLabel(place ?? undefined) ?? "no repository",
      field: "place",
    },
    { text: ". It runs on " },
    {
      text: runner === null ? "a Mac that you choose" : names.runner(runner),
      field: "runner",
    },
    { text: " with " },
    { text: names.model(model.provider, model.model), field: "model" },
    ...(mode === ""
      ? []
      : [
          { text: " in " },
          { text: lowerFirst(modeName(mode)), field: "mode" as const },
          { text: " mode" },
        ]),
    { text: `, and ${result.lead} ` },
    { text: result.text, field: "result" },
    { text: ". " },
    {
      text: values.quiet
        ? "A run with nothing to report stays quiet."
        : "Each run tells you when it ends.",
      field: "quiet",
    },
  ]
}

export type RunTime = {
  at: number
  /** "Today, 12:00 PM", on the clock of the rule. */
  time: string
  /** "in 1h" */
  until: string
  /** What the owner must know about this time, or null. */
  note: string | null
}

const wallFormats = new Map<string, Intl.DateTimeFormat>()

/** `2027-03-01T09:00` on the clock of a zone. */
function wallOf(at: number, timeZone: string): string {
  let format = wallFormats.get(timeZone)
  if (format === undefined) {
    format = new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      dateStyle: "short",
      timeStyle: "short",
    })
    wallFormats.set(timeZone, format)
  }
  return format.format(at).replace(" ", "T")
}

/** "2:30 AM", from the digits of a local time. */
const clockWords = (wall: string) => clockOf(Date.parse(`${wall}Z`), "UTC")

/**
 * The next three times, and none for an event. A time on another clock than
 * the one of the device names both. A local time that a clock change skips
 * says where it went.
 */
export function runTimes(
  trigger: AutomationTrigger,
  now: number,
  device: string,
): RunTime[] {
  if (trigger.kind === "event") return []
  const { timeZone } = trigger.rule
  return describeTrigger(trigger, new Date(now)).next.flatMap(({ at, key }) => {
    const next = nextTimes([at], timeZone, now)
    if (next === null) return []
    const wall = wallOf(at, timeZone)
    const there = wallOf(at, device)
    const meant = key.slice(0, 16)
    const here = nextTimes([at], device, now)
    const notes = [
      wall !== meant &&
        `The clocks change, so there is no ${clockWords(meant)} that day.`,
      wall !== there &&
        here !== null &&
        `${wall.slice(0, 10) === there.slice(0, 10) ? clockWords(there) : here.time} on this device`,
    ].filter((note) => note !== false)
    return [
      {
        at,
        time: next.time,
        until: next.until,
        note: notes.length === 0 ? null : notes.join(" "),
      },
    ]
  })
}

/** How the summary draws a part. */
export type PartLook = "bold" | "dotted" | "guess" | "plain"

export function lookOf(mark: Mark): PartLook {
  if (mark === "sentence" || mark === "changed") return "bold"
  if (mark === "guess") return "guess"
  return mark === "default" ? "dotted" : "plain"
}
