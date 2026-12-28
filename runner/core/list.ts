// The list of threads of a runner (protocol 5.8): the summary of each
// thread, and the stream of the summaries that change, with a cursor of its
// own. The list lives in memory. Each change gets the next number, and the
// cursor is the id of this start of the runner and that number. A reader
// that comes back to the same start gets the changes after its number. A
// reader with a cursor of another start gets a `reset` and the whole list.
// The archived filter (protocol 5.21) picks the threads of a list from
// nothing. After a cursor, each change goes out, archived or not, and the
// reader drops a summary that does not match its filter: the list keeps
// only the last change of each thread, so an archive change can be gone.
import {
  matchesArchived,
  type ArchivedFilter,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

export type ListFrame =
  /** The cursor is from another start: the reader drops its list. */
  | { type: "reset" }
  | { type: "thread"; cursor: string; summary: ThreadSummary }
  /** The owner deleted the thread. */
  | { type: "gone"; cursor: string; thread: string }
  /**
   * The list is complete: each frame after it is live. `automations` is the
   * version of the automations, so a reader knows whether a read before this
   * stream is still good.
   */
  | { type: "live"; automations: string }
  /** The info of `GET /v1/info` changed: the reader reads it again. */
  | { type: "info" }
  /** An automation, its history or the settings changed: read them again. */
  | { type: "automations"; automations: string }

export type ListFollow = {
  frames: AsyncIterable<ListFrame>
  /** Ends the stream. */
  close(): void
}

export type ThreadList = {
  /** Sets the summary of a thread, or null for a deleted thread. */
  set(thread: string, summary: ThreadSummary | null): void
  /**
   * Each summary, the newest last entry first: only those that match the
   * filter, or each one with no filter.
   */
  summaries(filter?: ArchivedFilter): ThreadSummary[]
  /** The summary of one thread, or null for a thread that the list lacks. */
  summary(thread: string): ThreadSummary | null
  /**
   * The list after a cursor, then each change. From no cursor (or a
   * `reset`), only the threads that match the filter, or each one with no
   * filter. After a cursor, each change.
   */
  follow(cursor: string | null, filter?: ArchivedFilter): ListFollow
  /**
   * Tells each live reader that the info changed. It is not a change of
   * the list: a reader that comes later reads the info first.
   */
  info(): void
  /**
   * Tells each live reader that the automations changed. A reader that comes
   * later sees it in the version of its `live`.
   */
  automations(): void
  /**
   * The version of the automations: the id of this start, and the count of
   * their changes. A read that takes it first holds each change up to it.
   */
  automationsVersion(): string
}

type Change = { n: number; summary: ThreadSummary | null; text: string }

export function makeThreadList(): ThreadList {
  const start = crypto.randomUUID()
  const changes = new Map<string, Change>()
  const readers = new Set<(frame: ListFrame) => void>()
  let last = 0
  let automationChanges = 0

  const cursorOf = (n: number) => `${start}:${n}`

  function frameOf(thread: string, change: Change): ListFrame {
    const cursor = cursorOf(change.n)
    return change.summary === null
      ? { type: "gone", cursor, thread }
      : { type: "thread", cursor, summary: change.summary }
  }

  /** The number of a cursor of this start, or null. */
  function parse(cursor: string): number | null {
    const colon = cursor.lastIndexOf(":")
    if (cursor.slice(0, colon) !== start) return null
    const text = cursor.slice(colon + 1)
    if (!/^(0|[1-9]\d*)$/.test(text)) return null
    const n = Number(text)
    return n <= last ? n : null
  }

  return {
    set(thread, summary) {
      const text = summary === null ? "" : JSON.stringify(summary)
      const before = changes.get(thread)
      if (before === undefined && summary === null) return
      if (before !== undefined && before.text === text) return
      last += 1
      const change = { n: last, summary, text }
      changes.set(thread, change)
      const frame = frameOf(thread, change)
      for (const reader of readers) reader(frame)
    },
    info() {
      for (const reader of readers) reader({ type: "info" })
    },
    automations() {
      automationChanges += 1
      const frame = {
        type: "automations",
        automations: cursorOf(automationChanges),
      } as const
      for (const reader of readers) reader(frame)
    },
    automationsVersion: () => cursorOf(automationChanges),
    summaries(filter) {
      const list: ThreadSummary[] = []
      for (const { summary } of changes.values()) {
        if (summary === null) continue
        if (filter !== undefined && !matchesArchived(summary, filter)) continue
        list.push(summary)
      }
      return list.toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    },
    summary(thread) {
      return changes.get(thread)?.summary ?? null
    },
    follow(cursor, filter) {
      const after = cursor === null ? null : parse(cursor)
      const pending: ListFrame[] = []
      if (cursor !== null && after === null) pending.push({ type: "reset" })
      const sorted = [...changes.entries()].toSorted(
        ([, a], [, b]) => a.n - b.n,
      )
      for (const [thread, change] of sorted) {
        if (after === null) {
          // A reader from nothing needs no word of a thread that is gone,
          // nor of one out of its filter.
          if (change.summary === null) continue
          if (
            filter !== undefined &&
            !matchesArchived(change.summary, filter)
          ) {
            continue
          }
        } else if (change.n <= after) continue
        pending.push(frameOf(thread, change))
      }
      pending.push({
        type: "live",
        automations: cursorOf(automationChanges),
      })

      let wake: (() => void) | null = null
      let done = false
      const reader = (frame: ListFrame) => {
        if (done) return
        // One read covers each change before it.
        if (
          frame.type === "automations" &&
          pending.at(-1)?.type === "automations"
        ) {
          pending.pop()
        }
        pending.push(frame)
        wake?.()
      }
      readers.add(reader)

      function close() {
        done = true
        readers.delete(reader)
        wake?.()
      }

      async function* frames(): AsyncGenerator<ListFrame> {
        try {
          while (true) {
            const frame = pending.shift()
            if (frame !== undefined) {
              yield frame
              continue
            }
            if (done) return
            await new Promise<void>((resolve) => {
              wake = resolve
            })
            wake = null
          }
        } finally {
          close()
        }
      }

      return { frames: frames(), close }
    },
  }
}
