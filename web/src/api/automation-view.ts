// The detail view of an automation as plain data (automations spec 5.15):
// the line of the head, the next times, the limits, the note, and each row of
// the history. `routes/automation.tsx` draws it. The words of a fact and of a
// time are those of the receipt (`./receipt-view.ts`).
import { formatDuration } from "@jrnxf/tiller/chat/client"
import {
  AUTOMATION_NOTE_MAX_BYTES,
  plainLine,
} from "@jrnxf/tiller/chat/protocol"

import { failureOf, type FailureNames } from "./automation-failures"
import {
  ageWords,
  clockOf,
  dateOf,
  daysBetween,
  isEvent,
  longDay,
  nextTimes,
  zoneOf,
} from "./receipt-view"

import type {
  Automation,
  AutomationResult,
  AutomationRun,
  AutomationSettings,
} from "@jrnxf/tiller/chat/protocol"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** "Today" to "today", for a day inside a sentence. "Thu" stays. */
export const inSentence = (time: string) =>
  time.replace(/^(Today|Tomorrow)\b/, (day) => day.toLowerCase())

/** "another machine" to "Another machine", for the start of a line. A name stays. */
export const atStart = (runner: string) =>
  runner.replace(/^another machine$/, "Another machine")

// --- The head and the next times ---------------------------------------------

/** The run that waits on the owner now, or null. */
export function waitingRun({ lastRun }: Automation): AutomationRun | null {
  return lastRun !== null && lastRun.waitsSince !== null ? lastRun : null
}

/** A run that has no end yet, also one that waits on the owner. */
export function openRun({ lastRun }: Automation): AutomationRun | null {
  return lastRun !== null &&
    (lastRun.outcome === null || lastRun.outcome === "waits")
    ? lastRun
    : null
}

/** Each time that the words of a view count from: see `useNearClock`. */
export const timesOf = (automation: Automation): (number | null)[] => [
  ...automation.next,
  ...(automation.lastRun === null ? [] : runTimesOf(automation.lastRun)),
  automation.noteAt,
]

export const runTimesOf = (run: AutomationRun): (number | null)[] => [
  run.dueAt,
  run.startedAt,
  run.endedAt,
  run.waitsSince,
]

export type HeadLine = {
  state: string
  attention: boolean
  /** The words after the state, each after a dot. */
  more: string[]
}

const plain = (state: string, ...more: string[]): HeadLine => ({
  state,
  attention: false,
  more,
})

export function headLine(automation: Automation, now: number): HeadLine {
  if (automation.deletedAt !== null) return plain("Deleted")
  const wait = waitingRun(automation)
  if (wait !== null) {
    return {
      state: "Waits on you",
      attention: true,
      more: [ageWords(now - (wait.waitsSince ?? now))],
    }
  }
  if (automation.state === "paused") return plain("Paused")
  if (automation.state === "ended") return plain("Ended")
  if (isEvent(automation)) return plain("Active", "On event")
  const next = nextTimes(automation.next, zoneOf(automation), now)
  return next === null ? plain("Active") : plain("Active", `Next ${next.until}`)
}

/** Some browsers put a narrow space before AM and PM, others a plain one. */
const plainSpaces = (text: string): string => text.replaceAll("\u202F", " ")

/**
 * The next times, each with only what the rule and the one before do not say:
 * "Today, 12:00 PM", "2:00 PM", "4:00 PM". Where the words of the rule name
 * the one hour of all of them, they show the day: "Tomorrow", "Tue, Dec 29".
 */
export function nextChips(
  times: readonly number[],
  timeZone: string,
  now: number,
  rule: string,
): { at: number; text: string }[] {
  const ahead = times.filter((at) => at > now)
  const clocks = [...new Set(ahead.map((at) => clockOf(at, timeZone)))]
  // The space keeps "2:30 AM" out of "12:30 AM".
  const ruleSaysClock =
    ahead.length > 1 &&
    clocks.length === 1 &&
    clocks.every((clock) =>
      ` ${plainSpaces(rule)}`.includes(` ${plainSpaces(clock)}`),
    )
  return ahead.map((at, index) => {
    const before = ahead[index - 1]
    const day = longDay(at, now, timeZone)
    const clock = clockOf(at, timeZone)
    if (ruleSaysClock) return { at, text: day }
    return before !== undefined && longDay(before, now, timeZone) === day
      ? { at, text: clock }
      : { at, text: `${day}, ${clock}` }
  })
}

