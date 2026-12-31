// The machines of this phone: what the Keychain holds of each one, and the
// `fetch` of each one. No file outside `phone/src/machines` sees a credential
// or the key of the alerts.
//
// A 401 `signin_required` ends the requests of that machine at once, and its
// credential leaves the Keychain. The machine stays in the list, so that the
// owner sees why its threads are gone and can pair again. Another machine does
// not notice.
import { machineFetch } from "@shared/machine/machine-fetch"
import { z } from "zod"

import type { Fetch } from "@jrnxf/tiller/chat/client"

/** The Keychain (`modules/tiller-vault`). Each call throws when it is closed. */
export type Vault = {
  all(): string[]
  save(runner: string, value: string): void
  remove(runner: string): void
}

const recordSchema = z.object({
  /** The id of its runner. */
  runner: z.string(),
  /** Its origin, always https. */
  url: z.string(),
  name: z.string(),
  /** The id of this phone there. */
  device: z.string(),
  /** Null: that machine does not know this phone any more. */
  credential: z.string().nullable(),
  /** The owner wants its alerts on this phone. */
  alerts: z.boolean().default(true),
  /**
   * What opens the text of its alerts: 32 bytes in base64url. Each machine has
   * its own. Null: none was made since the pairing or the last switch off.
   */
  alertKey: z.string().nullable().default(null),
})
export type MachineRecord = z.infer<typeof recordSchema>

/** What a pairing gives. */
export type PairedMachine = Omit<MachineRecord, "alerts" | "alertKey">

/** A machine as a screen sees it. */
export type MachineFacts = Omit<MachineRecord, "credential" | "alertKey"> & {
  /** The key of its source in the thread list. */
  key: string
  /** That machine does not know this phone: the owner must pair again. */
  signedOut: boolean
  /** Another runner answers at its address. */
  replaced: boolean
}

/** A machine that takes requests. A new pairing makes a new object. */
export type OpenMachine = {
  key: string
  url: string
  runner: string
  fetch: Fetch
}

export type Machines = {
  /** Each machine, in the order of its name. The value is stable. */
  all(): readonly MachineFacts[]
  /** The machines that this phone can ask. The value is stable. */
  open(): readonly OpenMachine[]
  subscribe(listener: () => void): () => void
  /** Reads the Keychain again after a start on a locked phone. */
  wake(): void
  /** Keeps a pairing in place of an older one. It throws when it cannot. */
  keep(paired: PairedMachine): void
  /** The switch of its alerts. Off also drops the key that opens them. */
  setAlerts(runner: string, on: boolean): void
  /**
   * The key that opens the alerts of a machine. It makes one when there is
   * none. Null when the Keychain does not keep it: the extension reads the
   * key there, so an alert with another key would never open.
   */
  alertKey(runner: string): string | null
  /** Drops all that this phone has of a machine. */
  drop(runner: string): void
}

export const machineKey = (runner: string) => `runner:${runner}`

type Held = { machine: OpenMachine; credential: string; stop: AbortController }

function parse(value: string): MachineRecord | null {
  try {
    return recordSchema.parse(JSON.parse(value))
  } catch {
    // An item of another build. The owner pairs again.
    return null
  }
}

/** 32 random bytes in base64url with no padding. */
function newAlertKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
}

