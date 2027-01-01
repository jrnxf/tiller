// What an alert is about, for the app.
import { z } from "zod"

/**
 * The parts of an alert that count here. A push of Apple holds its values in
 * the trigger, and `content.data` is empty. An alert that the app gave itself
 * holds them in `content.data`.
 */
export type GivenAlert = {
  request: {
    content: { data?: unknown }
    trigger: unknown
  }
}

const valuesSchema = z.object({
  runner: z.string(),
  /** Only the open box gives it. */
  thread: z.string().optional(),
  /** The answer of an alert did not arrive. */
  failed: z.boolean().optional(),
})
export type AlertTarget = z.infer<typeof valuesSchema>

const pushSchema = z.object({ type: z.literal("push"), payload: z.unknown() })

export function targetOf({ request }: GivenAlert): AlertTarget | null {
  const push = pushSchema.safeParse(request.trigger)
  const values = push.success ? push.data.payload : request.content.data
  return valuesSchema.safeParse(values).data ?? null
}