/** Each result place, for a pick. */
export const RESULTS: readonly {
  value: AutomationResult
  title: string
  line: string
}[] = [
  {
    value: "new_thread",
    title: "A new thread each run",
    line: "Each run starts its own thread, with no memory of the last run.",
  },
  {
    value: "continue",
    title: "One thread that continues",
    line: "Each run adds a turn to the same thread and session. The agent remembers the last runs.",
  },
  {
    value: "fresh_session",
    title: "One thread, a fresh session each run",
    line: "All runs post in one thread. Each run starts a new session and reads only the note.",
  },
]

// --- The limits and the note --------------------------------------------------

/** "The rule" to "the rule", for words inside a sentence. */
export const lowerFirst = (text: string) =>
  `${text.slice(0, 1).toLowerCase()}${text.slice(1)}`

/** "At most once an hour", from the shortest time between two runs. */
export function gapWords({ limits: { minGapMs } }: Limits): string {
  return minGapMs === HOUR
    ? "At most once an hour"
    : `At most once every ${formatDuration(minGapMs / 1000)}`
}

/**
 * "At most once an hour, 24 a day", from the limits of the owner. The time
 * between two runs does not hold for an event (event triggers spec 5.8).
 */
export function limitWords(
  { dailyCap, trigger }: Pick<Automation, "dailyCap" | "trigger">,
  { limits }: AutomationSettings,
): string {
  const cap = capOf({ dailyCap }, { limits })
  return isEvent({ trigger })
    ? `One at a time, at most ${cap} a day`
    : `${gapWords({ limits })}, ${cap} a day`
}

type Limits = Pick<AutomationSettings, "limits">

/** The runs a day that the fire task allows: the lower of the two limits. */
function capOf(
  { dailyCap }: Pick<Automation, "dailyCap">,
  { limits }: Limits,
): number {
  return Math.min(dailyCap ?? limits.runsPerDay, limits.runsPerDay)
}

/**
 * "2 of 24 today", as `isCapReached` counts (shared/automations/limits.ts):
 * by the day of the due time in the zone, without a run that failed before
 * it started. An event has no zone, so its day is the last 24h. Null when the
 * loaded history does not hold the whole day.
 */
export function todayWords(
  automation: Automation,
  settings: Limits,
  history: { runs: readonly AutomationRun[]; whole: boolean },
  now: number,
): string | null {
  const zone = zoneOf(automation)
  const event = isEvent(automation)
  const isToday = ({ dueAt }: AutomationRun) =>
    event ? now - dueAt < 24 * HOUR : daysBetween(dueAt, now, zone) === 0
  const oldest = history.runs.at(-1)
  if (!history.whole && oldest !== undefined && isToday(oldest)) return null
  const used = history.runs.filter(
    (run) =>
      isToday(run) &&
      // The runner clears the thread of a run that it took back.
      run.thread !== null &&
      (run.outcome !== "failed" || run.startedAt !== null),
  ).length
  return `${used} of ${capOf(automation, settings)} ${event ? "in the last 24h" : "today"}`
}

/** "74 B of 4 KB". The cap of the note counts UTF-8 bytes. */
export function noteSize(note: string): string {
  const bytes = new TextEncoder().encode(note).length
  const size =
    bytes < 1024
      ? `${bytes} B`
      : `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`
  return `${size} of ${AUTOMATION_NOTE_MAX_BYTES / 1024} KB`
}

// --- The history --------------------------------------------------------------

/** "Today 10:00 AM", "Thu 4:00 PM" or "Mon, Dec 21 9:00 AM", in the zone. */
export function pastTime(at: number, now: number, timeZone: string): string {
  const days = daysBetween(at, now, timeZone)
  const day =
    days <= 0
      ? "Today"
      : days < 7
        ? new Date(at).toLocaleDateString([], { timeZone, weekday: "short" })
        : dateOf(at, now, timeZone, true)
  return `${day} ${clockOf(at, timeZone)}`
}

