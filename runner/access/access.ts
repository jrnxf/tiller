// The sign-in of the devices of the owner (no server spec 5.2): a one-time
// pairing gives a device its credential, and the credential proves each
// request that comes through the door. The rules are those of the sign-in
// spec, 5.2 and 5.3.
//
// The code and the credential leave this module one time each, in the answer
// of `makePairing` and of `redeem`. The store gets their digests only, and no
// line and no error here names one. A lookup by the digest of a secret needs
// no constant-time compare: its time tells nothing about the secret.
import {
  idleSince,
  isCredential,
  LAST_USE_WRITE_INTERVAL_MS,
  makeCredential,
  secretDigest,
} from "../../shared/access/credential"
import {
  createRedeemLimiter,
  makePairingCode,
  PAIRING_LIFETIME_MS,
  readPairingCode,
} from "../../shared/access/pairing"

import type { DeviceClient } from "@jrnxf/tiller/chat/protocol"

import type { AccessRows } from "../store/access"

/** A paired device, as a list shows it. It has no field for a secret. */
export type PairedDevice = {
  id: string
  name: string
  client: string
  madeAt: number
  lastUsedAt: number | null
  /** No use for 30 days: its credential no longer works. */
  expired: boolean
}

export type RedeemResult =
  | { ok: true; device: string; credential: string }
  | { ok: false; error: "pairing_invalid" | "pairing_limit" }

export type Access = {
  /**
   * Makes a pairing. Its code works one time, until `expiresAt` or the end
   * of this process.
   */
  makePairing(): { code: string; expiresAt: number }
  /**
   * Redeems a typed code for the credential of a new device. The caller
   * checks the name and the client with `deviceRedeemSchema`. A wrong, a used
   * and an ended code all give `pairing_invalid`. After 10 failures in a
   * minute, from all callers together, they give `pairing_limit`. An open
   * code always works.
   */
  redeem(input: {
    code: string
    name: string
    client: DeviceClient
  }): RedeemResult
  /**
   * The id of the device of a credential, or null when the credential is
   * unknown, removed or expired. Each request calls it: it costs one read,
   * and one write a minute for each device, for the last use.
   */
  check(credential: string): string | null
  /** Each device, the newest first. */
  devices(): PairedDevice[]
  /**
   * Removes a device. The next `check` refuses its credential, and each
   * `onRemoved` of it runs before this returns. False when no device has the
   * id.
   */
  remove(device: string): boolean
  /**
   * Runs `close` one time when the device is removed: an open stream joins
   * here with the id that `check` gave. A device that is gone already closes
   * at once. Gives the leave, which the stream calls at its own end.
   */
  onRemoved(device: string, close: () => void): () => void
}

export function openAccess(options: {
  rows: AccessRows
  now?: () => number
  /**
   * Ms on a clock that no person and no time server sets. It measures the
   * window of the failed redeems and the life of a code.
   */
  elapsed?: () => number
}): Access {
  const { rows } = options
  const now = options.now ?? Date.now
  const elapsed = options.elapsed ?? (() => performance.now())
  const limiter = createRedeemLimiter()
  // The end of each open code by its digest, on the clock of `elapsed`. The
  // store checks the end on the wall clock too, and a code works only while
  // both say so: a wall clock that steps back cannot give a code more time,
  // and the time that the machine sleeps, which `elapsed` can miss, counts.
  // A code of an earlier process has no end here, so a restart ends it.
  const ends = new Map<string, number>()
  const open = new Map<string, Set<() => void>>()

  return {
    makePairing() {
      const at = now()
      const code = makePairingCode()
      const expiresAt = at + PAIRING_LIFETIME_MS
      const digest = secretDigest(code)
      rows.addPairing({ digest, expiresAt }, at)
      const start = elapsed()
      for (const [old, end] of ends) if (end <= start) ends.delete(old)
      ends.set(digest, start + PAIRING_LIFETIME_MS)
      return { code, expiresAt }
    },

    redeem({ code: typed, name, client }) {
      const time = elapsed()
      const wrong = () =>
        ({
          ok: false,
          error:
            limiter.take(time) === null ? "pairing_limit" : "pairing_invalid",
        }) as const
      const code = readPairingCode(typed)
      if (code === null) return wrong()
      const digest = secretDigest(code)
      const end = ends.get(digest)
      // An open code passes at the limit too, or a stranger who sends wrong
      // codes would keep the owner's phone out. Its 60 bits, its 10 minutes
      // and its one use stop a guess, not the limit.
      if (end === undefined || end <= time) return wrong()
      const device = crypto.randomUUID()
      const credential = makeCredential("device")
      const made = rows.usePairing(digest, {
        id: device,
        name,
        client,
        digest: secretDigest(credential),
        madeAt: now(),
      })
      if (!made) return wrong()
      ends.delete(digest)
      return { ok: true, device, credential }
    },

    check(credential) {
      if (!isCredential(credential)) return null
      const row = rows.deviceOf(secretDigest(credential))
      if (row === null) return null
      const at = now()
      if (idleSince(row.lastUsedAt ?? row.madeAt, at)) return null
      if (
        row.lastUsedAt === null ||
        at - row.lastUsedAt >= LAST_USE_WRITE_INTERVAL_MS
      ) {
        try {
          rows.setLastUse(row.id, at)
        } catch (error) {
          // A full disk must not sign the device out.
          console.error(
            `The last use of a device could not be written: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      return row.id
    },

    devices() {
      const at = now()
      return rows.listDevices().map((row) => ({
        ...row,
        expired: idleSince(row.lastUsedAt ?? row.madeAt, at),
      }))
    },

    remove(device) {
      if (!rows.deleteDevice(device)) return false
      const closers = open.get(device)
      open.delete(device)
      for (const close of closers ?? []) {
        try {
          close()
        } catch (error) {
          // The other streams of the device must still close.
          console.error(
            `A stream of a removed device failed to close: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
      return true
    },

    onRemoved(device, close) {
      if (!rows.hasDevice(device)) {
        close()
        return () => {}
      }
      const closers = open.get(device) ?? new Set()
      open.set(device, closers)
      // A function of its own, so one `close` that joins twice leaves twice.
      const entry = () => close()
      closers.add(entry)
      return () => {
        closers.delete(entry)
        if (closers.size === 0 && open.get(device) === closers) {
          open.delete(device)
        }
      }
    },
  }
}
