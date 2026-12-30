// The push of a runner to its paired devices (no server spec 5.6): the bodies
// and answers of `/v1/push` at its door. Each path is about the device that
// asks, by its credential, so no body and no answer names a device.
import { z } from "zod"

/** Bytes in base64url with no padding, as a browser writes a key. */
const bytes = (length: number) =>
  z
    .string()
    .length(Math.ceil((length * 4) / 3))
    .regex(/^[\w-]+$/)

/**
 * The body of `PUT /v1/push`: what `PushSubscription.toJSON()` gives, and the
 * key that made it. The runner sends to `endpoint`, so it takes only a public
 * https host.
 */
export const pushSubscribeSchema = z.looseObject({
  /**
   * The key of `subscribe()`. The runner can take the key of its home between
   * the read of the page and this write, and a push service then refuses each
   * push for the subscription.
   */
  publicKey: z.string().min(1).max(200),
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.looseObject({
    /** A point of the P-256 curve. */
    p256dh: bytes(65),
    auth: bytes(16),
  }),
})
export type PushSubscribe = z.infer<typeof pushSubscribeSchema>

/** The answer of each `/v1/push` path but the report. */
export const pushStateSchema = z.object({
  /** The VAPID public key of the runner, which `subscribe()` needs. */
  publicKey: z.string().min(1),
  /** The subscription of the device that asks, or null. */
  subscription: z
    .object({
      endpoint: z.string(),
      /** A thread that ends sends a push too. */
      threadEnds: z.boolean(),
    })
    .nullable(),
  /** When the device last said that a push came, in ms, or null. */
  lastPushAt: z.number().nullable(),
})
export type PushState = z.infer<typeof pushStateSchema>

/** The body of `PATCH /v1/push`. */
export const pushPatchSchema = z.looseObject({ threadEnds: z.boolean() })
export type PushPatch = z.infer<typeof pushPatchSchema>

/**
 * The body of `POST /v1/push/report`: the `data` of the notification. The
 * service worker sends it when a push came. It knows only the runner that
 * serves the page, so `runner` says which one sent the push.
 */
export const pushReportSchema = z.looseObject({
  id: z.uuid(),
  runner: z.string().min(1).max(200),
})
export type PushReport = z.infer<typeof pushReportSchema>