/** "Wed 10:00 AM to 4:00 PM", or with the second day when it is another one. */
function dueWords(
  { dueAt, dueTo }: AutomationRun,
  now: number,
  timeZone: string,
): string {
  const from = pastTime(dueAt, now, timeZone)
  if (dueTo === null || dueTo === dueAt) return from
  const to =
    daysBetween(dueAt, dueTo, timeZone) === 0
      ? clockOf(dueTo, timeZone)
      : pastTime(dueTo, now, timeZone)
  return `${from} to ${to}`
}

export type HistoryRow = {
  id: string
  /** The outcome in the word of the spec, or what an open run does now. */
  state: string
  tone: "attention" | "failed" | "quiet" | "plain"
  /** The run got the events of an absence of its Mac. */
  catchUp: boolean
  /** The GitHub events that the row holds, in words. Null for a due time. */
  events: string | null
  /** The events started no run, and `detail` says why. */
  passed: boolean
  /** "4 times", for a row that holds more than one due time. */
  times: string | null
  /** What happened, in one line. Null for an alert of a reminder. */
  detail: string | null
  /** What the owner can do about a failure. */
  todo: string | null
  /** The due time, or the first and the last one of the row. */
  when: string
  /** How long it took, or how long it works or waits now. */
  took: string | null
  /** More facts: a wait that is over, and who started it. */
  facts: string[]
  /** "37m late" */
  late: string | null
  /** The thread of the run, when a link opens it. */
  thread: string | null
}

/** Why a due time started no run. */
const PASSED = new Map<string, (runner: string) => string>([
  ["still_working", () => "The run before it still worked."],
  ["waits_on_you", () => "The run before it waited on you."],
  ["daily_cap", () => "The runs of the day reached the limit."],
  ["runner_away", (runner) => `${atStart(runner)} was offline.`],
])

/** Why events started no run. A row can hold one of them or many. */
const EVENTS_PASSED = new Map<string, (runner: string) => string>([
  ["still_working", () => "The run before still worked."],
  ["waits_on_you", () => "The run before waited on you."],
  ["daily_cap", () => "The runs of 24h reached the limit."],
  ["runner_away", (runner) => `${atStart(runner)} was offline.`],
  ["changed", () => "You paused it or changed what starts it."],
])

/** "Missed, 5 events" */
const withEvents = (state: string, count: number) =>
  `${state}, ${count} ${count === 1 ? "event" : "events"}`

const STATES = new Map<string, Pick<HistoryRow, "state" | "tone">>([
  ["ran", { state: "Ran", tone: "plain" }],
  ["quiet", { state: "Quiet", tone: "quiet" }],
  ["failed", { state: "Failed", tone: "failed" }],
  ["skipped", { state: "Skipped", tone: "plain" }],
  ["missed", { state: "Missed", tone: "plain" }],
  ["waits", { state: "Waits on you", tone: "attention" }],
])

export type HistoryNames = FailureNames & {
  timeZone: string
}

