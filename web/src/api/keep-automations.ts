// Keeps the saved copy of the automations in step with each machine of the
// page while the page is open (no server spec 5.8), also when the owner never
// opens the Automations page.
import { automationSettingsQuery, automationsQuery } from "./automations"
import { runnerAt } from "./outbox"
import { saveAutomations, savedAutomations } from "./saved-automations"
import { savedThreadsAt } from "./saved-threads"
import { appThreadList } from "./thread-sources"

import type { SavedThreads } from "@jrnxf/tiller/chat/client"
import type { QueryClient } from "@tanstack/react-query"

/** A copy with no change is marked as in step this often. */
const TOUCH_MS = 60_000
/** The list of the machine goes to the device first, and this waits for it. */
const AGAIN_MS = 2000

const openedAt = Date.now()

/** One machine. */
type Kept = {
  key: string
  /** The copy that this page writes. A machine paired again has another. */
  store: SavedThreads
  /** Counts the signs of a change, so a read knows of one that came later. */
  changes: number
  /** The copy holds what the machine has. */
  inStep: boolean
}

const machines = new Map<string, Kept>()
let timer: ReturnType<typeof setInterval> | null = null

/** The owner did not remove the machine since. */
const isHere = ({ key, store }: Kept) => savedThreadsAt(key) === store

/**
 * When a machine last gave a sign of life, or null while it is away. A page
 * that slept, or a machine that lost its power, can look open for a while,
 * and the time of now would then be too new.
 */
function heardAt(key: string): number | null {
  const source = appThreadList()
    .snapshot()
    .sources.find(({ config }) => config.key === key)
  return source?.connection === "open" ? appThreadList().heardAt(key) : null
}

/**
 * A machine told of a change, or it answers again. `holds`: the reads of
 * this page have the change already.
 */
export function keepAutomations(
  client: QueryClient,
  key: string,
  holds: boolean,
): void {
  const store = savedThreadsAt(key)
  if (store === null) return
  const held = machines.get(key)
  const one =
    held?.store === store ? held : { key, store, changes: 0, inStep: false }
  machines.set(key, one)
  one.changes += 1
  one.inStep = false
  timer ??= startTouch(client)
  void keep(client, one, holds)
}

async function keep(client: QueryClient, one: Kept, holds: boolean) {
  const { key, changes } = one
  // From before the reads, so the time is never too new.
  const at = Date.now()
  // A read of an earlier page came from the device, and does not count.
  const staleTime = holds ? at - openedAt : 0
  try {
    const [automations, settings] = await Promise.all([
      client.fetchQuery({ ...automationsQuery(key), staleTime }),
      client.fetchQuery({ ...automationSettingsQuery(key), staleTime }),
    ])
    const runner = runnerAt(key)
    if (changes !== one.changes || runner === null || !isHere(one)) return
    if (await saveAutomations(key, runner, { automations, settings, at })) {
      one.inStep = changes === one.changes
    } else {
      setTimeout(() => {
        if (changes === one.changes && isHere(one) && heardAt(key) !== null)
          void keep(client, one, holds)
      }, AGAIN_MS)
    }
  } catch {
    // The next change, or the next minute, reads again.
  }
}

function touch({ key, inStep }: Kept) {
  const kept = savedAutomations(key)
  const runner = runnerAt(key)
  const at = heardAt(key)
  if (!inStep || at === null || kept === null || runner === null) return
  void saveAutomations(key, runner, { ...kept, at })
}

const here = () => [...machines.values()].filter(isHere)

function startTouch(client: QueryClient) {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden")
      for (const one of here()) touch(one)
  })
  return setInterval(() => {
    for (const one of here()) {
      if (heardAt(one.key) === null) continue
      if (one.inStep) touch(one)
      else void keep(client, one, false)
    }
  }, TOUCH_MS)
}
