// The other machines of this device (no server issue 17). The page comes from
// the door of one machine, the home, and its cookie is the pairing there. Each
// other machine sits at an origin of its own and gives this device a bearer.
//
// Where the bearer is: in `localStorage` of the page, next to the origin, the
// runner id and the name. No cookie can hold it, because the page of the home
// never gets a cookie of another origin. So a script that runs in this page can
// read it, and can act at that machine as this device until the owner removes
// the device there. The policy of the page lets a script only connect to the
// machines that the owner added at the home.
//
// Each request to such a machine goes through `fetch` of its `OtherMachine`:
// - The bearer goes to that one origin, in a header, with no cookie and no
//   redirect. No error text and no log line has it.
// - A write goes only to the runner that the owner paired. Another runner at
//   the same address gets nothing, also when it takes the bearer.
// - A 401 `signin_required` ends this machine only: its bearer, its saved copy
//   and its outbox go. The home and each other machine stay. Any other 401 is
//   from a proxy at that address: the machine is away, and nothing goes.
//
// In the desktop shell, the other machines are the ones that the owner added
// over SSH (`./shell-machines`). The app holds the connection to each one, so
// the page has no bearer, no saved copy and no outbox for them. The path of
// each one names its runner, and that runner refuses a request for another.
import {
  openOutbox,
  openSavedThreads,
  type Fetch,
  type Outbox,
  type SavedThreads,
} from "@jrnxf/tiller/chat/client"
import { bearerFetch, machineFetch } from "@shared/machine/machine-fetch"
import * as React from "react"
import { z } from "zod"

import { APP_ORIGIN, REMOTE_BRIDGE_PATH } from "../../../desktop/contract"
import { atDoor } from "../lib/shell"
import { doorFetch } from "./door-fetch"
import { savedDevice } from "./saved-device"

import type { RemoteLink } from "../../../desktop/contract"

/** The key of the machine of this page: its source in the thread list. */
export const HOME = "runner"

const STORE_KEY = "tiller-machines"

const recordSchema = z.object({
  origin: z.string(),
  /** The id of its runner. */
  runner: z.string(),
  name: z.string(),
  /** The id of this device there. */
  device: z.string(),
  /** Null: that machine does not know this device any more. */
  credential: z.string().nullable(),
  /** Its old addresses, while messages that wait there move to this one. */
  from: z.array(z.string()).optional(),
})

/** What the device keeps of a machine. */
export type MachineRecord = z.infer<typeof recordSchema>

/** A machine as a screen sees it. The bearer stays in this file. */
export type MachineFacts = Omit<MachineRecord, "credential" | "from"> & {
  /** The key of its source in the thread list. */
  key: string
  /** That machine does not know this device: the owner must pair again. */
  signedOut: boolean
  /** Another runner answers at its address. */
  replaced: boolean
  /** The state of the connection of the app. Only in the shell. */
  link?: RemoteLink["state"]
}

/** A machine that this page can reach. */
export type OtherMachine = {
  key: string
  /** The base URL of its paths: its origin, or its path in the shell. */
  origin: string
  runner: string
  fetch: Fetch
  /** Null in the shell, as for the runner of this Mac. */
  outbox: Outbox | null
  saved: SavedThreads | null
}

export { REPLACED, saysSignedOut } from "@shared/machine/machine-fetch"

type PairedMachine = OtherMachine & { outbox: Outbox; saved: SavedThreads }

type Held = {
  machine: PairedMachine
  credential: string
  /** Ends each request and each stream of the machine. */
  stop: AbortController
  /** Its copy and its outbox go now, and close by themselves. */
  forgotten: boolean
}

export const machineKey = (runner: string) => `runner:${runner}`

/** The source is a machine that the owner added, not the one of the page. */
export const isOther = (key: string) => key.startsWith(machineKey(""))

function readRecords(): MachineRecord[] {
  try {
    const kept = z
      .array(recordSchema)
      .safeParse(JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "[]"))
    return kept.success ? kept.data : []
  } catch {
    // The browser keeps nothing for this page.
    return []
  }
}

let records: readonly MachineRecord[] = atDoor ? readRecords() : []
const held = new Map<string, Held>()
/** The keys of the machines whose address another runner took. */
const replaced = new Set<string>()
const listeners = new Set<() => void>()
let facts: readonly MachineFacts[] = []
let reachable: readonly OtherMachine[] = []

