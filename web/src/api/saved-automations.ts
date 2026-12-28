// The automations of the machines of this page as the device kept them (no
// server spec 5.8), so the owner sees them while a machine is off. The reads of
// `./automations` start from them, and `./keep-automations` writes them. Only a
// page from the door of a runner has them, as `./saved-threads`.
import { signinGate } from "./client"
import { HOME, otherMachines } from "./other-machines"
import { savedThreadsAt } from "./saved-threads"

import type { SavedAutomations, SavedThreads } from "@jrnxf/tiller/chat/client"

// By the copy of the machine. A machine that the owner removes, or pairs
// again, gets another copy, and what this page knew of the old one goes.
let kept = new WeakMap<SavedThreads, SavedAutomations>()
const reading = new WeakMap<SavedThreads, Promise<void>>()

// The store clears itself then. This page must not show them again.
signinGate.subscribe(() => {
  kept = new WeakMap()
})

async function load(key: string): Promise<void> {
  const store = savedThreadsAt(key)
  if (store === null) return
  const held =
    reading.get(store) ??
    store.readAutomations().then((found) => {
      if (found === null || signinGate.get() || kept.has(store)) return
      kept.set(store, found)
    })
  reading.set(store, held)
  await held
}

/** Reads them from the device, once. The routes that show them wait for it. */
export async function loadSavedAutomations(): Promise<void> {
  const others = otherMachines.open().map(({ key }) => key)
  await Promise.all([HOME, ...others].map(load))
}

/** What the device kept of a machine, or null. It is there after the load. */
export function savedAutomations(key: string): SavedAutomations | null {
  const store = savedThreadsAt(key)
  return store === null ? null : (kept.get(store) ?? null)
}

/** Keeps what a runner gave. False: the device did not take it. */
export async function saveAutomations(
  key: string,
  runner: string,
  next: SavedAutomations,
): Promise<boolean> {
  const store = savedThreadsAt(key)
  if (store === null || signinGate.get()) return false
  kept.set(store, next)
  return store.saveAutomations(runner, next)
}
