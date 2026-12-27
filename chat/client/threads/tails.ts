// The tail streams of the threads that wait (desktop shell spec 5.10, issue
// 07): for each thread in the state `waiting`, the shared core reads
// `GET /v1/threads/:thread/events?tail=0`, the last turn, and takes its open
// card from it. The filter and the full list both draw part 3 from it, so a
// row answers an approval in place.
//
// At most 5 thread streams are open at once for each source, the stream of
// the open thread included: a browser opens 6 connections to one origin over
// HTTP/1.1, and the list stream takes one. A source can set a lower cap, as
// the hub of a browser page does when its origin shares those 6 with the
// streams of the host API. A row in view comes first, then
// the newest last entry. No DOM: the web layer passes the ids of the rows in
// view.
import {
  COMMANDS_HEADER,
  COMMANDS_ON_CHANGE,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "../../protocol"
import { seqOf, turnOf } from "../entry-frame"
import { openCardOf, type OpenCard, type OpenCardEntry } from "../open-card"
import { sleep } from "../sleep"
import { sseMessages } from "./sse"
import { sourceUrl, type Fetch } from "./wire"

/** The most thread streams of one source, the open thread included. */
export const TAIL_CAP = 5

/**
 * The cap of the hub of a browser page over HTTP/1.1: the hub list stream,
 * the host event stream (`/api/events`) and the stream of a run page share
 * the 6 connections of the origin, so 2 thread streams leave one for reads.
 */
export const HTTP1_SHARED_TAIL_CAP = 2

/** A thread that can get a tail stream, as the list knows it. */
export type TailCandidate = {
  id: string
  /** The key of its source. */
  source: string
  state: string
  /** The time of its last entry, in ms, or null. */
  lastAt: number | null
  seq: number
}

/**
 * The threads that get a tail stream: for each source, the threads in the
 * state `waiting`, the rows in view first, then the newest last entry, up
 * to the cap of the source. The open thread has a stream of its own (the
 * thread view), so it takes one place of its source and gets no tail stream.
 */
export function planTails(input: {
  threads: readonly TailCandidate[]
  /**
   * The thread that the page follows, with its source, or null. It counts
   * when the list hides it too (archived, ended): its page stream is open.
   * A source of null is one that the list does not know (the default list
   * leaves out archived threads): the thread takes a place in each source.
   */
  open: { id: string; source: string | null } | null
  /** The ids of the rows in view. */
  inView: ReadonlySet<string>
  /** The cap of each source, by its key. Else `cap`. */
  caps?: ReadonlyMap<string, number>
  /** The cap of a source with none in `caps`. */
  cap?: number
}): Set<string> {
  const fallback = input.cap ?? TAIL_CAP
  const bySource = new Map<string, TailCandidate[]>()
  for (const thread of input.threads) {
    const list = bySource.get(thread.source) ?? []
    list.push(thread)
    bySource.set(thread.source, list)
  }
  const plan = new Set<string>()
  const open = input.open
  for (const [source, threads] of bySource) {
    const opens =
      open !== null && (open.source === null || open.source === source)
    const cap = input.caps?.get(source) ?? fallback
    const room = cap - (opens ? 1 : 0)
    const waiting = threads
      .filter((thread) => thread.state === "waiting")
      .filter((thread) => thread.id !== open?.id)
      .toSorted((a, b) => {
        const view =
          Number(input.inView.has(b.id)) - Number(input.inView.has(a.id))
        if (view !== 0) return view
        const at = (b.lastAt ?? 0) - (a.lastAt ?? 0)
        if (at !== 0) return at
        return b.seq - a.seq || a.id.localeCompare(b.id)
      })
    for (const thread of waiting.slice(0, Math.max(0, room))) {
      plan.add(thread.id)
    }
  }
  return plan
}

/** The entry types that open or close a card: the stream keeps only these. */
const CARD_TYPES = new Set([
  "approval",
  "approval.update",
  "question",
  "question.update",
])

/**
 * One entry of a thread stream, from its SSE message, or null. It reads the
 * seq and the turn as the log of a thread page does (`thread-log.ts`).
 */
function entryOf(data: unknown, cursor: string | null): OpenCardEntry | null {
  if (typeof data !== "object" || data === null) return null
  const record = data as Record<string, unknown>
  if (typeof record.type !== "string" || !CARD_TYPES.has(record.type)) {
    return null
  }
  const seq = seqOf(record, cursor)
  if (seq === null) return null
  return {
    seq,
    turn: turnOf(record),
    event: record as unknown as OpenCardEntry["event"],
  }
}

const FIRST_RETRY_MS = 1000
const MAX_RETRY_MS = 5000

/**
 * The open card of a thread from its tail stream, until `signal` aborts. A
 * source with no tail read answers `tail=0` with the whole log (protocol
 * question 7.3), so the read sends no cursor and works on both. Each read
 * gives the card at `live`, and again at each entry after it. A stream that
 * ends is read again from the start.
 */
export async function followTail(options: {
  fetch: Fetch
  base: string
  thread: string
  signal: AbortSignal
  onCard: (card: OpenCard | null) => void
}): Promise<void> {
  const { fetch, base, thread, signal, onCard } = options
  const url = sourceUrl(
    base,
    `/v1/threads/${encodeURIComponent(thread)}/events?tail=0`,
  )
  let delay = FIRST_RETRY_MS
  while (!signal.aborted) {
    try {
      const response = await fetch(url, {
        headers: {
          [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
          accept: "text/event-stream",
          // The card needs no slash commands, so the list comes once.
          [COMMANDS_HEADER]: COMMANDS_ON_CHANGE,
        },
        cache: "no-store",
        signal,
      })
      if (!response.ok || response.body === null) {
        await response.body?.cancel().catch(() => undefined)
        // A 4xx does not change soon: the row keeps the summary, and the
        // stream tries again at the slowest pace, so it does not hold its
        // place in the cap with no stream for ever.
        if (response.status >= 400 && response.status < 500) {
          delay = MAX_RETRY_MS
        }
      } else {
        let entries: OpenCardEntry[] = []
        let live = false
        for await (const message of sseMessages(response.body)) {
          if (signal.aborted) return
          if (message.event === "reset") {
            entries = []
            live = false
            continue
          }
          if (message.event === "live") {
            live = true
            delay = FIRST_RETRY_MS
            onCard(openCardOf(entries))
            continue
          }
          // The event name is the type of the entry (protocol 5.4): most
          // entries open or close no card, and need no parse.
          if (!CARD_TYPES.has(message.event)) continue
          let data: unknown
          try {
            data = JSON.parse(message.data)
          } catch {
            continue
          }
          const entry = entryOf(data, message.id)
          if (entry === null) continue
          entries.push(entry)
          if (live) onCard(openCardOf(entries))
        }
      }
    } catch {
      if (signal.aborted) return
    }
    await sleep(delay, signal)
    delay = Math.min(delay * 2, MAX_RETRY_MS)
  }
}

/** Where a tail stream reads: the base URL of the source of its thread. */
export type TailTarget = { id: string; base: string }

export type TailStreams = {
  /** Opens the stream of each target, and closes each other one. */
  sync(targets: readonly TailTarget[]): void
  /** The open card of each thread with a tail stream that reached `live`. */
  cards(): ReadonlyMap<string, OpenCard>
  /** Closes each stream. */
  stop(): void
}

/** The tail streams of one list. `onChange` runs when a card changes. */
export function createTailStreams(options: {
  fetch: Fetch
  onChange: () => void
}): TailStreams {
  const open = new Map<string, AbortController>()
  const cards = new Map<string, OpenCard>()

  function close(id: string) {
    open.get(id)?.abort()
    open.delete(id)
    if (cards.delete(id)) options.onChange()
  }

  return {
    sync(targets) {
      const wanted = new Map(targets.map((target) => [target.id, target]))
      for (const id of open.keys()) {
        if (!wanted.has(id)) close(id)
      }
      for (const target of wanted.values()) {
        if (open.has(target.id)) continue
        const controller = new AbortController()
        open.set(target.id, controller)
        void followTail({
          fetch: options.fetch,
          base: target.base,
          thread: target.id,
          signal: controller.signal,
          onCard(card) {
            if (controller.signal.aborted) return
            const had = cards.get(target.id) ?? null
            if (had?.id === card?.id && had?.kind === card?.kind) return
            if (card === null) cards.delete(target.id)
            else cards.set(target.id, card)
            options.onChange()
          },
        })
      }
    },
    cards: () => cards,
    stop() {
      for (const id of open.keys()) close(id)
    },
  }
}
