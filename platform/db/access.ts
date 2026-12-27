// The queries of the access list: the credentials of the paired devices and
// runners, the pairings that make them, and the id of the hub (sign-in spec
// 5.10). Each row holds a digest, never a secret. platform/access/ makes the
// secrets and their digests.

import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm"

import { removeRunnerIn } from "./copy"
import { listenChannel, type ChannelListener } from "./listen"
import { run, type Db } from "./pool"
import {
  accessCredentials,
  accessPairings,
  hubIdentity,
  pushSubscriptions,
} from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type { PoolClient } from "pg"

export type AccessKind = "device" | "runner"
export type AccessClient = "browser" | "mac-app" | "phone-app" | "runner"

export type StoredCredential = {
  id: string
  kind: AccessKind
  runnerId: string | null
  createdAt: Date
  lastUsedAt: Date | null
}

/** Reads one credential by its digest, through the unique index. */
export async function findCredentialByDigest(
  db: Db,
  digest: string,
): Promise<StoredCredential | undefined> {
  const [row] = await run(
    db.orm
      .select({
        id: accessCredentials.id,
        kind: accessCredentials.kind,
        runnerId: accessCredentials.runnerId,
        createdAt: accessCredentials.createdAt,
        lastUsedAt: accessCredentials.lastUsedAt,
      })
      .from(accessCredentials)
      .where(eq(accessCredentials.digest, digest)),
  )
  return row
}

/**
 * The name and the client of a device credential, or null when no device
 * credential has this id. The hub writes them on each command of the device
 * (hub copy spec 6.1.4).
 */
export async function readDevice(
  db: Db,
  id: string,
): Promise<{ name: string; client: AccessClient } | null> {
  const [row] = await run(
    db.orm
      .select({
        name: accessCredentials.name,
        client: accessCredentials.client,
      })
      .from(accessCredentials)
      .where(
        and(eq(accessCredentials.id, id), eq(accessCredentials.kind, "device")),
      ),
  )
  return row ?? null
}

/**
 * Writes the last use of a credential, unless another request wrote one at
 * `notAfter` or later. So two services or two requests at one time write it
 * once. A use with no `address` (an open line) keeps the last address.
 */
export async function recordCredentialUse(
  db: Db,
  id: string,
  use: { at: Date; address?: string | null; notAfter: Date },
): Promise<void> {
  await run(
    db.orm
      .update(accessCredentials)
      .set({
        lastUsedAt: use.at,
        ...(use.address === undefined ? {} : { lastAddress: use.address }),
      })
      .where(
        and(
          eq(accessCredentials.id, id),
          or(
            isNull(accessCredentials.lastUsedAt),
            lte(accessCredentials.lastUsedAt, use.notAfter),
          ),
        ),
      ),
  )
}

/** Stores a new pairing. */
export async function insertPairing(
  db: Db,
  pairing: {
    kind: AccessKind
    digest: string
    createdBy: string | null
    createdAt: Date
    expiresAt: Date
  },
): Promise<{ id: string }> {
  const [row] = await run(
    db.orm
      .insert(accessPairings)
      .values(pairing)
      .returning({ id: accessPairings.id }),
  )
  if (!row) throw new Error("The pairing insert returned no row.")
  return row
}

export type NewCredential = {
  digest: string
  name: string
  client: AccessClient
  runnerId: string | null
}

/**
 * Uses an open pairing and makes its credential, in one transaction. The
 * pairing must have this digest and kind, no use yet, and an end after `at`.
 * A credential with a runner id replaces the credential of that runner.
 * Returns null, and changes nothing, when no open pairing matches.
 */
