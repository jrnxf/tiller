// The receipt of an automation as plain data (automations spec 5.12): the
// facts of the card, the words of a folded one, and what each time says.
// The card draws it (`components/automations/receipt-card.tsx`).
//
// The rule in words is the text of the runner, so the first load of a
// thread does not bring `cronstrue`.
import {
  modeName,
  modelLabelOf,
  providerLabelOf,
  repositoryLabel,
  type AutomationReceipt,
} from "@jrnxf/tiller/chat/client"
import {
  automationTriggerSchema,
  effortName,
  zoneWords,
  type Automation,
  type AutomationFields,
  type AutomationTrigger,
} from "@jrnxf/tiller/chat/protocol"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The fields that a card shows: live, or those of its entry. */
export type ShownFields = AutomationFields & {
  lastRun?: Automation["lastRun"]
  eventTrouble?: Automation["eventTrouble"]
  eventReadAt?: Automation["eventReadAt"]
}

/** The trigger of an entry, or null for a kind that this app does not know. */
export function triggerOf(
  fields: Pick<AutomationFields, "trigger">,
): AutomationTrigger | null {
  const parsed = automationTriggerSchema.safeParse(fields.trigger)
  return parsed.success ? parsed.data : null
}

/** The zone of the trigger. With none, the zone of the device. */
export function zoneOf(fields: AutomationFields): string {
  const trigger = triggerOf(fields)
  return trigger?.kind === "time" ? trigger.rule.timeZone : ownZone()
}

/** False for an event, and for a kind that this app does not know. */
export const hasTimes = ({ trigger }: AutomationFields): boolean =>
  trigger.kind === "time"

export const isEvent = ({ trigger }: Pick<AutomationFields, "trigger">) =>
  trigger.kind === "event"

/** The zone of the device. */
export const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The rule in words with no zone: the Next line names the zone. */
export function whenWords(fields: AutomationFields): string {
  const zone = `, ${zoneWords(zoneOf(fields))}`
  return fields.words.endsWith(zone)
    ? fields.words.slice(0, -zone.length)
    : fields.words
}

/**
 * The rule beside the label When: "When a pull request opens" is then "A pull
 * request opens".
 */
export const whenValue = (words: string): string =>
  words.replace(/^When ([a-z])/, (_whole, first: string) => first.toUpperCase())

/** The part of the old rule that the new one does not have: "9:00 AM". */
export function oldWhen(before: string, after: string): string | null {
  if (before === after) return null
  const kept = new Set(after.split(", "))
  const gone = before.split(", ").filter((part) => !kept.has(part))
  // A date has a comma of its own. With no part gone, the new rule only adds.
  if (gone.length === 0 || /^(Once,|When )/.test(before)) return before
  return gone.join(", ").replace(/^At (?=\d)/, "")
}

type Day = { year: number; month: number; day: number }

function dayOf(at: number, timeZone: string): Day {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(at)
  const part = (type: string) =>
    Number(parts.find((one) => one.type === type)?.value)
  return { year: part("year"), month: part("month"), day: part("day") }
}

/** The days from one time to another on the calendar of the zone. */
export function daysBetween(
  from: number,
  to: number,
  timeZone: string,
): number {
  const index = (at: number) => {
    const { year, month, day } = dayOf(at, timeZone)
    return Date.UTC(year, month - 1, day) / DAY
  }
  return index(to) - index(from)
}

export function clockOf(at: number, timeZone: string): string {
  return new Date(at).toLocaleTimeString([], {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  })
}

export function dateOf(
  at: number,
  now: number,
  timeZone: string,
  weekday: boolean,
) {
  const far = dayOf(at, timeZone).year !== dayOf(now, timeZone).year
  return new Date(at).toLocaleDateString([], {
    timeZone,
    ...(weekday && { weekday: "short" }),
    month: "short",
    day: "numeric",
    // A date of next month, or of last month, needs no year.
    ...(far && Math.abs(at - now) > 180 * DAY && { year: "numeric" }),
  })
}

/** "Today", "Tomorrow" or "Mon, Dec 28", in the zone. */
export function longDay(at: number, now: number, timeZone: string): string {
  const days = daysBetween(now, at, timeZone)
  if (days === 0) return "Today"
  if (days === 1) return "Tomorrow"
  return dateOf(at, now, timeZone, true)
}

/** The day inside "Then …": "today", "tomorrow", "Tue" or "Jan 28". */
function shortDay(at: number, now: number, timeZone: string): string {
  const days = daysBetween(now, at, timeZone)
  if (days === 0) return "today"
  if (days === 1) return "tomorrow"
  return days < 7
    ? new Date(at).toLocaleDateString([], { timeZone, weekday: "short" })
    : dateOf(at, now, timeZone, false)
}

