// The code of a pairing (sign-in spec 5.3): a one-time grant that the owner
// makes, and that a new device redeems for its credential. The code is 12
// characters of Crockford base32 (60 bits). The store keeps its SHA-256
// digest, never the code.
import { randomBytes } from "node:crypto"

/** A pairing ends this long after it is made. */
export const PAIRING_LIFETIME_MS = 10 * 60 * 1000

/** The failed redeems that one server takes in one window, for all callers. */
export const REDEEM_FAILURE_LIMIT = 10
export const REDEEM_FAILURE_WINDOW_MS = 60 * 1000

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const codeLength = 12

/** Makes a pairing code: 12 random characters of Crockford base32. */
export function makePairingCode(): string {
  // 32 divides 256, so each byte masked to 5 bits picks a character with
  // the same chance.
  return Array.from(
    randomBytes(codeLength),
    (byte) => alphabet[byte & 31],
  ).join("")
}

/** The code in groups of four, as a screen shows it: `K7M2-9QXA-P4TB`. */
export function formatPairingCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code
}

/**
 * Reads a typed code. Ignores case, dashes and spaces, and reads `O` as `0`
 * and `I` and `L` as `1`. Returns the code in the form that `makePairingCode`
 * gives, or null when it is not one.
 */
export function readPairingCode(typed: string): string | null {
  const code = typed
    .toUpperCase()
    .replaceAll(/[\s-]/g, "")
    .replaceAll("O", "0")
    .replaceAll(/[IL]/g, "1")
  if (code.length !== codeLength) return null
  for (const character of code) {
    if (!alphabet.includes(character)) return null
  }
  return code
}

/**
 * The link of a pairing: `https://<origin>/pair#<code>`. The code sits in
 * the fragment, which a browser does not send to the server.
 */
export function pairingLink(origin: string, code: string): string {
  const link = new URL("/pair", origin)
  link.hash = code
  return link.href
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
