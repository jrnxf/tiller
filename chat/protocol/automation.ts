// The trigger of an automation (automations spec 5.2). The service, the
// runner and the web app read the same shape and refuse the same things.
//
// The checks of a cron rule and of a time zone are here too. The schedules
// of the agents in code use the same two (platform/define/triggers.ts).
import { z } from "zod"

import { eventTriggerSchema } from "./automation-events"

const cronFields: readonly {
  name: string
  min: number
  max: number
  /** The slot engine throws on a larger step. */
  maxStep: number
}[] = [
  { name: "minute", min: 0, max: 59, maxStep: 60 },
  { name: "hour", min: 0, max: 23, maxStep: 24 },
  { name: "day of month", min: 1, max: 31, maxStep: 31 },
  { name: "month", min: 1, max: 12, maxStep: 12 },
  { name: "day of week", min: 0, max: 7, maxStep: 7 },
]

/** What is wrong with a cron rule of five fields, or null. */
export function cronProblem(cron: string): string | null {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== cronFields.length) {
    return "it needs 5 fields separated by spaces"
  }
  for (const [index, part] of parts.entries()) {
    const field = cronFields[index]
    if (!field) continue
    for (const item of part.split(",")) {
      const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(item)
      if (!match) return `${field.name} "${item}" is not valid`
      const [, , from, to, step] = match
      for (const value of [from, to]) {
        if (value === undefined) continue
        const number = Number(value)
        if (number < field.min || number > field.max) {
          return `${field.name} ${number} is outside ${field.min}-${field.max}`
        }
      }
      if (from !== undefined && to !== undefined && Number(from) > Number(to)) {
        return `${field.name} range "${item}" runs backwards`
      }
      if (step !== undefined && Number(step) > field.maxStep) {
        return `${field.name} step ${step} is over ${field.maxStep}`
      }
      // The slot engine throws on a step from one number.
      if (from !== undefined && to === undefined && step !== undefined) {
        return `${field.name} "${item}" needs a range before the step, like "${from}-${field.max}/${step}"`
      }
    }
  }
  return null
}

/**
 * True for the name of an IANA time zone. An offset such as "+01:00" is not
 * a name, and neither is a name in another case ("utc").
 */
export function isTimeZone(timeZone: string): boolean {
  if (!/^[A-Za-z]/.test(timeZone)) return false
  try {
    const known = new Intl.DateTimeFormat("en-US", {
      timeZone,
    }).resolvedOptions().timeZone
    // The runtime takes a name in any case and gives it back in its own. A
    // browser also gives another name for a link ("Asia/Calcutta" for
    // "Asia/Kolkata"), and the link is a good name. Such a browser cannot see
    // the wrong case of a link. The service sees it and refuses the save.
    return known === timeZone || known.toLowerCase() !== timeZone.toLowerCase()
  } catch {
    return false
  }
}

const timeZoneSchema = z.string().refine(isTimeZone, {
  error: (issue) => `"${String(issue.input)}" is not an IANA time zone.`,
})

const cronSchema = z
  .string()
  .superRefine((cron, context) => {
    const problem = cronProblem(cron)
    if (problem !== null) {
      context.addIssue({
        code: "custom",
        message: `The cron rule is not valid: ${problem}.`,
      })
    }
  })
  .overwrite((cron) => cron.trim().split(/\s+/).join(" "))

/** A time rule that repeats: five cron fields, in a time zone. */
export const cronRuleSchema = z.looseObject({
  type: z.literal("cron"),
  cron: cronSchema,
  timeZone: timeZoneSchema,
})
export type CronRule = z.infer<typeof cronRuleSchema>

/** A time rule for one time. The zone gives the local time its instant. */
export const onceRuleSchema = z.looseObject({
  type: z.literal("once"),
  /** A local date and time to the minute, with no offset: `2027-03-01T09:00`. */
  at: z.iso
    .datetime({ local: true, precision: -1 })
    .regex(/\d$/, "Write the time with no offset, like 2027-03-01T09:00."),
  timeZone: timeZoneSchema,
})
export type OnceRule = z.infer<typeof onceRuleSchema>

/** A trigger that fires at its due times. */
export const timeTriggerSchema = z.looseObject({
  kind: z.literal("time"),
  rule: z.discriminatedUnion("type", [cronRuleSchema, onceRuleSchema]),
})
export type TimeTrigger = z.infer<typeof timeTriggerSchema>

/** When an automation fires: at a time, or on an event of GitHub. */
export const automationTriggerSchema = z.discriminatedUnion("kind", [
  timeTriggerSchema,
  eventTriggerSchema,
])
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>

/** "New York time" for America/New_York, and "UTC" for UTC. */
export function zoneWords(timeZone: string): string {
  const place = (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ")
  return place === "UTC" ? place : `${place} time`
}
