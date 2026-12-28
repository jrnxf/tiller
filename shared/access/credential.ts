// The credential of a paired device or runner (sign-in spec 5.2): an opaque
// random secret, stored as its SHA-256 digest. Pure code: the module that
// keeps the rows is with the store. Nothing here logs or stores a secret.
import { createHash, randomBytes } from "node:crypto"

import type { AccessKind } from "@jrnxf/tiller/chat/protocol"

/** A credential with no use for this long stops working. */
export const CREDENTIAL_IDLE_LIMIT_MS = 30 * 24 * 60 * 60 * 1000

/** The last use of one credential is written at most this often. */
export const LAST_USE_WRITE_INTERVAL_MS = 60 * 1000

const prefixes = { device: "agd_", runner: "agr_" } as const satisfies Record<
  AccessKind,
  string
>

// 32 bytes are 43 characters of base64url with no padding.
const credentialPattern = /^ag[dr]_[A-Za-z0-9_-]{43}$/

/** Makes a credential: the prefix of its kind, then 32 random bytes. */
export function makeCredential(kind: AccessKind): string {
  return prefixes[kind] + randomBytes(32).toString("base64url")
}

/** True for text in the form of a credential. Another text costs no read. */
export function isCredential(text: string): boolean {
  return credentialPattern.test(text)
}

/** The SHA-256 digest of a secret, in lowercase hex. The store keeps this. */
export function secretDigest(secret: string): string {
  return createHash("sha256").update(secret).digest("hex")
}

/**
 * True when a credential had no use for the idle limit. `lastUse` is the time
 * of its last use, or the time that it was made when it was never used.
 */
export function idleSince(lastUse: number, now: number): boolean {
  return now - lastUse >= CREDENTIAL_IDLE_LIMIT_MS
}
