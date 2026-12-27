// The check of a credential on the hub (sign-in spec 5.2). The pure code is
// in shared/access/credential.ts. This module never logs or stores the secret.

import {
  idleSince,
  isCredential,
  LAST_USE_WRITE_INTERVAL_MS,
  secretDigest,
} from "../../shared/access/credential"
import {
  findCredentialByDigest,
  recordCredentialUse,
  type AccessKind,
} from "../db/access"

import type { Db } from "../db/pool"

export type CheckedCredential = {
  id: string
  kind: AccessKind
  runnerId: string | null
}

/**
 * True when a credential had no use for the idle limit, counted from its
 * last use, or from its creation when it was never used. Such a credential
 * no longer works.
 */
export function isIdle(
  row: { lastUsedAt: Date | null; createdAt: Date },
  now: Date,
): boolean {
  return idleSince((row.lastUsedAt ?? row.createdAt).getTime(), now.getTime())
}

/**
 * Checks a credential with one read by its digest. Returns its id, kind and
 * runner id, or null for an unknown, malformed or expired one. Writes the
 * last use when the stored one is older than a minute.
 */
export async function checkCredential(
  db: Db,
  secret: string,
  options: { address?: string | null; now?: Date } = {},
): Promise<CheckedCredential | null> {
  // A value of the wrong form costs no read.
  if (!isCredential(secret)) return null
  const now = options.now ?? new Date()
  const row = await findCredentialByDigest(db, secretDigest(secret))
  if (!row) return null
  if (isIdle(row, now)) return null
  const notAfter = new Date(now.getTime() - LAST_USE_WRITE_INTERVAL_MS)
  if (row.lastUsedAt === null || row.lastUsedAt <= notAfter) {
    await recordCredentialUse(db, row.id, {
      at: now,
      address: options.address ?? null,
      notAfter,
    })
  }
  return { id: row.id, kind: row.kind, runnerId: row.runnerId }
}

/**
 * Writes the last use of a credential that stays in use with no new check:
 * the line of a runner, open for days. Without it, a line that stays up for
 * the idle limit leaves a credential that the next connect refuses. Writes
 * at most once a minute, as `checkCredential` does, and keeps the address.
 */
export async function refreshCredentialUse(
  db: Db,
  id: string,
  now: Date,
): Promise<void> {
  await recordCredentialUse(db, id, {
    at: now,
    notAfter: new Date(now.getTime() - LAST_USE_WRITE_INTERVAL_MS),
  })
}
