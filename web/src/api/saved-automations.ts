// The automations of the machine of this page as the device kept them (no
// server spec 5.8), so the owner sees them while the machine is off. The
// reads of `./automations` start from them, and `./keep-automations` writes
// them. Only a page from the door of a runner has them, as `./saved-threads`.
import { signinGate } from "./client"
import { savedThreads } from "./saved-threads"

import type { SavedAutomations } from "@jrnxf/tiller/chat/client"

let kept: SavedAutomations | null = null
let reading: Promise<void> | null = null

// The store clears itself then. This page must not show them again.
signinGate.subscribe(() => {
  kept = null
})

/** Reads them from the device, once. The routes that show them wait for it. */
export function loadSavedAutomations(): Promise<void> {
  reading ??= (savedThreads?.readAutomations() ?? Promise.resolve(null)).then(
    (found) => {
      if (!signinGate.get()) kept ??= found
    },
  )
  return reading
}

/** What the device kept, or null. It is there after the load. */
export const savedAutomations = (): SavedAutomations | null => kept

/** Keeps what the runner gave. False: the device did not take it. */
export async function saveAutomations(
  runner: string,
  next: SavedAutomations,
): Promise<boolean> {
  if (savedThreads === null || signinGate.get()) return false
  kept = next
  return savedThreads.saveAutomations(runner, next)
}
