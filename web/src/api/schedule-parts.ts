// A time rule as the controls of an editor, and back (automations spec 5.15).
// The controls hold the rules that people write: once, each few hours in a
// window, and once a day. Each other cron rule is "custom": it shows as it
// is, and only the sentence field changes it.
import {
  cronProblem,
  timeTriggerSchema,
  type AutomationTrigger,
  type EventTrigger,
  type TimeTrigger,
} from "@jrnxf/tiller/chat/protocol"
import { z } from "zod"

import { eventFormSchema, formOfEvent, newEvent } from "./event-parts"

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

export function partsOf({ rule }: TimeTrigger): ScheduleParts {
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
export function triggerOfParts(parts: ScheduleParts): TimeTrigger | null {
  const { timeZone } = parts
  if (parts.repeat === "once") {
    if (parts.date === "" || parts.time === "") return null
    const at = `${parts.date}T${parts.time}`
    const parsed = timeTriggerSchema.safeParse({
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

// --- The schedule of the form -----------------------------------------------

export const PRESETS = [
  { value: "once", label: "Once" },
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Weekly" },
  { value: "custom", label: "Custom" },
] as const
export type Preset = (typeof PRESETS)[number]["value"]

/**
 * The value of each control of "When" in the form, also of the ones that do
 * not show. So a look at another preset and back changes nothing, and
 * "Weekly" with Monday to Friday stays weekly.
 */
export const scheduleFormSchema = z.object({
  /** The part that counts: the time below, or the event. */
  start: z.enum(["time", "event"]).default("time"),
  event: eventFormSchema.default(newEvent),
  /** Null: the owner has not chosen when it runs. */
  preset: z.enum(PRESETS.map(({ value }) => value)).nullable(),
  /** `2027-03-01`, for "once". */
  date: z.string(),
  /** `09:00`, for once, daily, weekdays and weekly. */
  time: z.string(),
  every: z.literal(HOUR_STEPS),
  from: z.number(),
  to: z.number(),
  minute: z.number(),
  /** The day field of the hourly rule, and "" for no day. */
  hourDays: z.string(),
  /** The day field of the weekly rule, and "" for no day. */
  weekDays: z.string(),
  /** The text of the cron rule. "" until the owner opens "Custom". */
  cron: z.string(),
  /** The cron rule is written by hand, so no other control replaces it. */
  written: z.boolean(),
})
export type ScheduleForm = z.infer<typeof scheduleFormSchema>

/** The days of a day field, from Sunday (0). */
export function daysOf(field: string): number[] {
  if (field === "") return []
  if (field === ALL_DAYS) return [0, 1, 2, 3, 4, 5, 6]
  if (field === "1-5") return [1, 2, 3, 4, 5]
  return field.split(",").map(Number)
}

/** The day field with one day switched on or off. "" when none is left. */
export function toggleDay(field: string, day: number): string {
  const days = daysOf(field)
  const next = days.includes(day)
    ? days.filter((one) => one !== day)
    : [...days, day]
  return next.length === 0 ? "" : (daysIn(next.join(",")) ?? "")
}

function presetOf(parts: ScheduleParts): Preset {
  if (parts.repeat === "hours") return "hourly"
  if (parts.repeat !== "daily") return parts.repeat
  if (parts.days === ALL_DAYS) return "daily"
  return parts.days === "1-5" ? "weekdays" : "weekly"
}

/**
 * The controls of a trigger. `tomorrow` as `2027-03-01`. No control shows an
 * event, so an event reads as no time.
 */
export function formOfTrigger(
  from: AutomationTrigger | null,
  tomorrow: string,
): ScheduleForm {
  const trigger = from?.kind === "time" ? from : null
  const parts: ScheduleParts =
    trigger === null
      ? { repeat: "daily", timeZone: "UTC", time: "09:00", days: "1-5" }
      : partsOf(trigger)
  const once =
    parts.repeat === "once" ? parts : withRepeat(parts, "once", tomorrow)
  const daily = withRepeat(parts, "daily", tomorrow)
  const hours =
    parts.repeat === "hours" ? parts : withRepeat(parts, "every-1", tomorrow)
  const days = daily.repeat === "daily" ? daily.days : ALL_DAYS
  const weekday = new Date(`${tomorrow}T00:00Z`).getUTCDay()
  return {
    start: from?.kind ?? "time",
    event: from?.kind === "event" ? formOfEvent(from) : newEvent,
    preset: trigger === null ? null : presetOf(parts),
    date: once.repeat === "once" ? once.date : tomorrow,
    time: once.repeat === "once" ? once.time : "09:00",
    ...(hours.repeat === "hours"
      ? {
          every: hours.every,
          from: hours.from,
          to: hours.to,
          minute: hours.minute,
          hourDays: hours.days,
        }
      : { every: 1, from: 9, to: 18, minute: 0, hourDays: ALL_DAYS }),
    // A rule of each day or each weekday has no day of its own.
    weekDays: days === ALL_DAYS || days === "1-5" ? String(weekday) : days,
    cron: parts.repeat === "custom" ? parts.cron : "",
    written: parts.repeat === "custom",
  }
}

function partsOfForm(
  form: ScheduleForm,
  timeZone: string,
): ScheduleParts | null {
  const { date, time, every, from, to, minute, hourDays, weekDays } = form
  switch (form.preset) {
    case null:
      return null
    case "once":
      return { repeat: "once", timeZone, date, time }
    case "hourly":
      return hourDays === ""
        ? null
        : { repeat: "hours", timeZone, every, from, to, minute, days: hourDays }
    case "daily":
      return { repeat: "daily", timeZone, time, days: ALL_DAYS }
    case "weekdays":
      return { repeat: "daily", timeZone, time, days: "1-5" }
    case "weekly":
      return weekDays === ""
        ? null
        : { repeat: "daily", timeZone, time, days: weekDays }
    case "custom":
      return { repeat: "custom", timeZone, cron: form.cron }
  }
}

/** The time of the controls, or null while they do not make one. */
export function triggerOfForm(
  form: ScheduleForm,
  timeZone: string,
): TimeTrigger | null {
  const parts = partsOfForm(form, timeZone)
  const trigger = parts === null ? null : triggerOfParts(parts)
  const parsed = timeTriggerSchema.safeParse(trigger)
  return parsed.success ? parsed.data : null
}

/** What the owner must do before the controls make a time, or null. */
export function scheduleGap(form: ScheduleForm): string | null {
  if (triggerOfForm(form, "UTC") !== null) return null
  switch (form.preset) {
    case null:
      return "Choose when it runs."
    case "once":
      return "Choose a date and a time."
    case "custom": {
      const problem = cronProblem(form.cron)
      return form.cron.trim() === ""
        ? "Write a cron rule."
        : `The cron rule is not valid: ${problem ?? "check it"}.`
    }
    case "hourly":
      if (form.hourDays === "") return "Choose at least one day."
      return "Choose the hours."
    case "weekly":
      if (form.weekDays === "") return "Choose at least one day."
      return "Choose a time."
    default:
      return "Choose a time."
  }
}

/**
 * The controls with another preset. "Custom" starts from the rule that the
 * controls made, and a rule that was written there stays.
 */
export function withPreset(form: ScheduleForm, preset: Preset): ScheduleForm {
  if (preset !== "custom" || form.written || form.preset === "custom") {
    return { ...form, preset }
  }
  const rule = triggerOfForm(form, "UTC")?.rule
  const cron = rule?.type === "cron" ? rule.cron : "0 9 * * 1-5"
  return { ...form, preset, cron }
}

/** The hours with a new step, first or last hour. The window stays valid. */
export function withHours(
  form: ScheduleForm,
  change: Partial<Pick<ScheduleForm, "every" | "from" | "to">>,
): ScheduleForm {
  const next = { ...form, ...change }
  if (change.every !== undefined) {
    return { ...next, ...windowOf(next.from, next.to, next.every) }
  }
  return next
}

/** An event with its defaults written out, in one order of the fields. */
function eventText({ event, filter }: EventTrigger): string {
  const all = { from: "writers", mine: false, pullRequests: false, ...filter }
  return JSON.stringify([
    event,
    Object.entries(all)
      .filter(([, value]) => value !== undefined)
      .toSorted(([a], [b]) => a.localeCompare(b)),
  ])
}

/**
 * True when two triggers fire at the same times, in any form of the rule, or
 * on the same events.
 */
export function sameTrigger(
  a: AutomationTrigger | null,
  b: AutomationTrigger | null,
): boolean {
  if (a === null || b === null) return a === b
  if (a.kind === "event" || b.kind === "event") {
    return a.kind === "event" && b.kind === "event"
      ? eventText(a) === eventText(b)
      : false
  }
  return JSON.stringify(partsOf(a)) === JSON.stringify(partsOf(b))
}

/**
 * The rules nearest to a rule that runs too often, from the shortest step.
 * None of them runs in an hour or on a day that the rule leaves out. The last
 * one, with no step, runs once in each hour of the rule.
 */
export function slowerRules(
  trigger: AutomationTrigger,
): { every: HourStep | null; trigger: TimeTrigger }[] {
  if (trigger.kind === "event") return []
  const { rule } = trigger
  if (rule.type !== "cron") return []
  const [minutes = "", hours = "", date = "", month = "", days = ""] =
    rule.cron.split(" ")
  const { timeZone } = rule
  const minute = Number(/^\d+/.exec(minutes)?.[0] ?? 0)
  const once: TimeTrigger = {
    kind: "time",
    rule: {
      type: "cron",
      cron: `${minute} ${hours} ${date} ${month} ${days}`,
      timeZone,
    },
  }
  const last = { every: null, trigger: once }
  const window = /^(?:\*|(\d+)-(\d+))(?:\/(\d+))?$/.exec(hours)
  const field = daysIn(days)
  // No hourly control holds a rule of some dates, or a list of hours.
  if (window === null || field === null || date !== "*" || month !== "*") {
    return [last]
  }
  const from = Number(window[1] ?? 0)
  const to = Number(window[2] ?? 23)
  const step = Number(window[3] ?? 1)
  const steps = HOUR_STEPS.flatMap((every) => {
    if (every % step !== 0 || from + every > to) return []
    const slower = triggerOfParts({
      repeat: "hours",
      timeZone,
      every,
      from,
      to,
      minute,
      days: field,
    })
    return slower === null ? [] : [{ every, trigger: slower }]
  })
  return [...steps, last]
}
