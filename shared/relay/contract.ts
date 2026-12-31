// What a runner and the tiller relay (`relay/`, docs/relay.md) say to each
// other. The app from the App Store takes a push only from the key of its
// publisher. The relay holds that key and sends the alerts of a runner.
//
// A runner makes three requests, each one signed (./signed-request.ts):
//   PUT    /m/<machine>       the whole list of its push tokens. The first one
//                             makes the machine at the relay.
//   POST   /m/<machine>/push  one push to one of these tokens.
//   DELETE /m/<machine>       removes the machine and its tokens.
import { z } from "zod"

/** The app from the App Store. The relay can send to this one only. */
export const RELAY_APP = "co.jrnxf.tiller.phone"

/** The most push tokens of a machine. */
export const RELAY_TOKENS = 16

/** The most bytes of a request, above the largest push that Apple takes. */
export const RELAY_BODY_BYTES = 16 * 1024

const tokenSchema = z.strictObject({
  /**
   * Hex. It goes into the path of the request to Apple. A runner takes these
   * lengths from a phone, and one that is not good refuses the whole list.
   */
  token: z.string().regex(/^(?:[0-9a-f]{2}){32,256}$/),
  environment: z.enum(["sandbox", "production"]),
})
export type RelayToken = z.infer<typeof tokenSchema>

export const relayTokensSchema = z.strictObject({
  tokens: z.array(tokenSchema).max(RELAY_TOKENS),
})
export type RelayTokens = z.infer<typeof relayTokensSchema>

export const relayPushSchema = z.strictObject({
  /** The slot of the token (`slotOf`). */
  slot: z.string().regex(/^[\w-]{11}$/),
  type: z.enum(["alert", "liveactivity"]),
  priority: z.union([z.literal(5), z.literal(10)]),
  /** When Apple stops to try, in ms. */
  expiresAt: z.int().positive(),
  /** The id of the send, for Apple. */
  id: z.uuid(),
  /** The body for Apple. The relay does not read it. */
  payload: z.string().max(4096),
})
export type RelayPush = z.infer<typeof relayPushSchema>

/** Why the relay did not do what a request asks. */
export const relayRefusalSchema = z.object({
  code: z.enum([
    /** The request is not one that the relay knows. */
    "request",
    /** The clock of the runner is wrong. */
    "clock",
    "signature",
    /** The relay did this request before. */
    "copy",
    "blocked",
    /** The relay takes no new machine now. */
    "closed",
    /** Too many requests from this address. */
    "busy",
    /** The relay does not know the machine, or not the token. */
    "machine",
    "token",
    /** The limits of a machine. */
    "minute",
    "day",
    "changes",
    /** Apple said that too many tokens were never good. */
    "bad-tokens",
    /** Apple does not take the key of the relay. */
    "apple",
  ]),
  message: z.string(),
  /** When a limit ends, in ms. */
  until: z.number().optional(),
})
export type RelayRefusal = z.infer<typeof relayRefusalSchema>
export type RelayRefusalCode = RelayRefusal["code"]

/** What Apple said to a push of the relay (`AppleOutcome`). */
export const relayOutcomeSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("sent") }),
  z.object({
    state: z.literal("gone"),
    reason: z.string(),
    since: z.number().nullable(),
  }),
  z.object({
    state: z.literal("failed"),
    message: z.string(),
    again: z.boolean(),
  }),
])