/** "in 1h". From one day on, it counts the days of the calendar. */
function untilWords(at: number, now: number, timeZone: string): string {
  const ms = at - now
  if (ms < HOUR) return `in ${Math.max(1, Math.floor(ms / MINUTE))}m`
  if (ms < DAY) return `in ${Math.floor(ms / HOUR)}h`
  return `in ${daysBetween(now, at, timeZone)}d`
}

/** "Then 2:00 PM and 4:00 PM", or "Then Tue and Wed, 9:00 AM". */
function thenWords(
  first: number,
  later: readonly number[],
  now: number,
  timeZone: string,
): string | null {
  if (later.length === 0) return null
  const all = [first, ...later]
  const days = all.map((at) => daysBetween(now, at, timeZone))
  const clocks = all.map((at) => clockOf(at, timeZone))
  const names = later.map((at) => shortDay(at, now, timeZone))
  const laterClocks = clocks.slice(1)
  if (clocks.every((clock) => clock === clocks[0])) {
    return `Then ${names.join(" and ")}, ${clocks[0]}`
  }
  if (days.every((day) => day === days[0])) {
    return `Then ${laterClocks.join(" and ")}`
  }
  if (names.every((name) => name === names[0])) {
    return `Then ${names[0]}, ${laterClocks.join(" and ")}`
  }
  return `Then ${laterClocks
    .map((clock, index) =>
      days[index + 1] === days[0] ? clock : `${names[index]} ${clock}`,
    )
    .join(" and ")}`
}

export type NextTimes = {
  at: number
  /** "Today, 12:00 PM", on the clock of the zone. */
  time: string
  /** "New York time". It always shows: a wrong zone must be easy to see. */
  zone: string
  /** "in 1h" */
  until: string
  /** The two times after it. Null when there are none. */
  later: string | null
}

/** The next times of an automation, or null when none is ahead. */
export function nextTimes(
  times: readonly number[],
  timeZone: string,
  now: number,
): NextTimes | null {
  const [first, ...later] = times.filter((at) => at > now)
  if (first === undefined) return null
  return {
    at: first,
    time: `${longDay(first, now, timeZone)}, ${clockOf(first, timeZone)}`,
    zone: zoneWords(timeZone),
    until: untilWords(first, now, timeZone),
    later: thenWords(first, later, now, timeZone),
  }
}

/** The age of a wait or of a run, in its largest unit: "18m", "2h", "3d". */
export function ageWords(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / MINUTE))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

/** The run that waits on the owner now, or null. */
export function waitOf(
  fields: ShownFields,
): { text: string; since: number; thread: string | null } | null {
  const run = fields.lastRun
  if (run === undefined || run === null || run.waitsSince === null) return null
  const which =
    run.by === "owner"
      ? "The run that you started"
      : `The ${clockOf(run.dueAt, zoneOf(fields))} run`
  return {
    text: `${which}: ${run.detail ?? "It has a question for you."}`,
    since: run.waitsSince,
    thread: run.thread,
  }
}

export type ReceiptNames = {
  /** The thread that shows the card. */
  thread: string | undefined
  /** The name of a runner, for the owner: "This Mac". */
  runner: (id: string) => string
}

export type Fact = {
  key: string
  label: string
  value: string
  /** The value before the act, to strike out. */
  was: string | null
  /** A long text of the owner, which the card cuts after a few lines. */
  long?: boolean
}

export function resultWords(
  fields: Pick<AutomationFields, "result" | "thread">,
  thread: string | undefined,
): string {
  const where =
    fields.thread === null
      ? "One thread"
      : fields.thread === thread
        ? "This thread"
        : "Another thread"
  switch (fields.result) {
    case "new_thread":
      return "A new thread for each run"
    case "continue":
      return `${where}, each run continues it`
    case "fresh_session":
      return `${where}, fresh session each run`
    default:
      return fields.result ?? "None"
  }
}

function modelWords({ provider, model }: AutomationFields): string {
  if (model !== null && model !== "") return modelLabelOf(model)
  return provider === null
    ? "The default model"
    : `The default model of ${providerLabelOf(provider)}`
}

/** Who can start it, for an event that a stranger can cause. */
function fromWords(fields: AutomationFields): string | null {
  const trigger = triggerOf(fields)
  if (trigger?.kind !== "event") return null
  if (trigger.event === "label.added") return null
  if (
    trigger.event === "check.failed" &&
    trigger.filter.pullRequests !== true
  ) {
    return null
  }
  const who =
    trigger.filter.from === "anyone" ? "Anyone" : "People with write access"
  return "mine" in trigger.filter && trigger.filter.mine === true
    ? `${who}, and you`
    : who
}

type FactRow = {
  key: string
  label: string
  read: (fields: AutomationFields, names: ReceiptNames) => string | null
  /** The kind that shows it always. Each other one shows it once it changed. */
  shows?: "run" | "both"
  long?: boolean
}

