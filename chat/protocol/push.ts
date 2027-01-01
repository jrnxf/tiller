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

/** A token of Apple, in hex. Its length is not a contract of Apple. */
const appleToken = z
  .string()
  .regex(/^(?:[0-9a-f]{2}){32,256}$/i)
  .toLowerCase()

/** The app at Apple: the server that made its tokens, and its bundle id. */
const appleApp = {
  environment: z.enum(["sandbox", "production"]),
  topic: z
    .string()
    .max(155)
    .regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/),
}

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

/**
 * The body of `PUT /v1/push` of the phone app. The runner sends to Apple, and
 * Apple hands the alert to the app. `key` never goes to Apple: the text of an
 * alert is in a box that only this key opens.
 */
export const applePushSubscribeSchema = z.looseObject({
  kind: z.literal("apple"),
  /** The device token of the app. */
  token: appleToken,
  ...appleApp,
  /** 32 random bytes that the phone made, in base64url with no padding. */
  key: bytes(32),
})
export type ApplePushSubscribe = z.infer<typeof applePushSubscribeSchema>

/**
 * The body of `PUT /v1/push/live`: the token that starts a Live Activity on
 * this phone. The runner starts, updates and ends it (phone app spec 5.6).
 */
export const liveStartSchema = z.looseObject({
  token: appleToken,
  ...appleApp,
  /**
   * The open activity that vanished from this phone with no swipe: the owner
   * installed the app again, say. The runner forgets it, and starts another one
   * for the work that runs. An id that is not the open one changes nothing.
   */
  lost: z.string().min(1).max(100).optional(),
})
export type LiveStart = z.infer<typeof liveStartSchema>

/**
 * The body of `PUT /v1/push/live/:activity`: the token that updates one
 * activity. `:activity` is the id in its attributes.
 */
export const liveTokenSchema = z.looseObject({ token: appleToken })
export type LiveToken = z.infer<typeof liveTokenSchema>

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
  /** The same for the phone app. A device has one of the two subscriptions. */
  apple: z
    .object({
      /** False with no push key of Apple and no relay: no alert goes out. */
      ready: z.boolean(),
      subscription: z.object({ threadEnds: z.boolean() }).nullable(),
    })
    .optional(),
  /**
   * The Live Activity of the phone app, or null when the runner has no token
   * to start one. The app ends each activity of this runner that is not
   * `activity`: its end did not reach the phone.
   */
  live: z.object({ activity: z.string().nullable() }).nullable().optional(),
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

/**
 * The body of `PUT /v1/push/apple-key`, for the socket only: the push key that
 * the owner made at Apple. No answer gives `key` back.
 */
export const appleKeyPutSchema = z.strictObject({
  /** The text of the .p8 file. */
  key: z.string().min(1).max(4096),
  keyId: z.string().regex(/^[A-Z0-9]{10}$/),
  teamId: z.string().regex(/^[A-Z0-9]{10}$/),
})
export type AppleKeyPut = z.infer<typeof appleKeyPutSchema>

/**
 * The relay of the publisher, for an owner with no push key of Apple
 * (docs/relay.md).
 */
export const appleRelayStateSchema = z.object({
  on: z.boolean(),
  /** It is off, and the relay did not remove this machine yet. */
  leaving: z.boolean(),
  /** Why the last request to the relay did not work, or null. */
  fault: z
    .object({
      message: z.string(),
      /** When a limit ends, in ms, or null. */
      until: z.number().nullable(),
      /** True when only the updates of the Lock Screen stopped. */
      alertsGoOut: z.boolean(),
    })
    .nullable(),
})
export type AppleRelayState = z.infer<typeof appleRelayStateSchema>

/** The body of `PUT /v1/push/relay`, for the socket only. */
export const appleRelayPutSchema = z.strictObject({ on: z.boolean() })

/** The answer of each `/v1/push/apple-key` path, and of `/v1/push/relay`. */
export const appleKeyStateSchema = z.object({
  /** The id of the key, or null with no key. */
  keyId: z.string().nullable(),
  /** The word of Apple when it refused the key at the last alert, or null. */
  fault: z.string().nullable(),
  /** The phones that get an alert now. */
  phones: z.number(),
  /** Null in a build with no relay. The key goes before the relay. */
  relay: appleRelayStateSchema.nullable(),
})
export type AppleKeyState = z.infer<typeof appleKeyStateSchema>

/** The answer of `POST /v1/push/apple-key/test`. */
export const appleKeyTestSchema = z.object({
  /** The phones whose alert Apple took. */
  sent: z.number(),
  /** Why an alert did not go out, or null. */
  problem: z.string().nullable(),
  state: appleKeyStateSchema,
})
export type AppleKeyTest = z.infer<typeof appleKeyTestSchema>

/**
 * The answer of `GET /v1/counts`, and the content state of a Live Activity: the
 * counts of the phone home list for one runner (phone app spec 5.6).
 */
export const runnerCountsSchema = z.object({
  needsYou: z.number().int().nonnegative(),
  working: z.number().int().nonnegative(),
  /** The first thread that needs the owner. Absent with none. */
  thread: z.string().optional(),
  /** When the runner counted, in seconds since 1970. */
  at: z.number().int(),
})
export type RunnerCounts = z.infer<typeof runnerCountsSchema>
