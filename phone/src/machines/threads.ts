// The threads of the app: one list for each machine. The lists stay apart,
// because two machines can have a thread with the same id, and one list keeps
// each id once. Home merges them, and a command goes to the list of its row.
//
// A list starts with the saved copy of its machine, so Home has its threads
// before a machine answers, and also when none does.
import {
  createThreadList,
  HTTP1_SHARED_TAIL_CAP,
  keepSavedThreads,
  memoryStorage,
  openCardOf,
  type OpenCard,
  type SavedDevice,
  type SourceState,
  type ThreadList,
  type ThreadListSnapshot,
} from "@jrnxf/tiller/chat/client"

import { readFacts } from "../new-thread/facts"
import { readsOf } from "./client"

import type { Machines, OpenMachine } from "./store"

/** What the app knows of the threads of one machine. */
export type MachineThreads = {
  /** The key of the machine (`machineKey`). */
  key: string
  source: SourceState | undefined
  threads: ThreadListSnapshot
  /** False while the first list and its open cards still come. */
  isReady: boolean
}

export type AppThreads = {
  /** Each machine that this phone can ask. The value is stable. */
  snapshot(): readonly MachineThreads[]
  subscribe(listener: () => void): () => void
  /**
   * True when each list has what this phone saved of it. Before that, an
   * empty list says nothing.
   */
  isRead(): boolean
  /**
   * When the machine was last in step: its last byte, or the time of the
   * saved copy. Null: this phone has nothing of it.
   */
  readAt(key: string): number | null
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

/** A thread that waits, whose card did not come yet. */
type Pending = { since: number | null; until: number }

/**
 * The longest time that a card or the first list is held back. Then the app
 * shows what it has: a thread that waits has at least "Open".
 */
const HOLD_BACK_MS = 1000

/** The first view of Home waits for these, and has no room for more cards. */
const SAVED_CARDS = 6

type Held = {
  machine: OpenMachine
  list: ThreadList
  /** What this phone saved of the machine is in the list. */
  isRead: () => boolean
  /** The time of the saved copy that the list started with. */
  savedAt: () => number | null
  cards: Map<string, KeptCard>
  pending: Map<string, Pending>
  stop: () => void
}

/**
 * The threads as the app shows them. A thread starts to wait some ms before
 * its card is here. Until then it shows as at work, which it was a moment
 * ago, so the card comes once and whole.
 */
function holdBack(
  threads: ThreadListSnapshot,
  pending: Map<string, Pending>,
  now: number,
): { threads: ThreadListSnapshot; isWhole: boolean; isNew: boolean } {
  const open = new Set<string>()
  const needsYou = new Set(threads.needsYou)
  let isWhole = true
  let isNew = false
  const shown = threads.threads.map((thread) => {
    const { summary } = thread
    const { id } = summary
    if (summary.state !== "waiting" || threads.openCards.has(id)) return thread
    open.add(id)
    const since = summary.stateSince ?? null
    let wait = pending.get(id)
    if (wait === undefined || wait.since !== since) {
      // A saved thread waited before now, so nothing is new about it.
      const isSaved = threads.sources[0]?.saved === true
      wait = { since, until: isSaved ? now : now + HOLD_BACK_MS }
      pending.set(id, wait)
      isNew = !isSaved || isNew
    }
    if (now >= wait.until) return thread
    isWhole = false
    needsYou.delete(id)
    const running = { ...summary, state: "running" as const, needsYou: false }
    return { ...thread, summary: running }
  })
  for (const id of pending.keys()) if (!open.has(id)) pending.delete(id)
  return {
    threads: isWhole ? threads : { ...threads, threads: shown, needsYou },
    isWhole,
    isNew,
  }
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
  // The cards of the saved copy come just before its rows.
  if (threads.sources[0]?.loaded === true) {
    for (const id of kept.keys()) if (!waiting.has(id)) kept.delete(id)
  }
  return { ...threads, openCards }
}

/** The saved list of a machine, with the open cards of its first threads. */
async function readSaved({ saved }: OpenMachine, cards: Map<string, KeptCard>) {
  const kept = await saved.readList()
  if (kept === null) return null
  // The newest one is first.
  const waiting = kept.rows
    .filter(({ state }) => state === "waiting")
    .slice(0, SAVED_CARDS)
  for (const { id, stateSince } of waiting) {
    const log = (await saved.read(id))?.log
    const card = log && openCardOf(log.entries)
    const seq = log?.entries.at(-1)?.seq
    if (card == null || seq === undefined) continue
    cards.set(id, { card, seq, since: stateSince ?? null })
  }
  return kept
}

export function appThreads(
  machines: Machines,
  device: SavedDevice,
): AppThreads {
  const held = new Map<string, Held>()
  const listeners = new Set<() => void>()
  let cached: readonly MachineThreads[] | null = null
  let running: AbortController | null = null
  let inView: ReadonlyMap<string, readonly string[]> = new Map()
  /** The first lists are on the screen, so nothing hides them again. */
  let isStarted = false
  let willAsk = false

  function changed() {
    cached = null
    for (const listener of listeners) listener()
    // A card that came frees its stream for the next thread. This waits,
    // because the list is still in the middle of its own change.
    if (willAsk) return
    willAsk = true
    queueMicrotask(() => {
      willAsk = false
      askCards()
    })
  }

  /**
   * Gives the few streams to the threads whose card is not here or not of
   * now: the ones in view first, then the others.
   */
  function askCards() {
    snapshot()
    for (const [key, { list, cards }] of held) {
      const missing = list
        .snapshot()
        .threads.flatMap(({ summary: { id, state, seq } }) =>
          state === "waiting" && cards.get(id)?.seq !== seq ? [id] : [],
        )
      const rows = inView.get(key) ?? []
      const first = missing.filter((id) => rows.includes(id))
      list.setInView(first.length > 0 ? first : missing)
    }
  }

  function snapshot(): readonly MachineThreads[] {
    if (cached !== null) return cached
    const now = Date.now()
    const all = [...held].map(([key, { list, cards, pending }]) => {
      const kept = keepCards(list.snapshot(), cards)
      const { threads, isWhole, isNew } = holdBack(kept, pending, now)
      if (isNew) setTimeout(changed, HOLD_BACK_MS + 1)
      const source = threads.sources[0]
      const isReady =
        source?.loaded === true
          ? isWhole
          : // The saved copy is a whole list, of an earlier time.
            source?.saved === true ||
            source?.connection === "retrying" ||
            source?.connection === "refused"
      return { key, source, threads, isReady }
    })
    if (all.length > 0 && all.every(({ isReady }) => isReady)) isStarted = true
    cached = isStarted ? all.map((one) => ({ ...one, isReady: true })) : all
    return cached
  }

  function hold(machine: OpenMachine): Held {
    const { key, url, runner, fetch, saved, outbox } = machine
    const cards = new Map<string, KeptCard>()
    let savedAt: number | null = null
    let isSeeded = false
    // One time, and now: a list that starts again has newer rows and cards.
    const seed = readSaved(machine, cards)
      .then((kept) => {
        savedAt = kept?.at ?? null
        return kept
      })
      .catch(() => null)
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
      seed: () => seed,
      onDeleted: (thread) => void saved.forget(thread),
    })
    let wasOpen = false
    const quiet = list.subscribe(() => {
      const isOpen = list.snapshot().sources[0]?.connection === "open"
      if (isOpen && !wasOpen) {
        // It answers again, so what waits for it goes now.
        outbox.wake()
        // A new thread needs them, also when the machine is off by then.
        void readFacts(machine)
      }
      wasOpen = isOpen
      changed()
    })
    void Promise.all([seed, outbox.ready.catch(() => undefined)]).then(() => {
      isSeeded = true
      changed()
    })
    const endKeep = keepSavedThreads({
      device,
      saved,
      threads: list,
      source: key,
      stream: (thread) => readsOf(machine).thread(thread),
    })
    return {
      machine,
      list,
      isRead: () =>
        isSeeded &&
        (savedAt === null ||
          list.snapshot().sources[0]?.loaded === true ||
          list.snapshot().sources[0]?.connection === "refused"),
      savedAt: () => savedAt,
      cards,
      pending: new Map(),
      stop() {
        quiet()
        endKeep()
        // With no source, the list ends its streams.
        list.setSources([])
      },
    }
  }

  function start({ list, machine }: Held, signal: AbortSignal) {
    void list.start(signal)
    machine.outbox.wake()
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
      if (running !== null) start(one, running.signal)
      isSame = false
    }
    if (!isSame) changed()
  }
  match()
  machines.subscribe(match)

  return {
    snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    isRead: () => [...held.values()].every((one) => one.isRead()),
    readAt(key) {
      const one = held.get(key)
      return one?.list.heardAt(key) ?? one?.savedAt() ?? null
    },
    of: (key) => held.get(key)?.list ?? null,
    follow() {
      if (running !== null) return
      running = new AbortController()
      // A machine that is slow to answer does not hide the others.
      if (!isStarted) {
        setTimeout(() => {
          isStarted = true
          changed()
        }, HOLD_BACK_MS)
      }
      for (const one of held.values()) start(one, running.signal)
    },
    pause() {
      running?.abort()
      running = null
    },
    look(rows) {
      inView = rows
      askCards()
    },
  }
}