/** Makes the open machines match the records, and tells each listener. */
function sync() {
  for (const [key, one] of held) {
    const record = records.find(({ runner }) => machineKey(runner) === key)
    if (
      record?.credential === one.credential &&
      record.origin === one.machine.origin
    ) {
      continue
    }
    held.delete(key)
    replaced.delete(key)
    one.stop.abort()
    if (!one.forgotten) one.machine.outbox.close()
  }
  for (const record of records) {
    const key = machineKey(record.runner)
    if (record.credential === null || held.has(key)) continue
    held.set(key, openMachine(record, record.credential))
  }
  tell()
}

function tell() {
  reachable = [...held.values()].map(({ machine }) => machine)
  facts = records.map(({ credential, from: _from, ...record }) => ({
    ...record,
    key: machineKey(record.runner),
    signedOut: credential === null,
    replaced: replaced.has(machineKey(record.runner)),
  }))
  for (const listener of listeners) listener()
}

/** Writes the records. False: this browser keeps nothing. */
function write(next: readonly MachineRecord[]): boolean {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(next))
  } catch {
    return false
  }
  records = next
  sync()
  return true
}

/** Changes one record as it is on the device now, also after another tab. */
function change(
  runner: string,
  to: (record: MachineRecord) => MachineRecord | null,
) {
  const next = readRecords().flatMap((record) => {
    const changed = record.runner === runner ? to(record) : record
    return changed === null ? [] : [changed]
  })
  if (write(next)) return
  // The device refuses the write. This page still ends the machine.
  records = next
  sync()
}

/** One request of the page with a bearer. */
export const withBearer = bearerFetch(doorFetch)

function openMachine(record: MachineRecord, credential: string): Held {
  const { origin, runner } = record
  const key = machineKey(runner)
  const stop = new AbortController()
  const fetch = machineFetch({
    send: doorFetch,
    origin,
    runner,
    credential,
    stop: stop.signal,
    onSignedOut: () => {
      // A pairing of another tab can be newer than this answer.
      const now = readRecords().find((one) => one.runner === runner)
      if (now !== undefined && now.credential !== credential) return
      void forget(one)
      change(runner, (record) => ({ ...record, credential: null }))
    },
    onReplaced: () => {
      if (replaced.has(key)) return
      replaced.add(key)
      tell()
    },
    onName: (name) => {
      if (records.some((one) => one.runner === runner && one.name !== name)) {
        change(runner, (one) => ({ ...one, name }))
      }
    },
  })
  const one: Held = {
    machine: {
      key,
      origin,
      runner,
      fetch,
      outbox: openOutbox({ device: savedDevice, base: origin, fetch }),
      // Another tab that ends the machine changes the records, and this page
      // follows them.
      saved: openSavedThreads({ device: savedDevice, base: origin }),
    },
    credential,
    stop,
    forgotten: false,
  }
  return one
}

/** A browser that does not take the delete must not hold the page. */
const FORGET_MS = 5000

/** Drops all that this device keeps of a machine. It sends nothing more. */
async function forget(one: Held): Promise<void> {
  one.forgotten = true
  const { runner } = one.machine
  const from = readRecords().find((each) => each.runner === runner)?.from ?? []
  await Promise.all([clearCopies(one.machine), ...from.map(wipe)])
}

/** Waits for a write of the device, but not for one that hangs. */
const soon = (work: Promise<unknown>) =>
  Promise.race([work, new Promise((resolve) => setTimeout(resolve, FORGET_MS))])

async function clearCopies({
  outbox,
  saved,
}: Pick<PairedMachine, "outbox" | "saved">): Promise<void> {
  await soon(
    Promise.all([
      // The outbox closes after its delete, which it tries until it works.
      outbox.clear().then(outbox.close),
      saved.clear(),
    ]),
  )
}

/** The next try to move the messages of a machine to its new address. */
const MOVE_AGAIN_MS = 2000

/**
 * Moves the messages that wait for a machine to its new address. The record
 * names the old address until they are here, so a page that ends in the middle
 * goes on at the next load, and a removal finds them.
 */
async function moveMessages(runner: string): Promise<void> {
  for (;;) {
    const from = readRecords().find((one) => one.runner === runner)?.from
    const one = held.get(machineKey(runner))
    if (from === undefined || one === undefined) return
    try {
      for (const origin of from) await one.machine.outbox.take(origin, runner)
      change(runner, (record) => ({ ...record, from: undefined }))
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, MOVE_AGAIN_MS))
    }
  }
}