export async function redeemPairingRow(
  db: Db,
  redeem: {
    digest: string
    kind: AccessKind
    at: Date
    credential: NewCredential
  },
): Promise<{ id: string } | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // One update marks the pairing used, so two redeems of one code at one
    // time make one credential.
    const [pairing] = await run(
      tx
        .update(accessPairings)
        .set({ usedAt: redeem.at })
        .where(
          and(
            eq(accessPairings.digest, redeem.digest),
            eq(accessPairings.kind, redeem.kind),
            isNull(accessPairings.usedAt),
            gt(accessPairings.expiresAt, redeem.at),
          ),
        )
        .returning({
          id: accessPairings.id,
          createdBy: accessPairings.createdBy,
        }),
    )
    if (!pairing) return null
    const { runnerId } = redeem.credential
    if (runnerId !== null) {
      // Two redeems for one runner at one time take turns here, so the second
      // deletes the credential of the first and makes one row, not a
      // duplicate key. The lock ends with the transaction.
      await run(
        tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${"access_runner:" + runnerId}, 0))`,
        ),
      )
      const replaced = await run(
        tx
          .delete(accessCredentials)
          .where(eq(accessCredentials.runnerId, runnerId))
          .returning({ id: accessCredentials.id }),
      )
      // The line of the old credential closes, as on a removal.
      for (const { id } of replaced) await notifyRemovalIn(client, id)
    }
    const [credential] = await run(
      tx
        .insert(accessCredentials)
        .values({
          kind: redeem.kind,
          ...redeem.credential,
          createdAt: redeem.at,
          createdBy: pairing.createdBy,
        })
        .returning({ id: accessCredentials.id }),
    )
    if (!credential) throw new Error("The credential insert returned no row.")
    await run(
      tx
        .update(accessPairings)
        .set({ usedBy: credential.id })
        .where(eq(accessPairings.id, pairing.id)),
    )
    return credential
  })
}

/**
 * The id of this hub. The first call makes it, and each later call reads the
 * same id, across restarts of the service.
 */
export async function ensureHubId(db: Db): Promise<string> {
  const read = async () =>
    (await run(db.orm.select({ id: hubIdentity.id }).from(hubIdentity)))[0]
  const existing = await read()
  if (existing) return existing.id
  // Two services that start at one time: the unique index keeps one row.
  await run(db.orm.insert(hubIdentity).values({}).onConflictDoNothing())
  const made = await read()
  if (!made) throw new Error("The hub identity insert left no row.")
  return made.id
}

/**
 * A reader of the id of this hub for one service. The id never changes while
 * the service runs, so it is read once. A read that fails is read again by
 * the next call.
 */
export function hubIdReader(db: Db): () => Promise<string> {
  let hubId: Promise<string> | undefined
  return () => {
    hubId ??= ensureHubId(db).catch((error: unknown) => {
      hubId = undefined
      throw error
    })
    return hubId
  }
}

export type AccessListRow = {
  id: string
  kind: AccessKind
  name: string
  client: AccessClient
  runnerId: string | null
  createdAt: Date
  lastUsedAt: Date | null
  lastAddress: string | null
}

// The columns of a row of the access list. No digest.
const listColumns = {
  id: accessCredentials.id,
  kind: accessCredentials.kind,
  name: accessCredentials.name,
  client: accessCredentials.client,
  runnerId: accessCredentials.runnerId,
  createdAt: accessCredentials.createdAt,
  lastUsedAt: accessCredentials.lastUsedAt,
  lastAddress: accessCredentials.lastAddress,
}

/** The access list: each credential, newest first. No digest. */
export async function listCredentials(db: Db): Promise<AccessListRow[]> {
  return run(
    db.orm
      .select(listColumns)
      .from(accessCredentials)
      .orderBy(desc(accessCredentials.createdAt)),
  )
}

// The removals of credentials across processes (sign-in spec 5.10). A
// removal sends one NOTIFY with the credential id in its transaction. The
// command line removes in its own process, so the service hears it here and
// closes the open streams of that credential.
const REMOVAL_CHANNEL = "tiller_access_removals"

async function notifyRemovalIn(client: PoolClient, id: string): Promise<void> {
  await run(
    ormOf(client).execute(sql`SELECT pg_notify(${REMOVAL_CHANNEL}, ${id})`),
  )
}

/**
 * Listens to the removals of every process. Each connect calls `onConnect`:
 * the removals before the first one and in a gap reach no note.
 */
export function listenCredentialRemovals(
  databaseUrl: string,
  options: {
    onRemove: (id: string) => void
    onConnect: () => void
    retryMs?: number
    log?: (message: string) => void
  },
): ChannelListener {
  return listenChannel(databaseUrl, {
    channel: REMOVAL_CHANNEL,
    applicationName: "tiller-access-removals",
    label: "credential removal",
    onNote: options.onRemove,
    onConnect: () => options.onConnect(),
    ...(options.retryMs === undefined ? {} : { retryMs: options.retryMs }),
    ...(options.log === undefined ? {} : { log: options.log }),
  })
}

/**
 * A removed credential. `threads` holds each thread whose copy or mailbox
 * the removal of a runner changed (hub copy spec 5.9), for the wake of the
 * copy streams, and `refused` each command that it refused, for the receipt
 * waits. A device has none.
 */
export type RemovedCredential = {
  id: string
  name: string
  kind: AccessKind
  threads: string[]
  refused: string[]
}

/** What a removal does inside its transaction. */
export type RemoveOptions = {
  /** Closes the open connections of the removed credential. */
  close?: (credentialId: string) => void
}

// Removes the one credential that `where` names, the push subscriptions of
// its device and sends the note, in one transaction. The removal of a runner
// marks it removed on the hub in the same transaction: its waiting commands
// are refused and its copy stays readable (hub copy spec 5.9).
//
// `options.close` closes the open connections of the credential before the
// refusals commit. The line of the runner then reads no more frames, so no
// `accepted` receipt lands on a command that the removal refused.
async function removeWhere(
  db: Db,
  where: SQL | undefined,
  options: RemoveOptions = {},
): Promise<RemovedCredential | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [removed] = await run(
      tx.delete(accessCredentials).where(where).returning({
        id: accessCredentials.id,
        name: accessCredentials.name,
        kind: accessCredentials.kind,
        runnerId: accessCredentials.runnerId,
      }),
    )
    if (!removed) return null
    await run(
      tx
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.deviceId, removed.id)),
    )
    const removal =
      removed.kind === "runner" && removed.runnerId !== null
        ? await removeRunnerIn(tx, removed.runnerId, new Date())
        : { threads: [], refused: [] }
    await notifyRemovalIn(client, removed.id)
    // Last, so a statement that fails above leaves the line open.
    options.close?.(removed.id)
    return {
      id: removed.id,
      name: removed.name,
      kind: removed.kind,
      threads: removal.threads,
      refused: removal.refused,
    }
  })
}

/**
 * Removes a credential and the push subscriptions of its device, in one
 * transaction. With `kind`, only a credential of that kind goes. Returns the
 * removed credential, or null when no credential matches.
 */
export async function removeCredential(
  db: Db,
  id: string,
  kind?: AccessKind,
  options: RemoveOptions = {},
): Promise<RemovedCredential | null> {
  return removeWhere(
    db,
    and(
      eq(accessCredentials.id, id),
      kind === undefined ? undefined : eq(accessCredentials.kind, kind),
    ),
    options,
  )
}

/** Removes the credential of a runner by the runner id. */
export async function removeRunnerCredential(
  db: Db,
  runnerId: string,
  options: RemoveOptions = {},
): Promise<RemovedCredential | null> {
  return removeWhere(
    db,
    and(
      eq(accessCredentials.runnerId, runnerId),
      eq(accessCredentials.kind, "runner"),
    ),
    options,
  )
}

/** The ids of `ids` that still name a credential. */
export async function existingCredentialIds(
  db: Db,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await run(
    db.orm
      .select({ id: accessCredentials.id })
      .from(accessCredentials)
      .where(inArray(accessCredentials.id, [...ids])),
  )
  return new Set(rows.map((row) => row.id))
}

/** Renames a device. Returns its row, or null when no device has the id. */
export async function renameDevice(
  db: Db,
  id: string,
  name: string,
): Promise<AccessListRow | null> {
  const [row] = await run(
    db.orm
      .update(accessCredentials)
      .set({ name })
      .where(
        and(eq(accessCredentials.id, id), eq(accessCredentials.kind, "device")),
      )
      .returning(listColumns),
  )
  return row ?? null
}

export type PairingRow = {
  id: string
  kind: AccessKind
  expiresAt: Date
  usedAt: Date | null
  /** The credential that the redeem made, while it exists. */
  usedBy: { id: string; kind: AccessKind; name: string; client: string } | null
}

/** Reads one pairing, with the credential that its redeem made. */
export async function readPairing(
  db: Db,
  id: string,
): Promise<PairingRow | null> {
  const [row] = await run(
    db.orm
      .select({
        id: accessPairings.id,
        kind: accessPairings.kind,
        expiresAt: accessPairings.expiresAt,
        usedAt: accessPairings.usedAt,
        usedById: accessCredentials.id,
        usedByKind: accessCredentials.kind,
        usedByName: accessCredentials.name,
        usedByClient: accessCredentials.client,
      })
      .from(accessPairings)
      .leftJoin(
        accessCredentials,
        eq(accessCredentials.id, accessPairings.usedBy),
      )
      .where(eq(accessPairings.id, id)),
  )
  if (!row) return null
  return {
    id: row.id,
    kind: row.kind,
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
    usedBy:
      row.usedById === null ||
      row.usedByKind === null ||
      row.usedByName === null ||
      row.usedByClient === null
        ? null
        : {
            id: row.usedById,
            kind: row.usedByKind,
            name: row.usedByName,
            client: row.usedByClient,
          },
  }
}

/**
 * Ends a pairing that is still open: its end moves to `at`. Returns false
 * when no pairing has the id. A used or ended pairing stays as it is.
 */
export async function endPairing(
  db: Db,
  id: string,
  at: Date,
): Promise<boolean> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    await run(
      tx
        .update(accessPairings)
        .set({ expiresAt: at })
        .where(
          and(
            eq(accessPairings.id, id),
            isNull(accessPairings.usedAt),
            gt(accessPairings.expiresAt, at),
          ),
        ),
    )
    const [found] = await run(
      tx
        .select({ id: accessPairings.id })
        .from(accessPairings)
        .where(eq(accessPairings.id, id)),
    )
    return found !== undefined
  })
}
