// Keeps the saved copy of the automations in step with the machine of the
// page while the page is open (no server spec 5.8), also when the owner never
// opens the Automations page.
import { automationMachines } from "./automation-machines"
import { automationSettingsQuery, automationsQuery } from "./automations"
import { doorRunner } from "./outbox"
import { saveAutomations, savedAutomations } from "./saved-automations"
import { savedThreads } from "./saved-threads"
import { appThreadList } from "./thread-sources"

import type { QueryClient } from "@tanstack/react-query"

/** A copy with no change is marked as in step this often. */
const TOUCH_MS = 60_000
/** The list of the machine goes to the device first, and this waits for it. */
const AGAIN_MS = 2000

const openedAt = Date.now()
/** Counts the signs of a change, so a read knows of one that came later. */
let changes = 0
/** The copy holds what the machine has. */
let inStep = false
let timer: ReturnType<typeof setInterval> | null = null

/**
 * When the machine last gave a sign of life, or null while it is away. A page
 * that slept, or a machine that lost its power, can look open for a while,
 * and the time of now would then be too new.
 */
function heardAt(): number | null {
  const [own] = appThreadList().snapshot().sources
  return own?.connection === "open"
    ? appThreadList().heardAt(own.config.key)
    : null
}

/**
 * The machine told of a change, or it answers again. `holds`: the reads of
 * this page have the change already.
 */
export function keepAutomations(
  client: QueryClient,
  key: string,
  holds: boolean,
): void {
  if (savedThreads === null || key !== automationMachines.keys()[0]) return
  changes += 1
  inStep = false
  timer ??= startTouch(client, key)
  void keep(client, key, holds)
}

async function keep(client: QueryClient, key: string, holds: boolean) {
  const change = changes
  // From before the reads, so the time is never too new.
  const at = Date.now()
  // A read of an earlier page came from the device, and does not count.
  const staleTime = holds ? at - openedAt : 0
  try {
    const [automations, settings] = await Promise.all([
      client.fetchQuery({ ...automationsQuery(key), staleTime }),
      client.fetchQuery({ ...automationSettingsQuery(key), staleTime }),
    ])
    const runner = doorRunner()
    if (change !== changes || runner === null) return
    if (await saveAutomations(runner, { automations, settings, at })) {
      inStep = change === changes
    } else {
      setTimeout(() => {
        if (change === changes && heardAt() !== null)
          void keep(client, key, holds)
      }, AGAIN_MS)
    }
  } catch {
    // The next change, or the next minute, reads again.
  }
}

function touch() {
  const kept = savedAutomations()
  const runner = doorRunner()
  const at = heardAt()
  if (!inStep || at === null || kept === null || runner === null) return
  void saveAutomations(runner, { ...kept, at })
}

function startTouch(client: QueryClient, key: string) {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") touch()
  })
  return setInterval(() => {
    if (heardAt() === null) return
    if (inStep) touch()
    else void keep(client, key, false)
  }, TOUCH_MS)
}