export function createMachines({
  vault,
  send,
  forget,
}: {
  vault: Vault
  send: Fetch
  /** Clears what the web pages of a machine kept, its credential too. */
  forget: (runner: string) => void
}): Machines {
  let records: readonly MachineRecord[] = []
  let read = false
  let facts: readonly MachineFacts[] = []
  let reachable: readonly OpenMachine[] = []
  const held = new Map<string, Held>()
  const replaced = new Set<string>()
  const listeners = new Set<() => void>()

  function open(record: MachineRecord, credential: string): Held {
    const { url, runner } = record
    const key = machineKey(runner)
    const stop = new AbortController()
    const fetch = machineFetch({
      send,
      origin: url,
      runner,
      credential,
      stop: stop.signal,
      onSignedOut: () => {
        // A new pairing can be newer than this answer.
        if (stop.signal.aborted) return
        change(runner, { credential: null })
      },
      onReplaced: () => {
        if (stop.signal.aborted || replaced.has(key)) return
        replaced.add(key)
        tell()
      },
      onName: (name) => {
        if (stop.signal.aborted) return
        if (records.some((one) => one.runner === runner && one.name !== name)) {
          change(runner, { name })
        }
      },
    })
    return { machine: { key, url, runner, fetch }, credential, stop }
  }

  /** Makes the open machines match the records. */
  function set(next: readonly MachineRecord[]) {
    records = next.toSorted((a, b) => a.name.localeCompare(b.name))
    for (const [key, one] of held) {
      const same = records.some(
        ({ runner, url, credential }) =>
          machineKey(runner) === key &&
          url === one.machine.url &&
          credential === one.credential,
      )
      if (same) continue
      held.delete(key)
      replaced.delete(key)
      one.stop.abort()
      forget(one.machine.runner)
    }
    for (const record of records) {
      const key = machineKey(record.runner)
      if (record.credential === null || held.has(key)) continue
      held.set(key, open(record, record.credential))
    }
    reachable = [...held.values()].map(({ machine }) => machine)
    tell()
  }

  function tell() {
    facts = records.map(({ credential, alertKey: _, ...record }) => ({
      ...record,
      key: machineKey(record.runner),
      signedOut: credential === null,
      replaced: replaced.has(machineKey(record.runner)),
    }))
    for (const listener of listeners) listener()
  }

  function change(runner: string, to: Partial<MachineRecord>) {
    const next = records.map((one) =>
      one.runner === runner ? { ...one, ...to } : one,
    )
    const changed = next.find((one) => one.runner === runner)
    try {
      if (changed) vault.save(runner, JSON.stringify(changed))
    } catch {
      // The Keychain is closed. This run still ends the machine, and the next
      // one gets the same 401.
    }
    set(next)
  }

  function wake() {
    if (read) return
    try {
      const kept = vault.all()
      read = true
      set(kept.flatMap((value) => parse(value) ?? []))
    } catch {
      // The phone was not unlocked since its start. The next wake reads again.
    }
  }
  wake()

  return {
    all: () => facts,
    open: () => reachable,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    wake,
    keep(paired) {
      wake()
      const old = records.find((one) => one.runner === paired.runner)
      // The machine knows a new device, so the old key opens nothing more.
      const record = { ...paired, alerts: old?.alerts ?? true, alertKey: null }
      vault.save(record.runner, JSON.stringify(record))
      // One address has one runner: an older one there is gone.
      const gone = records.filter(
        (one) => one.url === record.url && one.runner !== record.runner,
      )
      for (const one of gone) {
        try {
          vault.remove(one.runner)
        } catch {
          // The new pairing is kept, so it counts. The next start shows the
          // old one again, and the owner can remove it.
        }
      }
      set([
        ...records.filter(
          (one) => one.runner !== record.runner && !gone.includes(one),
        ),
        record,
      ])
    },
    setAlerts(runner, on) {
      change(runner, on ? { alerts: true } : { alerts: false, alertKey: null })
    },
    alertKey(runner) {
      const record = records.find((one) => one.runner === runner)
      if (record === undefined || record.alertKey !== null) {
        return record?.alertKey ?? null
      }
      const alertKey = newAlertKey()
      try {
        vault.save(runner, JSON.stringify({ ...record, alertKey }))
      } catch {
        return null
      }
      set(
        records.map((one) =>
          one.runner === runner ? { ...one, alertKey } : one,
        ),
      )
      return alertKey
    },
    drop(runner) {
      vault.remove(runner)
      set(records.filter((one) => one.runner !== runner))
    },
  }
}
