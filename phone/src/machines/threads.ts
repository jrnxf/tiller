// The threads of the app: one list for each machine. The lists stay apart,
// because two machines can have a thread with the same id, and one list keeps
// each id once. Home merges them, and a command goes to the list of its row.
import {
  createThreadList,
  HTTP1_SHARED_TAIL_CAP,
  memoryStorage,
  type SourceState,
  type ThreadList,
  type ThreadListSnapshot,
} from "@jrnxf/tiller/chat/client"

import type { OpenCard } from "@jrnxf/tiller/chat/client"

import type { Machines, OpenMachine } from "./store"

/** What the app knows of the threads of one machine. */
export type MachineThreads = {
  /** The key of the machine (`machineKey`). */
  key: string
  source: SourceState | undefined
  threads: ThreadListSnapshot
}

export type AppThreads = {
  /** Each machine that this phone can ask. The value is stable. */
  snapshot(): readonly MachineThreads[]
  subscribe(listener: () => void): () => void
  /** The list that takes the commands of the threads of a machine. */
  of(key: string): ThreadList | null
  /** Follows each machine, until `pause`. A second call does nothing. */
  follow(): void
  /** Closes each stream. iOS stops them in the background anyway. */
  pause(): void
  /** The rows in view, by the key of the machine. */
  look(rows: ReadonlyMap<string, readonly string[]>): void
}

/** An open card, and the last entry of its thread when a stream gave it. */
type KeptCard = { card: OpenCard; seq: number; since: number | null }

type Held = {
  machine: OpenMachine
  list: ThreadList
  cards: Map<string, KeptCard>
  stop: () => void
}

/**
 * The open cards, with the ones that no stream gives now. Only a few threads
 * have a stream of their own at a time, and none has one in the background.
 * A card stays while its thread waits, so it does not blink. An answer names
 * the id of its card, so an old card can approve nothing else.
 */
function keepCards(
  threads: ThreadListSnapshot,
  kept: Map<string, KeptCard>,
): ThreadListSnapshot {
  const openCards = new Map(threads.openCards)
  const waiting = new Set<string>()
  for (const { summary } of threads.threads) {
    if (summary.state !== "waiting") continue
    const { id, seq } = summary
    const since = summary.stateSince ?? null
    waiting.add(id)
    const card = threads.openCards.get(id)
    if (card !== undefined) kept.set(id, { card, seq, since })
    else {
      const old = kept.get(id)
      if (old === undefined) continue
      if (old.since === since) openCards.set(id, old.card)
      else kept.delete(id)
    }
  }
  for (const id of kept.keys()) if (!waiting.has(id)) kept.delete(id)
  return { ...threads, openCards }
}

export function appThreads(machines: Machines): AppThreads {
  const held = new Map<string, Held>()
  const listeners = new Set<() => void>()
  let cached: readonly MachineThreads[] | null = null
  let running: AbortController | null = null

  function changed() {
    cached = null
    for (const listener of listeners) listener()
  }

  function hold(machine: OpenMachine): Held {
    const { key, url, runner, fetch } = machine
    const list = createThreadList({
      sources: [
        {
          key,
          baseUrl: url,
          runner,
          seenPath: true,
          // The app cannot see if a machine answers over HTTP/2.
          tailCap: HTTP1_SHARED_TAIL_CAP,
        },
      ],
      // Each machine keeps the seen marks of its threads too (`seenPath`).
      storage: memoryStorage(),
      fetch,
    })
    const quiet = list.subscribe(changed)
    return {
      machine,
      list,
      cards: new Map(),
      stop() {
        quiet()
        // With no source, the list ends its streams.
        list.setSources([])
      },
    }
  }

  /** Makes the lists match the machines. A new pairing starts a new list. */
  function match() {
    const open = machines.open()
    let isSame = true
    for (const [key, one] of held) {
      if (open.includes(one.machine)) continue
      one.stop()
      held.delete(key)
      isSame = false
    }
    for (const machine of open) {
      if (held.has(machine.key)) continue
      const one = hold(machine)
      held.set(machine.key, one)
      if (running !== null) void one.list.start(running.signal)
      isSame = false
    }
    if (!isSame) changed()
  }
  match()
  machines.subscribe(match)

  return {
    snapshot() {
      cached ??= [...held].map(([key, { list, cards }]) => {
        const threads = keepCards(list.snapshot(), cards)
        return { key, source: threads.sources[0], threads }
      })
      return cached
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    of: (key) => held.get(key)?.list ?? null,
    follow() {
      if (running !== null) return
      running = new AbortController()
      for (const { list } of held.values()) void list.start(running.signal)
    },
    pause() {
      running?.abort()
      running = null
    },
    look(rows) {
      for (const [key, { list, cards }] of held) {
        const seqs = new Map(
          list
            .snapshot()
            .threads.map(({ summary }) => [summary.id, summary.seq]),
        )
        // A stream goes first to a card that is not here or not of now.
        const ids = rows.get(key) ?? []
        list.setInView(ids.filter((id) => cards.get(id)?.seq !== seqs.get(id)))
      }
    },
  }
}
