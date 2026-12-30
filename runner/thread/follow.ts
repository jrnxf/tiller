// The source of the event stream of one thread (runner issue 06, item 4):
// the entries after a cursor, then the live frames. The server on the Unix
// socket (runner/server) serves it.
//
// The store is synchronous and the host shows an entry to its readers in
// the same task as its commit. So a reader that subscribes and reads the
// store in one task sees each entry one time, with no gap.
import {
  rangeStart,
  type DeltaEvent,
  type Entry,
  type LogCursor,
  type OpenState,
  type ThreadState,
} from "@jrnxf/tiller/chat/protocol"

import type { Store } from "../store/store"
import type { HostFrame, ThreadHost } from "./host"

export type StreamFrame =
  /** The cursor is from another log: the reader starts from the beginning. */
  | { type: "reset" }
  /**
   * The first frame of a tail (thread protocol 5.13): the entries before
   * `before` stay out, and `turns` turns start among them.
   */
  | { type: "gap"; before: LogCursor; turns: number }
  | { type: "entry"; entry: Entry; cursor: LogCursor }
  | { type: "state"; state: ThreadState }
  | { type: "delta"; turn: string; delta: DeltaEvent }
  /**
   * What is open after the replay, for a reader that joins in the middle of
   * a step (protocol 5.4). It replaces the partial text and output.
   */
  | { type: "snapshot"; open: OpenState }
  /** The replay is complete: each frame after it is live. */
  | { type: "live" }
  /** The owner deleted the thread. The stream ends. */
  | { type: "gone" }

export type Follow = {
  frames: AsyncIterable<StreamFrame>
  /** Ends the stream and lets go of the host. */
  close(): void
}

/** A stream as the core holds it, so it can outlive a host. */
export type FollowSource = Follow & {
  /** Goes on from the next host of the thread, after a failed step. */
  rebind(next: ThreadHost): void
  /** Sends the state again, after a change that the host does not see. */
  restate(): void
  /** Ends the stream with `gone`: the thread left with no host to tell it. */
  gone(): void
}

/**
 * The stream of a thread: the state, the entries after the cursor (or the
 * whole log with no cursor), what is open when a step streams, the live
 * mark, then each live frame. Null for a thread that the store does not
 * hold. With `tail` and no cursor that the log holds, the entries start at
 * the turn `tail` turns before the last one, after a `gap` (thread protocol
 * 5.13). Each state goes through `view`, so the core can show a hold.
 */
export function follow(input: {
  store: Store
  host: ThreadHost
  cursor: LogCursor | null
  tail?: number | null
  view?: (state: ThreadState) => ThreadState
}): FollowSource | null {
  const { store, cursor } = input
  let host = input.host
  const tail = input.tail ?? null
  const view = input.view ?? ((state: ThreadState) => state)
  const pending: StreamFrame[] = []
  let wake: (() => void) | null = null
  let done = false

  function push(frame: StreamFrame) {
    if (done) return
    pending.push(frame)
    if (frame.type === "gone") done = true
    wake?.()
  }

  const head = store.head(host.thread)
  if (head === null) return null
  const { id } = head
  let last = 0
  const replay = cursor === null ? null : store.readAfter(host.thread, cursor)
  const start: StreamFrame[] = []
  let entries: Entry[]
  if (replay === null || replay.kind === "reset") {
    if (replay?.kind === "reset") start.push({ type: "reset" })
    // The whole log, or its tail. A reset sends the tail of the new log,
    // with its own gap.
    let from = 1
    if (tail !== null) {
      const found = store.turnStarts(host.thread, head.lastSeq + 1, tail + 1)
      from = rangeStart(found)
      if (from > 1) {
        start.push({
          type: "gap",
          before: { log: id, seq: from - 1 },
          turns: found.earlier,
        })
      }
    }
    const read = store.readAfter(host.thread, { log: id, seq: from - 1 })
    entries = read?.kind === "entries" ? read.entries : []
    last = from - 1
  } else {
    entries = replay.entries
    last = cursor?.seq ?? 0
  }
  start.push({ type: "state", state: view(host.state()) })
  for (const entry of entries) {
    start.push({ type: "entry", entry, cursor: { log: id, seq: entry.seq } })
    last = entry.seq
  }
  // Read in the same task as the log and the subscribe, so the next delta
  // goes on from this text.
  const open = host.open()
  if (open !== null) start.push({ type: "snapshot", open })
  start.push({ type: "live" })
  for (const frame of start) push(frame)

  const reader = (frame: HostFrame) => {
    if (frame.type === "state") {
      push({ type: "state", state: view(frame.state) })
      return
    }
    if (frame.type !== "entry") {
      push(frame)
      return
    }
    if (frame.entry.seq <= last) return
    last = frame.entry.seq
    push({
      type: "entry",
      entry: frame.entry,
      cursor: { log: id, seq: frame.entry.seq },
    })
  }
  let unsubscribe = host.subscribe(reader)

  function rebind(next: ThreadHost) {
    if (done) return
    unsubscribe()
    host = next
    const read = store.readAfter(host.thread, { log: id, seq: last })
    if (read === null) {
      push({ type: "gone" })
      return
    }
    if (read.kind === "reset") {
      // A new log: the client follows again from the start.
      close()
      return
    }
    push({ type: "state", state: view(host.state()) })
    for (const entry of read.entries) {
      push({ type: "entry", entry, cursor: { log: id, seq: entry.seq } })
      last = entry.seq
    }
    const open = host.open()
    if (open !== null) push({ type: "snapshot", open })
    unsubscribe = host.subscribe(reader)
  }

  function close() {
    done = true
    unsubscribe()
    wake?.()
  }

  async function* frames(): AsyncGenerator<StreamFrame> {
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

  return {
    frames: frames(),
    close,
    rebind,
    restate: () => push({ type: "state", state: view(host.state()) }),
    gone: () => push({ type: "gone" }),
  }
}
