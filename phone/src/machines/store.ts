// The machines of this phone: what the Keychain holds of each one, and the
// `fetch` of each one. No file outside `phone/src/machines` sees a credential
// or the key of the alerts.
//
// A 401 `signin_required` ends the requests of that machine at once, and its
// credential leaves the Keychain, and its saved copy and its outbox go
// (`./copies.ts`). The machine stays in the list, so that the owner sees why
// its threads are gone and can pair again. Another machine does not notice.
import { machineFetch } from "@shared/machine/machine-fetch"
import { z } from "zod"

import type { Fetch } from "@jrnxf/tiller/chat/client"

import type { Copies, MachineCopies } from "./copies"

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
  /** Its old addresses, while messages that wait there move to this one. */
  from: z.array(z.string()).optional(),
})
export type MachineRecord = z.infer<typeof recordSchema>

/** What a pairing gives. */
export type PairedMachine = Omit<MachineRecord, "alerts" | "alertKey" | "from">

/** A machine as a screen sees it. */
export type MachineFacts = Omit<
  MachineRecord,
  "credential" | "alertKey" | "from"
> & {
  /** The key of its source in the thread list. */
  key: string
  /** That machine does not know this phone: the owner must pair again. */
  signedOut: boolean
  /** Another runner answers at its address. */
  replaced: boolean
}

/** A machine that takes requests. A new pairing makes a new object. */
export type OpenMachine = MachineCopies & {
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
  /**
   * Drops what an older pairing left for the address, before `keep`: an old
   * message must not go to a new machine. False: a part can still be there.
   */
  clean(record: Pick<MachineRecord, "runner" | "url">): Promise<boolean>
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
  /**
   * Drops all that this phone has of a machine. It rejects when the Keychain
   * is closed, and with `NotDeleted`.
   */
  drop(runner: string): Promise<void>
}

/**
 * A part of the copy or a message is still on this phone. The machine stays in
 * the list with no credential, so that the next start or the owner tries again.
 */
export class NotDeleted extends Error {
  constructor() {
    super("This phone could not delete all that it kept of the machine.")
    this.name = "NotDeleted"
  }
}

export const machineKey = (runner: string) => `runner:${runner}`

type Held = { machine: OpenMachine; credential: string; stop: AbortController }

/** The next try to move the messages of a machine to its new address. */
const MOVE_AGAIN_MS = 2000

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
  copies,
  forget,
}: {
  vault: Vault
  send: Fetch
  copies: Copies
  /** Clears what the web pages of a machine kept, its credential too. */
  forget: (runner: string) => Promise<void>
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
    const onSignedOut = () => {
      // A new pairing can be newer than this answer.
      if (stop.signal.aborted) return
      change(runner, { credential: null })
    }
    const fetch = machineFetch({
      send,
      origin: url,
      runner,
      credential,
      stop: stop.signal,
      onSignedOut,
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
    const kept = copies.open({ url, fetch, onSignedOut })
    return { machine: { key, url, runner, fetch, ...kept }, credential, stop }
  }

  /**
   * Ends a machine that is not paired this way any more. What it kept goes,
   * unless the address has a pairing: `clean` ran before that one.
   */
  function end({ machine, stop }: Held) {
    stop.abort()
    // Its pages have the old credential, also when a new pairing follows.
    void forget(machine.runner)
    const isMoved = records.some(
      ({ runner, credential }) =>
        runner === machine.runner && credential !== null,
    )
    if (isPaired(machine.url)) machine.outbox.close()
    else if (isMoved) {
      // Its messages go with it (`move`). The app reads the threads again.
      machine.outbox.close()
      machine.facts.clear()
      void machine.saved.clear()
    } else {
      void copies.forget(machine)
      // Its messages can still be on their way from an older address.
      const record = records.find(({ runner }) => runner === machine.runner)
      void wipe(record?.from ?? [])
    }
  }

  /** Drops what is left at addresses with no pairing. False: some of it stays. */
  async function wipe(urls: readonly string[]): Promise<boolean> {
    const gone = await Promise.all(
      urls.filter((url) => !isPaired(url)).map(copies.wipe),
    )
    return gone.every(Boolean)
  }

  /**
   * Moves the messages that wait for a machine to its new address. The record
   * names the old one until they are here, so an app that ends in the middle
   * goes on at the next start.
   */
  async function move({ machine, stop }: Held, from: readonly string[]) {
    while (!stop.signal.aborted) {
      try {
        for (const url of from) await machine.outbox.take(url, machine.runner)
        if (!stop.signal.aborted) change(machine.runner, { from: undefined })
        return
      } catch {
        await new Promise((resolve) => setTimeout(resolve, MOVE_AGAIN_MS))
      }
    }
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
      end(one)
    }
    for (const record of records) {
      const key = machineKey(record.runner)
      if (record.credential === null || held.has(key)) continue
      const one = open(record, record.credential)
      held.set(key, one)
      if (record.from !== undefined) void move(one, record.from)
    }
    reachable = [...held.values()].map(({ machine }) => machine)
    tell()
  }

  function tell() {
    facts = records.map(
      ({ credential, alertKey: _, from: _from, ...record }) => ({
        ...record,
        key: machineKey(record.runner),
        signedOut: credential === null,
        replaced: replaced.has(machineKey(record.runner)),
      }),
    )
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

  const isPaired = (url: string) =>
    records.some((one) => one.url === url && one.credential !== null)

  function wake() {
    if (read) return
    try {
      const kept = vault.all()
      read = true
      set(kept.flatMap((value) => parse(value) ?? []))
      // The app can end before a clear does.
      for (const { runner, credential, url, from = [] } of records) {
        if (credential !== null) continue
        void wipe([url, ...from])
        void forget(runner)
      }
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
    async clean({ runner, url }) {
      const isSame = records.some(
        (one) =>
          one.runner === runner && one.url === url && one.credential !== null,
      )
      // The messages that wait for this very machine still can go.
      return isSame || copies.wipe(url)
    },
    keep(paired) {
      wake()
      const old = records.find((one) => one.runner === paired.runner)
      const from =
        old === undefined || old.credential === null
          ? []
          : [...(old.from ?? []), old.url].filter((url) => url !== paired.url)
      const record = {
        ...paired,
        alerts: old?.alerts ?? true,
        // The machine knows a new device, so the old key opens nothing more.
        alertKey: null,
        ...(from.length > 0 && { from }),
      }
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
      // No record names these addresses now, so no later start clears them.
      const left = [...gone, ...(old?.credential === null ? [old] : [])]
      void wipe(left.flatMap(({ url, from: older = [] }) => [url, ...older]))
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
    async drop(runner) {
      const key = machineKey(runner)
      const one = held.get(key)
      const record = records.find((each) => each.runner === runner)
      if (record === undefined) return
      // First what it kept: an app that ends in between still has the machine
      // in its list, and the owner can remove it again.
      one?.stop.abort()
      const gone = await Promise.all([
        one === undefined ? wipe([record.url]) : copies.forget(one.machine),
        wipe(record.from ?? []),
        forget(runner),
      ])
      if (gone.includes(false)) {
        // It can still send alerts when it was away, and no one may read them.
        change(runner, { credential: null, alertKey: null })
        throw new NotDeleted()
      }
      try {
        vault.remove(runner)
      } catch (error) {
        // It stays, so it opens again.
        if (one !== undefined && held.get(key) === one) held.delete(key)
        set(records)
        throw error
      }
      set(records.filter((each) => each.runner !== runner))
    },
  }
}
