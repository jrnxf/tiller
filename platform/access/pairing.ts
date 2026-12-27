// The pairings of the hub (sign-in spec 5.3). The code, its text form and the
// failure limit are in shared/access/pairing.ts. The hub stores the SHA-256
// digest of a code, never the code.

import { makeCredential, secretDigest } from "../../shared/access/credential"
import {
  makePairingCode,
  PAIRING_LIFETIME_MS,
  readPairingCode,
  type RedeemLimiter,
} from "../../shared/access/pairing"
import {
  insertPairing,
  redeemPairingRow,
  type AccessClient,
  type AccessKind,
} from "../db/access"

import type { Db } from "../db/pool"

/** Makes a pairing and returns its code. The code is not stored. */
export async function createPairing(
  db: Db,
  options: { kind: AccessKind; createdBy: string | null; now?: Date },
): Promise<{ id: string; code: string; expiresAt: Date }> {
  const now = options.now ?? new Date()
  const code = makePairingCode()
  const expiresAt = new Date(now.getTime() + PAIRING_LIFETIME_MS)
  const { id } = await insertPairing(db, {
    kind: options.kind,
    digest: secretDigest(code),
    createdBy: options.createdBy,
    createdAt: now,
    expiresAt,
  })
  return { id, code, expiresAt }
}

export type RedeemInput = { code: string; now?: Date } & (
  | {
      kind: "device"
      client: Exclude<AccessClient, "runner">
      name: string
    }
  | { kind: "runner"; runner: { id: string; name: string } }
)

export type RedeemResult =
  | { ok: true; credential: { id: string; kind: AccessKind; secret: string } }
  | { ok: false; error: "pairing_invalid" | "pairing_limit" }

/**
 * Redeems a pairing code for a credential. A wrong, used and ended code, and
 * a code of the other kind, all fail with the same `pairing_invalid`. After
 * the limit of failed redeems in the last minute, each redeem fails with
 * `pairing_limit`. A redeem that throws keeps its slot, so it counts as a
 * failure. The secret of the credential is in the answer and nowhere else.
 */
export async function redeemPairing(
  db: Db,
  limiter: RedeemLimiter,
  input: RedeemInput,
): Promise<RedeemResult> {
  const now = input.now ?? new Date()
  const release = limiter.take(now.getTime())
  if (!release) return { ok: false, error: "pairing_limit" }
  const code = readPairingCode(input.code)
  if (code === null) return { ok: false, error: "pairing_invalid" }
  const secret = makeCredential(input.kind)
  const made = await redeemPairingRow(db, {
    digest: secretDigest(code),
    kind: input.kind,
    at: now,
    credential: {
      digest: secretDigest(secret),
      ...(input.kind === "device"
        ? { name: input.name, client: input.client, runnerId: null }
        : {
            name: input.runner.name,
            client: "runner",
            runnerId: input.runner.id,
          }),
    },
  })
  if (!made) return { ok: false, error: "pairing_invalid" }
  release()
  return { ok: true, credential: { id: made.id, kind: input.kind, secret } }
}
