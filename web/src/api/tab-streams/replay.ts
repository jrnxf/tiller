// The replay caches of the stream hub: what a shared stream has said, so an
// asker that joins late gets the state of now, in frames that its reader
// already handles.
// - live (`/api/events`): the `snapshot` that opened the request. A late
//   asker gets it, so it takes the next one as the sign that the stream was
//   down.
// - list (`/v1/threads/events`): the last `thread` message of each thread
//   and the cursor, as `chat/client/threads/list-stream.ts` keeps them. A
//   replay goes to a side list until `live`. A late asker with the cursor of
//   the cache gets nothing. Any other gets `reset`, each thread, then `live`.
// - log (`/v1/threads/:id/events?tail=0`): each message since the last
//   `reset`, up to `LOG_CAP`. A late asker gets `reset`, then the log.
import type { SseMessage } from "@jrnxf/tiller/chat/client"

import type { StreamKind } from "./routes"

/** The messages of a log cache. Past this, a late asker gets its own request. */
export const LOG_CAP = 2000

export type ReplayCache = {
  /** The cursor that a new request of the hub sends, or null. */
  readonly cursor: string | null
  /** False when a late asker can not catch up from the cache. */
  readonly whole: boolean
  /** A new request starts, from `cursor`. */
  connect(): void
  /** Takes one message of the request. */
  take(message: SseMessage): void
  /** What an asker that joins now gets first, by the cursor that it sent. */
  catchUp(cursor: string | null): SseMessage[]
}

const reset: SseMessage = { event: "reset", id: null, data: '{"type":"reset"}' }

function liveCache(): ReplayCache {
  let snapshot: SseMessage | null = null
  return {
    cursor: null,
    whole: true,
    connect() {
      snapshot = null
    },
    take(message) {
      if (message.event === "snapshot") snapshot = message
    },
    catchUp: () => (snapshot === null ? [] : [snapshot]),
  }
}

/** The thread id of a `thread` or `thread.gone` message, or null. */
function threadOf(message: SseMessage): string | null {
  let data: unknown
  try {
    data = JSON.parse(message.data)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null) return null
  if (message.event === "thread.gone") {
    return "thread" in data && typeof data.thread === "string"
      ? data.thread
      : null
  }
  if (
    "summary" in data &&
    typeof data.summary === "object" &&
    data.summary !== null &&
    "id" in data.summary &&
    typeof data.summary.id === "string"
  ) {
    return data.summary.id
  }
  return null
}

/** A `live` with the version of the automations that a message names. */
function liveOf({ data }: SseMessage): SseMessage {
  let version: unknown
  try {
    version = (JSON.parse(data) as { automations?: unknown }).automations
  } catch {
    // With no version, the reader reads the automations again.
  }
  return {
    event: "live",
    id: null,
    data: JSON.stringify({ type: "live", automations: version }),
  }
}

type ListReplay = {
  rows: Map<string, SseMessage>
  cursor: string | null
  /** Each message of the replay, for an asker that joins before `live`. */
  messages: SseMessage[]
}

function freshReplay(): ListReplay {
  return { rows: new Map(), cursor: null, messages: [] }
}

function listCache(): ReplayCache {
  let rows = new Map<string, SseMessage>()
  let cursor: string | null = null
  let replay: ListReplay | null = null
  /** The `live` for a late asker, with the last version of the automations. */
  let live: SseMessage = { event: "live", id: null, data: '{"type":"live"}' }

  function mark(id: string | null) {
    if (id === null) return
    if (replay === null) cursor = id
    else replay.cursor = id
  }

  return {
    get cursor() {
      return cursor
    },
    whole: true,
    connect() {
      replay = cursor === null ? freshReplay() : null
    },
    take(message) {
      switch (message.event) {
        case "thread": {
          const thread = threadOf(message)
          if (thread === null) return
          ;(replay?.rows ?? rows).set(thread, message)
          replay?.messages.push(message)
          mark(message.id)
          return
        }
        case "thread.gone": {
          const thread = threadOf(message)
          if (thread === null) return
          ;(replay?.rows ?? rows).delete(thread)
          replay?.messages.push(message)
          mark(message.id)
          return
        }
        case "reset":
          cursor = null
          replay = freshReplay()
          return
        case "automations":
          live = liveOf(message)
          return
        case "live":
          live = liveOf(message)
          if (replay !== null) {
            rows = replay.rows
            cursor = replay.cursor
            replay = null
          }
          return
      }
    },
    catchUp(asked) {
      if (replay !== null) return [reset, ...replay.messages]
      if (asked !== null && asked === cursor) return []
      // Each row carries the cursor of the list, so the reader resumes
      // from it after `live`.
      const each = [...rows.values()].map((row) => ({ ...row, id: cursor }))
      return [reset, ...each, live]
    },
  }
}

function logCache(): ReplayCache {
  let messages: SseMessage[] = []
  let over = false
  return {
    cursor: null,
    get whole() {
      return !over
    },
    connect() {
      messages = []
      over = false
    },
    take(message) {
      if (message.event === "reset") {
        messages = []
        over = false
        return
      }
      if (over) return
      messages.push(message)
      if (messages.length > LOG_CAP) {
        messages = []
        over = true
      }
    },
    catchUp() {
      return [reset, ...messages]
    },
  }
}

export function replayCache(kind: StreamKind): ReplayCache {
  switch (kind) {
    case "live":
      return liveCache()
    case "list":
      return listCache()
    case "log":
      return logCache()
  }
}
