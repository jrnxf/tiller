import { z } from "zod"

/** The status of a plan window. Codex gives none, so the runner sets one. */
export const planLimitStatusSchema = z.enum([
  "allowed",
  "allowed_warning",
  "rejected",
])

/** One usage window of a subscription (more drivers, section 5.8). */
export const planLimitWindowSchema = z.looseObject({
  /** "five_hour", "seven_day", or another name such as "1440m". */
  window: z.string(),
  /** "5h", "Week", or the name of another window. */
  label: z.string(),
  /** A fraction: 0 is unused, 1 is the whole window. */
  utilization: z.number(),
  /** Unix seconds. */
  resetsAt: z.number(),
  status: planLimitStatusSchema,
})

/** The latest windows of one provider, in memory on the runner. */
export const planLimitsSchema = z.looseObject({
  provider: z.string(),
  windows: z.array(planLimitWindowSchema),
  /** Unix seconds of the last reading. */
  at: z.number(),
})

/** The answer of `GET /v1/limits`: one entry for each provider with a reading. */
export const limitsAnswerSchema = z.looseObject({
  limits: z.array(planLimitsSchema),
})

const looseLimitsSchema = planLimitsSchema.extend({
  windows: z.array(z.unknown()),
})

/**
 * The plan limits that came over the line of a runner (`limits` of the
 * `machine` frame). A window or a provider that this side cannot read, as
 * from a newer runner, drops out alone. A runner that sends none gives none.
 */
export function readPlanLimits(value: unknown): PlanLimits[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((each: unknown) => {
    const entry = looseLimitsSchema.safeParse(each)
    if (!entry.success) return []
    const windows = entry.data.windows.flatMap((one) => {
      const window = planLimitWindowSchema.safeParse(one)
      return window.success ? [window.data] : []
    })
    return windows.length === 0 ? [] : [{ ...entry.data, windows }]
  })
}

export type PlanLimitStatus = z.infer<typeof planLimitStatusSchema>
export type PlanLimitWindow = z.infer<typeof planLimitWindowSchema>
export type PlanLimits = z.infer<typeof planLimitsSchema>
export type LimitsAnswer = z.infer<typeof limitsAnswerSchema>
