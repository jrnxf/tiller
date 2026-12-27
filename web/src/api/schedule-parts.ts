// A time rule as the controls of an editor, and back (automations spec 5.15).
// The controls hold the rules that people write: once, each few hours in a
// window, and once a day. Each other cron rule is "custom": it shows as it
// is, and only the sentence field changes it.
import {
  automationTriggerSchema,
  type AutomationTrigger,
} from "@jrnxf/tiller/chat/protocol"

/** The steps of an hourly rule that divide a day. */
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const
export type HourStep = (typeof HOUR_STEPS)[number]

export type ScheduleParts = { timeZone: string } & (
  | {
      repeat: "once"
      /** `2027-03-01` */
      date: string
      /** `09:00` */
      time: string
    }
  | {
      repeat: "hours"
      every: HourStep
      /** The first and the last hour of the window. */
      from: number
      to: number
      minute: number
      days: string
    }
  | { repeat: "daily"; time: string; days: string }
  | { repeat: "custom"; cron: string }
)

export const ALL_DAYS = "*"
export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const

/** The picks of days, in the form of the day field of a cron rule. */
export const DAY_PICKS: readonly { value: string; label: string }[] = [
  { value: ALL_DAYS, label: "Every day" },
  { value: "1-5", label: "Weekdays" },
  { value: "0,6", label: "Weekends" },
  ...[1, 2, 3, 4, 5, 6, 0].map((day) => ({
    value: String(day),
    label: DAY_NAMES[day] ?? "",
  })),
]

/**
 * The day field in one form, so "1,2,3,4,5" reads as weekdays and "7" as
 * Sunday. Null for a field with a step, which no control shows.
 */
function daysIn(field: string): string | null {
  if (field === "*") return ALL_DAYS
  const days = new Set<number>()
  for (const item of field.split(",")) {
    const match = /^(\d)(?:-(\d))?$/.exec(item)
    if (match === null) return null
    const from = Number(match[1])
    const to = Number(match[2] ?? match[1])
    for (let day = from; day <= to; day += 1) days.add(day % 7)
  }
  const list = [...days].toSorted((a, b) => a - b).join(",")
  if (list === "0,1,2,3,4,5,6") return ALL_DAYS
  return list === "1,2,3,4,5" ? "1-5" : list
}

/** "Weekdays", or "Mon, Wed and Fri" for days that no pick holds. */
export function daysLabel(days: string): string {
  const pick = DAY_PICKS.find((one) => one.value === days)
  if (pick !== undefined) return pick.label
  const names = days
    .split(",")
    .map((day) => (DAY_NAMES[Number(day)] ?? day).slice(0, 3))
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`
}

const two = (value: number) => String(value).padStart(2, "0")
const whole = (field: string) => (/^\d+$/.test(field) ? Number(field) : null)

export function partsOf({ rule }: AutomationTrigger): ScheduleParts {
  const { timeZone } = rule
  if (rule.type === "once") {
    const [date = "", time = ""] = rule.at.split("T")
    return { repeat: "once", timeZone, date, time: time.slice(0, 5) }
  }
  const { cron } = rule
  const custom: ScheduleParts = { repeat: "custom", timeZone, cron }
  const [minuteField = "", hourField = "", date, month, dayField = ""] =
    cron.split(" ")
  const minute = whole(minuteField)
  const days = daysIn(dayField)
  if (minute === null || days === null || date !== "*" || month !== "*") {
    return custom
  }
  const hour = whole(hourField)
  if (hour !== null) {
    const time = `${two(hour)}:${two(minute)}`
    return { repeat: "daily", timeZone, time, days }
  }
  const window = /^(?:\*|(\d+)-(\d+))(?:\/(\d+))?$/.exec(hourField)
  const every = HOUR_STEPS.find((step) => step === Number(window?.[3] ?? 1))
  if (window === null || every === undefined) return custom
  return {
    repeat: "hours",
    timeZone,
    every,
    from: Number(window[1] ?? 0),
    to: Number(window[2] ?? 23),
    minute,
    days,
  }
}

/**
 * The trigger of the controls, or null while a date or a time is empty or
 * not valid. A date input takes a year of 6 digits.
 */
export function triggerOfParts(parts: ScheduleParts): AutomationTrigger | null {
  const { timeZone } = parts
  if (parts.repeat === "once") {
    if (parts.date === "" || parts.time === "") return null
    const at = `${parts.date}T${parts.time}`
    const parsed = automationTriggerSchema.safeParse({
      kind: "time",
      rule: { type: "once", at, timeZone },
    })
    return parsed.success ? parsed.data : null
  }
  const cron = cronOf(parts)
  return cron === null
    ? null
    : { kind: "time", rule: { type: "cron", cron, timeZone } }
}

function cronOf(
  parts: Exclude<ScheduleParts, { repeat: "once" }>,
): string | null {
  switch (parts.repeat) {
    case "custom":
      return parts.cron
    case "daily": {
      if (parts.time === "") return null
      const [hour, minute] = parts.time.split(":").map(Number)
      return `${minute ?? 0} ${hour ?? 0} * * ${parts.days}`
    }
    case "hours": {
      const { every, from, to, minute, days } = parts
      const all = from === 0 && to === 23
      const step = every === 1 ? "" : `/${every}`
      return `${minute} ${all ? "*" : `${from}-${to}`}${step} * * ${days}`
    }
  }
}

/** The value of the repeat control: "once", "daily", "custom" or "every-2". */
export type Repeat = "once" | "daily" | "custom" | `every-${HourStep}`

export const repeatOf = (parts: ScheduleParts): Repeat =>
  parts.repeat === "hours" ? `every-${parts.every}` : parts.repeat

/**
 * The window, made wider when it has no room for a second run of the step:
 * to midnight first, and then to the hours before it on the same step.
 */
function windowOf(from: number, to: number, every: HourStep) {
  if (from + every <= to) return { from, to }
  return { from: from + every <= 23 ? from : from % every, to: 23 }
}

/**
 * The parts with another repeat. Each part that both have stays, so a change
 * of one control never moves the time, the days or the zone.
 */
export function withRepeat(
  parts: ScheduleParts,
  repeat: Repeat,
  tomorrow: string,
): ScheduleParts {
  const { timeZone } = parts
  const days =
    parts.repeat === "daily" || parts.repeat === "hours" ? parts.days : ALL_DAYS
  const time =
    parts.repeat === "hours"
      ? `${two(parts.from)}:${two(parts.minute)}`
      : parts.repeat === "custom" || parts.time === ""
        ? "09:00"
        : parts.time
  if (repeat === "custom") return parts
  if (repeat === "daily") return { repeat, timeZone, time, days }
  if (repeat === "once") return { repeat, timeZone, date: tomorrow, time }
  const every = HOUR_STEPS.find((step) => repeat === `every-${step}`) ?? 1
  if (parts.repeat === "hours") {
    return { ...parts, every, ...windowOf(parts.from, parts.to, every) }
  }
  const [hour = 9, minute = 0] = time.split(":").map(Number)
  // From the time of the day until 6:00 PM, or until midnight after it.
  const window = windowOf(hour, hour < 18 ? 18 : 23, every)
  return { repeat: "hours", timeZone, every, ...window, minute, days }
}