/** The facts under When and Next, in the order of the card. */
const FACTS: readonly FactRow[] = [
  { key: "from", label: "From", shows: "both", read: fromWords },
  {
    key: "result",
    label: "Result",
    shows: "run",
    read: (fields, { thread }) =>
      fields.result === null ? null : resultWords(fields, thread),
  },
  {
    key: "mode",
    label: "Mode",
    shows: "run",
    // "" is the default mode of an agent that ranks none.
    read: ({ permissionMode: mode }) =>
      mode === null ? null : mode === "" ? "Its own default" : modeName(mode),
  },
  {
    key: "runner",
    label: "Runs on",
    shows: "run",
    read: ({ runner }, names) =>
      runner === null ? null : names.runner(runner),
  },
  { key: "name", label: "Name", read: ({ name }) => name },
  { key: "prompt", label: "Text", read: ({ prompt }) => prompt, long: true },
  {
    key: "place",
    label: "Place",
    read: ({ place }) => repositoryLabel(place ?? undefined) ?? "No repository",
  },
  { key: "model", label: "Model", read: modelWords },
  {
    key: "effort",
    label: "Effort",
    read: ({ effort }) =>
      effort === null ? "The default of the model" : effortName(effort),
  },
  {
    key: "quiet",
    label: "Quiet",
    read: ({ quiet }) =>
      quiet === true
        ? "Tells you only about a problem or a change"
        : "Tells you about each run",
  },
  {
    key: "cap",
    label: "Limit",
    read: ({ dailyCap }) =>
      dailyCap === null
        ? null
        : `${dailyCap} ${dailyCap === 1 ? "run" : "runs"} a day`,
  },
]

/**
 * One fact of an automation, in the words of the card. Null when the
 * automation has none.
 */
export function factValue(
  key: string,
  fields: AutomationFields,
  names: ReceiptNames,
): string | null {
  return FACTS.find((fact) => fact.key === key)?.read(fields, names) ?? null
}

/**
 * The facts under When and Next. A fact that is no part of each card shows
 * only when the act changed it, with the old value beside it.
 */
export function factsOf(
  receipt: AutomationReceipt,
  shown: ShownFields,
  names: ReceiptNames,
): Fact[] {
  return FACTS.flatMap(({ key, label, read, shows, long }) => {
    const value = read(shown, names)
    if (value === null) return []
    const before = beforeOf(receipt)
    const old = before === null ? null : read(before, names)
    // Only what the act changed. The owner can change more on the card.
    const was =
      old !== null && old !== value && old !== read(receipt.after, names)
        ? old
        : null
    if (was === null && shows !== "both" && shows !== shown.kind) return []
    return [{ key, label, value, was, ...(long === true && { long }) }]
  })
}

/** The fields before a change. Each other act changes no field to strike. */
export function beforeOf({
  act,
  before,
}: AutomationReceipt): AutomationFields | null {
  return act === "changed" ? before : null
}

/** The old rule and the old zone, for the When and the Next line. */
export function oldTimes(
  receipt: AutomationReceipt,
  shown: AutomationFields,
): { when: string | null; zone: string | null } {
  const before = beforeOf(receipt)
  if (before === null) return { when: null, zone: null }
  const { after } = receipt
  const zone = zoneWords(zoneOf(before))
  return {
    when:
      whenWords(before) === whenWords(after)
        ? null
        : oldWhen(whenWords(before), whenWords(shown)),
    zone:
      !hasTimes(before) ||
      zone === zoneWords(zoneOf(after)) ||
      zone === zoneWords(zoneOf(shown))
        ? null
        : zone,
  }
}

export const wordOf = ({ kind }: Pick<AutomationFields, "kind">) =>
  kind === "reminder" ? "reminder" : "automation"

/** What a folded receipt says after the name: the state of now. */
export function foldedWords(shown: ShownFields | "deleted"): string {
  if (shown === "deleted") return "is deleted"
  if (shown.state === "paused") return "is paused"
  if (shown.state === "ended") return "has ended"
  const when = whenWords(shown)
  if (when.startsWith("At ")) return `now runs at ${when.slice(3)}`
  if (when.startsWith("Once, on ")) return `now runs once, on ${when.slice(9)}`
  return `now runs ${when.slice(0, 1).toLowerCase()}${when.slice(1)}`
}

/**
 * Whether a receipt shows as the card or folds. Only the newest one of its
 * automation is a card, so no two cards look current.
 */
export function isCurrent(
  receipt: AutomationReceipt,
  newest: ReadonlyMap<string, AutomationReceipt>,
): boolean {
  return (newest.get(receipt.automation)?.seq ?? receipt.seq) <= receipt.seq
}
