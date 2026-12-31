// What a machine says about a new thread: its projects, its agents, and the
// branch of the project. The last answer of each machine stays, so the sheet
// opens with it, and a new one takes its place.
import { useCallback, useEffect, useSyncExternalStore } from "react"

import { readsOf } from "../machines/client"

import type { FolderBranch, NewThreadFacts } from "@jrnxf/tiller/chat/protocol"

import type { OpenMachine } from "../machines/store"

/** The owner can change the branch or add a project while the sheet is open. */
const EACH_MS = 15_000
const LIMIT_MS = 10_000

/** `undefined`: it did not say yet. */
type Said<T> = { value: T | undefined; isFailed: boolean }
const NOTHING: Said<never> = { value: undefined, isFailed: false }

function createSaid<T>() {
  const machines = new WeakMap<OpenMachine, Map<string, Said<T>>>()
  const listeners = new Set<() => void>()
  const of = (machine: OpenMachine | null, what: string): Said<T> =>
    (machine === null ? undefined : machines.get(machine)?.get(what)) ?? NOTHING
  function put(machine: OpenMachine, what: string, said: Said<T>) {
    const old = of(machine, what)
    if (
      old.isFailed === said.isFailed &&
      JSON.stringify(old.value) === JSON.stringify(said.value)
    )
      return
    const all = machines.get(machine) ?? new Map<string, Said<T>>()
    machines.set(machine, all.set(what, said))
    for (const listener of listeners) listener()
  }
  return {
    of,
    put,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const facts = createSaid<NewThreadFacts | null>()
const branches = createSaid<FolderBranch | null>()

async function limited<T>(
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), LIMIT_MS)
  try {
    return await read(stop.signal)
  } finally {
    clearTimeout(timer)
  }
}

async function readFacts(machine: OpenMachine): Promise<void> {
  try {
    const value = await limited((signal) =>
      readsOf(machine).newThreadFacts(signal),
    )
    facts.put(machine, "", { value, isFailed: false })
  } catch {
    // The last answer is better than none.
    facts.put(machine, "", { ...facts.of(machine, ""), isFailed: true })
  }
}

/** The branch of a folder now. It throws when the machine does not say. */
export async function readBranch(
  machine: OpenMachine,
  folder: string,
): Promise<FolderBranch | null> {
  try {
    const value = await limited((signal) =>
      readsOf(machine).folderBranch(folder, signal),
    )
    branches.put(machine, folder, { value, isFailed: false })
    return value
  } catch (error) {
    branches.put(machine, folder, {
      ...branches.of(machine, folder),
      isFailed: true,
    })
    throw error
  }
}

/** The machine said it with a refusal. */
export const giveBranch = (
  machine: OpenMachine,
  folder: string,
  value: FolderBranch | null,
) => branches.put(machine, folder, { value, isFailed: false })

function useEach(read: (() => void) | null) {
  useEffect(() => {
    if (read === null) return
    read()
    const timer = setInterval(read, EACH_MS)
    return () => clearInterval(timer)
  }, [read])
}

/** `isOn`: the machine answers now. */
export function useFacts(machine: OpenMachine | null, isOn: boolean) {
  const read = useCallback(() => {
    if (machine !== null) void readFacts(machine)
  }, [machine])
  useEach(isOn ? read : null)
  return useSyncExternalStore(facts.subscribe, () => facts.of(machine, ""))
}

export function useBranch(
  machine: OpenMachine | null,
  folder: string | null,
  isOn: boolean,
) {
  const read = useCallback(() => {
    if (machine !== null && folder !== null)
      readBranch(machine, folder).catch(() => undefined)
  }, [machine, folder])
  useEach(isOn ? read : null)
  return useSyncExternalStore(branches.subscribe, () =>
    branches.of(folder === null ? null : machine, folder ?? ""),
  )
}
