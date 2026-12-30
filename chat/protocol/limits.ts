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
  /**
   * Unix seconds of the reading of this window: a reading can name only some
   * of the windows. An older runner leaves it out, and `at` of the provider
   * counts.
   */
  at: z.number().optional(),
})

/** The latest windows of one provider, as the runner keeps them. */
export const planLimitsSchema = z.looseObject({
  provider: z.string(),
  /**
   * A hash of the account of the windows, so the app can tell the plans of two
   * machines apart. Left out when the agent did not name its account.
   */
  account: z.string().optional(),
  windows: z.array(planLimitWindowSchema),
  /** Unix seconds of the newest reading of these windows. */
  at: z.number(),
})

/** The answer of `GET /v1/limits`: one entry for each provider with a reading. */
export const limitsAnswerSchema = z.looseObject({
  limits: z.array(planLimitsSchema),
})

export type PlanLimitStatus = z.infer<typeof planLimitStatusSchema>
export type PlanLimitWindow = z.infer<typeof planLimitWindowSchema>
export type PlanLimits = z.infer<typeof planLimitsSchema>
export type LimitsAnswer = z.infer<typeof limitsAnswerSchema>
