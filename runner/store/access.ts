// The rows of the pairings and the paired devices (no server spec 5.2).
// runner/access makes the secrets and their digests, and owns the rules. This
// file never gets a secret.
import { and, desc, eq, gt, isNull, lte, sql } from "drizzle-orm"

import { run } from "./run"
import {
  applePushSubscriptions,
  devices,
  liveActivities,
  pairings,
  pushSubscriptions,
} from "./schema"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** A paired device, with no digest. */
export type DeviceRow = Omit<typeof devices.$inferSelect, "digest">

/** The fields of a new device. */
export type NewDeviceRow = Omit<typeof devices.$inferInsert, "lastUsedAt">

export type AccessRows = {
  /** Writes a new pairing, and deletes each one that ended by `at`. */
  addPairing(pairing: { digest: string; expiresAt: number }, at: number): void
  /**
   * Uses the open pairing of this digest and writes its device, in one
   * transaction. False, with nothing written, when no open pairing has the
   * digest: it is unknown, used or ended.
   */
  usePairing(digest: string, device: NewDeviceRow): boolean
  /** The device of a credential digest, through the unique index. */
  deviceOf(digest: string): DeviceRow | null
  /** True while a device has this id. */
  hasDevice(id: string): boolean
  /** Writes the last use of a device. */
  setLastUse(id: string, at: number): void
  /** Each device, the newest first. */
  listDevices(): DeviceRow[]
  /**
   * Deletes a device with its digest, its push subscription and the tokens of
   * its Live Activity. False when no device has the id.
   */
  deleteDevice(id: string): boolean
}

const deviceColumns = {
  id: devices.id,
  name: devices.name,
  client: devices.client,
  madeAt: devices.madeAt,
  lastUsedAt: devices.lastUsedAt,
}

export function accessRows(orm: BunSQLiteDatabase): AccessRows {
  // Each request at the door runs it.
  const byDigest = orm
    .select(deviceColumns)
    .from(devices)
    .where(eq(devices.digest, sql.placeholder("digest")))
    .prepare()

  return {
    addPairing(pairing, at) {
      orm.transaction(
        (tx) => {
          run(() =>
            tx.delete(pairings).where(lte(pairings.expiresAt, at)).run(),
          )
          run(() => tx.insert(pairings).values(pairing).run())
        },
        { behavior: "immediate" },
      )
    },

    usePairing(digest, device) {
      return orm.transaction(
        (tx) => {
          const used = run(() =>
            tx
              .update(pairings)
              .set({ usedAt: device.madeAt })
              .where(
                and(
                  eq(pairings.digest, digest),
                  isNull(pairings.usedAt),
                  gt(pairings.expiresAt, device.madeAt),
                ),
              )
              .returning({ digest: pairings.digest })
              .all(),
          )
          if (used.length === 0) return false
          run(() => tx.insert(devices).values(device).run())
          return true
        },
        { behavior: "immediate" },
      )
    },

    deviceOf(digest) {
      return run(() => byDigest.get({ digest })) ?? null
    },

    hasDevice(id) {
      const row = run(() =>
        orm
          .select({ id: devices.id })
          .from(devices)
          .where(eq(devices.id, id))
          .get(),
      )
      return row !== undefined
    },

    setLastUse(id, at) {
      run(() =>
        orm
          .update(devices)
          .set({ lastUsedAt: at })
          .where(eq(devices.id, id))
          .run(),
      )
    },

    listDevices() {
      return run(() =>
        orm
          .select(deviceColumns)
          .from(devices)
          .orderBy(desc(devices.madeAt), desc(devices.id))
          .all(),
      )
    },

    deleteDevice(id) {
      return orm.transaction(
        (tx) => {
          run(() =>
            tx
              .delete(pushSubscriptions)
              .where(eq(pushSubscriptions.device, id))
              .run(),
          )
          run(() =>
            tx
              .delete(applePushSubscriptions)
              .where(eq(applePushSubscriptions.device, id))
              .run(),
          )
          run(() =>
            tx
              .delete(liveActivities)
              .where(eq(liveActivities.device, id))
              .run(),
          )
          const gone = run(() =>
            tx
              .delete(devices)
              .where(eq(devices.id, id))
              .returning({ id: devices.id })
              .all(),
          )
          return gone.length === 1
        },
        { behavior: "immediate" },
      )
    },
  }
}
