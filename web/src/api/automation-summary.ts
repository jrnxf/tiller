// The summary of the form as plain data (automations spec 5.15): one text
// with the source of each part, and the next times. It reads the values that
// the save sends, so it cannot show another automation than the one that is
// saved. The words of a rule and its times come from `describeTrigger`, as in
// each answer of the runner.
import { modeName } from "@jrnxf/tiller/chat/client"
import { zoneWords, type AutomationTrigger } from "@jrnxf/tiller/chat/protocol"
import { describeTrigger, ruleWords } from "@shared/automations/trigger"

import { lowerFirst } from "./automation-view"
import { eventWords } from "./event-parts"
import { clockOf, nextTimes } from "./receipt-view"

import type { ThreadPlace } from "@jrnxf/tiller/chat/protocol"

import type { FormField, FormValues, Mark } from "./automation-form"

/** A part of the summary. With no `field`, it is a word of tiller. */
export type SummaryPart = { text: string; field?: FormField }

export type SummaryNames = {
  runner: (id: string) => string
  place: (place: ThreadPlace | null | undefined) => string | null
  model: (provider: string, model: string) => string
  /**
   * The thread that the runs continue, or that gets the line of a reminder,
   * in words: "the thread “Standup”".
   */
  thread: string | null
}

/** When it starts, in words, also while a part of it is not there yet. */
export function startWords({
  trigger,
  schedule,
  home,
}: Pick<FormValues, "trigger" | "schedule" | "home">): string | null {
  if (trigger !== null) return ruleWords(trigger)
  return schedule.start === "event" ? eventWords(schedule.event, home) : null
}

/** The name of a Mac inside a sentence. */
export const macInSentence = (name: string) =>
  name === "This Mac" ? "this Mac" : name

/** The limit of a trigger on an event (event triggers spec 5.14). */
export function pollWords(
  kind: FormValues["kind"],
  /** The name of the runner that reads GitHub, or null. */
  name: string | null,
): string {
  const catchUp = kind === "run" ? "run" : "alert"
  return `${name ?? "The machine that you choose"} checks GitHub every 60s. While ${name === null ? "it" : macInSentence(name)} sleeps, nothing starts. One catch-up ${catchUp} follows when it wakes.`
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
  const when: SummaryPart[] = [
    {
      text: startWords(values) ?? "At a time that you choose",
      field: "schedule",
    },
    ...(trigger?.kind === "time"
      ? [
          { text: ", " },
          { text: zoneWords(timeZone), field: "timeZone" as const },
        ]
      : []),
  ]
  if (kind === "reminder") {
    const text = values.prompt.trim()
    const as = text === "" ? "" : " as an alert"
    return [
      ...when,
      { text: ", tiller sends you " },
      text === ""
        ? { text: "an alert", field: "prompt" }
        : { text: `“${text}”`, field: "prompt" },
      {
        text:
          names.thread === null
            ? `${as}. `
            : `${as}, and adds a line to ${names.thread}. `,
      },
      ...(values.schedule.start === "event"
        ? [
            {
              text:
                runner === null
                  ? "A machine that you choose"
                  : names.runner(runner),
              field: "runner" as const,
            },
            { text: " checks GitHub. " },
          ]
        : []),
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
      text: names.place(place) ?? "no repository",
      field: "place",
    },
    { text: ". It runs on " },
    {
      text:
        runner === null ? "a machine that you choose" : names.runner(runner),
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
