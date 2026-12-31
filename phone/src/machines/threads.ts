// The one thread list of the app: each machine is a source of it. So Home gets
// the rows of all machines in one order, and Machines gets the state of each.
import {
  createThreadList,
  HTTP1_SHARED_TAIL_CAP,
  memoryStorage,
  type SourceConfig,
  type ThreadList,
} from "@jrnxf/tiller/chat/client"

import type { Machines } from "./store"

export type AppThreads = ThreadList & {
  /** Follows each machine, until `pause`. A second call does nothing. */
  follow(): void
  /** Closes each stream. iOS stops them in the background anyway. */
  pause(): void
}

export function appThreads(machines: Machines): AppThreads {
  const sources = (): SourceConfig[] =>
    machines.open().map(({ key, url, runner }) => ({
      key,
      baseUrl: url,
      runner,
      seenPath: true,
      // The app cannot see if a machine answers over HTTP/2.
      tailCap: HTTP1_SHARED_TAIL_CAP,
    }))
  const threads = createThreadList({
    sources: sources(),
    // Each machine keeps the seen marks of its threads too (`seenPath`).
    storage: memoryStorage(),
    fetch: async (input, init) => {
      const machine = machines.at(input)
      if (machine === null) throw new TypeError("No machine has this address.")
      return machine.fetch(input, init)
    },
  })

  let open = machines.open()
  machines.subscribe(() => {
    const now = machines.open()
    if (now === open) return
    // A new pairing of the same runner starts its source again.
    const kept = new Set(
      now.filter((one) => open.includes(one)).map(({ key }) => key),
    )
    const same = now.length === open.length && kept.size === now.length
    open = now
    if (same) return
    const next = sources()
    threads.setSources(next.filter(({ key }) => kept.has(key)))
    threads.setSources(next)
  })

  let running: AbortController | null = null
  return {
    ...threads,
    follow() {
      if (running !== null) return
      running = new AbortController()
      void threads.start(running.signal)
    },
    pause() {
      running?.abort()
      running = null
    },
  }
}
