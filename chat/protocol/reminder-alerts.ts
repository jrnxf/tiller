// The alert of a reminder in an open app (automations spec 5.6). The window of
// the Mac app follows `GET /v1/alerts/events?machine=` on the socket of a
// runner, and says what became of each reminder with `POST /v1/alerts/:run`.
// So the runner knows whether the owner could see it. The door serves neither
// path: a phone gets a push.
import { z } from "zod"

import { QUIET_MAX_MS } from "./seen"

/** The name of the event of a due reminder on `GET /v1/alerts/events`. */
export const REMINDER_EVENT = "reminder"

/**
 * The id of the computer that a window runs on. Two windows of one computer
 * give the same one, so they show one alert.
 */
export const alertMachineSchema = z.string().regex(/^[\w-]{1,64}$/)

/** The data of a `reminder` event. */
export const reminderAlertSchema = z.object({
  /** The id of the run. The same reminder comes again with the same one. */
  run: z.string(),
  automation: z.string(),
  /** The thread that a click opens. Null: the page of the automation. */
  thread: z.string().nullable(),
  title: z.string(),
  body: z.string(),
})
export type ReminderAlert = z.infer<typeof reminderAlertSchema>

/**
 * What a window says about a reminder.
 * - claim: it wants to show the alert. It shows none until the runner answers
 *   that the alert is its own.
 * - shown: the system showed the alert. `front`: the owner had the window in
 *   front and was at the computer, so a phone needs no push. With `quiet` they
 *   made no input since the reminder came: they can read it, or they left a
 *   moment ago. After `ms` with no input they count as away, so the push
 *   waits that long. With 0 they are away now.
 * - seen: an input came after a `quiet`, so no phone needs the push.
 * - away: the owner counts as away before an input came. The push goes now.
 * - failed: the system refused the alert.
 */
export const alertReportSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("claim"), machine: alertMachineSchema }),
  z.object({
    state: z.literal("shown"),
    machine: alertMachineSchema,
    front: z.boolean(),
    quiet: z
      .object({ ms: z.number().int().nonnegative().max(QUIET_MAX_MS) })
      .optional(),
  }),
  z.object({ state: z.literal("seen"), machine: alertMachineSchema }),
  z.object({ state: z.literal("away"), machine: alertMachineSchema }),
  z.object({ state: z.literal("failed"), machine: alertMachineSchema }),
])
export type AlertReport = z.infer<typeof alertReportSchema>

/** The answer to a report. `show`: the window that claimed it shows it. */
export const alertAnswerSchema = z.object({ show: z.boolean() })
export type AlertAnswer = z.infer<typeof alertAnswerSchema>
