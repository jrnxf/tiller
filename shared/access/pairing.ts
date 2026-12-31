// The code of a pairing (sign-in spec 5.3): a one-time grant that the owner
// makes, and that a new device redeems for its credential. The code is 12
// characters of Crockford base32 (60 bits). The store keeps its SHA-256
// digest, never the code.
import { randomBytes } from "node:crypto"

import { CODE_ALPHABET, CODE_LENGTH } from "./pairing-code"

export { formatPairingCode, pairingLink, readPairingCode } from "./pairing-code"

/** A pairing ends this long after it is made. */
export const PAIRING_LIFETIME_MS = 10 * 60 * 1000

/** The failed redeems that one server takes in one window, for all callers. */
export const REDEEM_FAILURE_LIMIT = 10
export const REDEEM_FAILURE_WINDOW_MS = 60 * 1000

/** Makes a pairing code: 12 random characters of Crockford base32. */
export function makePairingCode(): string {
  // 32 divides 256, so each byte masked to 5 bits picks a character with
  // the same chance.
  return Array.from(
    randomBytes(CODE_LENGTH),
    (byte) => CODE_ALPHABET[byte & 31],
  ).join("")
}

/**
 * Counts the failed redeems of one server in memory. A restart of the
 * process resets it.
 */
export type RedeemLimiter = {
  /**
   * Takes a slot for one redeem before its read, so redeems sent at one time
   * cannot pass the limit together. Returns null when the last window holds
   * the limit. Else returns the release of the slot, for a redeem that works:
   * a slot that is not released counts as a failure. `now` is in ms on one
   * clock for all calls. Give it `performance.now()`: a wall clock that steps
   * back keeps the old failures in the window, and locks each redeem out.
   */
  take: (now: number) => (() => void) | null
}

export function createRedeemLimiter(): RedeemLimiter {
  let slots: { at: number }[] = []
  return {
    take: (now) => {
      const start = now - REDEEM_FAILURE_WINDOW_MS
      slots = slots.filter((slot) => slot.at > start)
      if (slots.length >= REDEEM_FAILURE_LIMIT) return null
      const slot = { at: now }
      slots.push(slot)
      return () => {
        slots = slots.filter((other) => other !== slot)
      }
    },
  }
}