if (atDoor) {
  sync()
  for (const { runner } of records) void moveMessages(runner)
  window.addEventListener("storage", (event) => {
    if (event.key !== STORE_KEY && event.key !== null) return
    records = readRecords()
    sync()
  })
}

/** A machine that the app reaches over SSH. */
export type ShellMachine = {
  runner: string
  name: string
  link: RemoteLink["state"]
}

let overSsh: ReadonlyMap<string, OtherMachine> = new Map()

/** Sets the machines of the shell. One that stays keeps its object. */
export function setShellMachines(machines: readonly ShellMachine[]): void {
  overSsh = new Map(
    machines.map(({ runner }) => {
      const key = machineKey(runner)
      return [
        key,
        overSsh.get(key) ?? {
          key,
          origin: `${APP_ORIGIN}${REMOTE_BRIDGE_PATH}/${encodeURIComponent(runner)}`,
          runner,
          fetch: (input, init) => window.fetch(input, init),
          outbox: null,
          saved: null,
        },
      ]
    }),
  )
  reachable = [...overSsh.values()]
  facts = machines.map(({ runner, name, link }) => ({
    key: machineKey(runner),
    origin: overSsh.get(machineKey(runner))?.origin ?? "",
    runner,
    name,
    device: "",
    signedOut: false,
    replaced: false,
    link,
  }))
  for (const listener of listeners) listener()
}

export const otherMachines = {
  /** Each machine that the owner added. The value is stable. */
  all: (): readonly MachineFacts[] => facts,
  /** The machines that this device can reach. The value is stable. */
  open: (): readonly OtherMachine[] => reachable,
  /** The machine of a source of the thread list, or null for the home. */
  at: (key: string): OtherMachine | null =>
    held.get(key)?.machine ?? overSsh.get(key) ?? null,
  /** The machine at the origin of a URL. */
  of: (url: string): OtherMachine | null => {
    if (reachable.length === 0) return null
    const { origin } = new URL(url, window.location.origin)
    return reachable.find((machine) => machine.origin === origin) ?? null
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

/** Each machine that the owner added, for a screen. */
export const useOtherMachines = (): readonly MachineFacts[] =>
  React.useSyncExternalStore(otherMachines.subscribe, otherMachines.all)

const noFetch: Fetch = () => Promise.reject(new TypeError("No machine."))

/** Drops what an older machine at this address left on the device. */
async function wipe(origin: string) {
  await clearCopies({
    outbox: openOutbox({ device: savedDevice, base: origin, fetch: noFetch }),
    saved: openSavedThreads({ device: savedDevice, base: origin }),
  })
}

/** Keeps a machine that this device paired with. False: it cannot. */
export async function keepMachine(record: MachineRecord): Promise<boolean> {
  const old = readRecords().filter(
    ({ origin, runner }) =>
      origin === record.origin || runner === record.runner,
  )
  const same = old.some(
    ({ origin, runner, credential }) =>
      origin === record.origin &&
      runner === record.runner &&
      credential !== null,
  )
  // What another runner at this address left is not for this one.
  if (!same) await wipe(record.origin)
  // The same runner at a new address: its messages go with it. Its saved copy
  // does not, because the page reads that again.
  const before = old.find(({ runner }) => runner === record.runner)
  const from =
    before === undefined || before.credential === null
      ? []
      : [...(before.from ?? []), before.origin].filter(
          (origin) => origin !== record.origin,
        )
  for (const origin of from) {
    await soon(openSavedThreads({ device: savedDevice, base: origin }).clear())
  }
  const kept = write([
    ...readRecords().filter((one) => !old.some((o) => o.runner === one.runner)),
    { ...record, ...(from.length > 0 && { from }) },
  ])
  if (!kept || from.length === 0) return kept
  // The old device stays in the list of that machine. The runner id is only a
  // claim, so the old bearer never goes to the new address to end it.
  await soon(moveMessages(record.runner))
  return kept
}

/** Drops a machine and all that this device keeps of it. */
export async function dropMachine(runner: string): Promise<void> {
  const one = held.get(machineKey(runner))
  const record = readRecords().find((each) => each.runner === runner)
  // Before the record goes: what waits must not go out in between.
  const forgotten = one === undefined ? null : forget(one)
  change(runner, () => null)
  if (forgotten !== null) await forgotten
  else if (record !== undefined) {
    await Promise.all([record.origin, ...(record.from ?? [])].map(wipe))
  }
}