export function historyRow(
  run: AutomationRun,
  names: HistoryNames,
  now: number,
): HistoryRow {
  const { outcome, startedAt, endedAt, waitsSince, waitedMs, lateMs } = run
  // An older runner does not send these.
  const events = run.events ?? null
  const base = {
    id: run.id,
    catchUp: run.catchUp === true,
    events: run.eventWords ?? null,
    passed: false,
    times: events === null && run.count > 1 ? `${run.count} times` : null,
    todo: null,
    when: dueWords(run, now, names.timeZone),
    took: null,
    facts: [
      ...(waitedMs !== null && waitedMs >= MINUTE
        ? [`Waited ${ageWords(waitedMs)} for you`]
        : []),
      ...(run.by === "owner"
        ? [names.kind === "reminder" ? "Sent by you" : "Run now by you"]
        : []),
    ],
    late:
      lateMs === null || lateMs < MINUTE ? null : `${ageWords(lateMs)} late`,
    // A runner that does not say has no such field.
    thread: run.threadOpens === false ? null : run.thread,
  }
  if (outcome === null) {
    return startedAt === null
      ? {
          ...base,
          state: "Starting",
          tone: "plain",
          detail:
            now - run.dueAt < 2 * MINUTE
              ? `The run is on its way to ${names.runner}.`
              : `${atStart(names.runner)} did not take the run yet. It starts when ${names.runner} is online.`,
        }
      : {
          ...base,
          state: "Working",
          tone: "plain",
          took: ageWords(now - startedAt),
          detail: "The agent works on it now.",
        }
  }
  const took =
    startedAt === null || endedAt === null
      ? null
      : formatDuration(Math.max(1, (endedAt - startedAt) / 1000))
  const shown = STATES.get(outcome) ?? { state: outcome, tone: "plain" }
  switch (outcome) {
    case "waits":
      return {
        ...base,
        ...shown,
        took: ageWords(now - (waitsSince ?? now)),
        detail: run.detail ?? "It has a question for you.",
      }
    case "failed": {
      const { what, todo } = failureOf(run.reason, names)
      // The detail of a fire that failed on each try is an error of the code.
      const said = run.reason === "fire_failed" ? null : run.detail
      return { ...base, ...shown, took, detail: said ?? what, todo }
    }
    case "skipped":
    case "missed":
      if (events !== null) {
        return {
          ...base,
          ...shown,
          passed: true,
          state: withEvents(shown.state, events),
          // The state has the count, so the words do not say it again.
          events: base.events?.replace(/^\d+ events: /, "") ?? null,
          detail:
            EVENTS_PASSED.get(run.reason ?? "")?.(names.runner) ??
            run.detail ??
            "No run started.",
        }
      }
      return {
        ...base,
        ...shown,
        detail:
          run.detail ??
          PASSED.get(run.reason ?? "")?.(names.runner) ??
          "No run started.",
      }
    default:
      // An alert of a reminder is no run, and it takes no time.
      return names.kind === "reminder" && outcome === "ran"
        ? { ...base, state: "Sent", tone: "plain", detail: run.detail }
        : {
            ...base,
            ...shown,
            took,
            detail:
              run.detail ??
              // The events say enough.
              (base.events !== null
                ? null
                : outcome === "quiet"
                  ? "It had nothing to report."
                  : "It ended with no answer."),
          }
  }
}

/** The rows that the owner started, each with its count. */
export const ownRuns = (runs: readonly AutomationRun[]): ReadonlySet<string> =>
  new Set(runs.filter(({ by }) => by === "owner").map(ownKey))

const ownKey = ({ id, count }: AutomationRun) => `${id}:${count}`

/**
 * The row that a press of "Run now" made, or null while it is on its way.
 * The answer to the press comes before the row, and the row can also join an
 * older one, whose count then goes up.
 */
export function newOwnRun(
  runs: readonly AutomationRun[],
  before: ReadonlySet<string>,
): AutomationRun | null {
  return (
    runs.find((run) => run.by === "owner" && !before.has(ownKey(run))) ?? null
  )
}

// --- A line of an agent -------------------------------------------------------

const CODE_SPAN = /`([^`]+)`/g
/** A fence has no lines of its own in one line, so its marks go. */
const FENCE = /`{3,}/g
const HELD = /\uE002(\d+)\uE003/

/**
 * One line of an agent as plain text, with its code spans apart. The marks of
 * markdown go from the whole line, so a mark around a code span goes too, and
 * a dash after one stays.
 */
export function lineParts(line: string): { code: boolean; text: string }[] {
  const spans: string[] = []
  const held = line
    .replace(/[\uE002\uE003]/g, "")
    .replace(FENCE, "")
    .replace(CODE_SPAN, (_whole, text: string) => {
      spans.push(text)
      return `\uE002${spans.length - 1}\uE003`
    })
  return plainLine(held)
    .split(HELD)
    .map((text, index) =>
      index % 2 === 1
        ? { code: true, text: spans[Number(text)] ?? "" }
        : { code: false, text },
    )
    .filter(({ text }) => text !== "")
}
