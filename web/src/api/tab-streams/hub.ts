// The stream hub: one request for each shared stream (./routes), and a body
// of its own for each asker. Pure code with no DOM and no React, so the same
// hub can run in a worker for each tab of a browser.
// - The hub has no retry policy. When the request ends or fails, each body
//   ends or fails, and the read loop of each asker asks again. The first ask
//   opens the next request, and the others join it.
// - A refusal reaches each waiting asker with its status, its body text and
//   its Retry-After, and drops the replay cache and the cursor of its key: a
//   tab must not get the state of a sign-in that the service refused.
// - An asker that joins an open request first gets the catch-up of the
//   replay cache (./replay), then each new message.
// - The request closes `CLOSE_REQUEST_MS` after its last asker leaves, so
//   it frees its connection within `CLOSE_REQUEST_MS`. The cache and the
//   cursor stay until `CLOSE_AFTER_MS`, so an asker that comes back in that
//   time gets the catch-up of the list, and the next request resumes from
//   the cursor.
import {
  sseMessages,
  type Fetch,
  type SseMessage,
} from "@jrnxf/tiller/chat/client"

import { replayCache, type ReplayCache } from "./replay"
import { routeOf, type StreamRoute } from "./routes"

/**
 * How long a key keeps its request with no asker: long enough for the
 * StrictMode remount of a hook to join it again.
 */
export const CLOSE_REQUEST_MS = 100

/** How long a key keeps its cache and its cursor with no asker. */
export const CLOSE_AFTER_MS = 5000

type Asker = {
  /** The `Last-Event-ID` that the asker sent. */
  cursor: string | null
  /** Null until the request of the key is open. */
  body: ReadableStreamDefaultController<Uint8Array> | null
  resolve: (response: Response) => void
  reject: (reason: unknown) => void
  forget: () => void
}

type Entry = {
  route: StreamRoute
  /** The headers of the first ask, less its cursor. */
  headers: Headers
  cache: ReplayCache
  request: AbortController | null
  open: boolean
  askers: Set<Asker>
  timer: ReturnType<typeof setTimeout> | undefined
}

export type StreamHub = { fetch: Fetch }

const encoder = new TextEncoder()

/** One message in the SSE format, as `sseMessages` reads it back. */
export function encodeMessage(message: SseMessage): Uint8Array {
  let text = message.event === "message" ? "" : `event: ${message.event}\n`
  if (message.id !== null) text += `id: ${message.id}\n`
  for (const line of message.data.split("\n")) text += `data: ${line}\n`
  return encoder.encode(`${text}\n`)
}

/** A part of the request came. It keeps the same sign as the door sends. */
const HEARD = encoder.encode(": keepalive\n\n")

const streamHeaders = {
  "content-type": "text/event-stream",
  "cache-control": "no-store",
}

/** The headers of a refusal that its reader reads. */
const refusalHeaders = ["content-type", "retry-after"]

/**
 * A hub for a page at `origin`. `network` sends each request: the shared
 * ones, and each request that the hub does not share.
 */
export function createStreamHub(options: {
  fetch: Fetch
  origin: string
}): StreamHub {
  const network = options.fetch
  const entries = new Map<string, Entry>()

  function drop(entry: Entry) {
    clearTimeout(entry.timer)
    const request = entry.request
    entry.request = null
    entry.open = false
    if (entries.get(entry.route.key) === entry) entries.delete(entry.route.key)
    request?.abort()
  }

  // With no asker, the key closes its request soon, and drops its cache and
  // its cursor later. A new asker clears whichever timer waits.
  function linger(entry: Entry) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      if (entry.askers.size > 0) return
      const request = entry.request
      entry.request = null
      entry.open = false
      request?.abort()
      entry.timer = setTimeout(() => {
        if (entry.askers.size === 0) drop(entry)
      }, CLOSE_AFTER_MS - CLOSE_REQUEST_MS)
    }, CLOSE_REQUEST_MS)
  }

  function leave(entry: Entry, asker: Asker, reason: unknown) {
    if (!entry.askers.delete(asker)) return
    asker.forget()
    if (asker.body === null) asker.reject(reason)
    else if (reason !== undefined) {
      try {
        asker.body.error(reason)
      } catch {
        // The body was already closed.
      }
    }
    if (entry.askers.size === 0) linger(entry)
  }

  function attach(entry: Entry, asker: Asker) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        asker.body = controller
        for (const message of entry.cache.catchUp(asker.cursor)) {
          controller.enqueue(encodeMessage(message))
        }
      },
      cancel() {
        leave(entry, asker, undefined)
      },
    })
    asker.resolve(new Response(body, { status: 200, headers: streamHeaders }))
  }

  // The request ended (`error` undefined) or failed: each body ends with it.
  function finish(entry: Entry, error: unknown) {
    const askers = [...entry.askers]
    entry.askers.clear()
    entry.request = null
    entry.open = false
    for (const asker of askers) {
      asker.forget()
      if (asker.body === null) {
        asker.reject(error ?? new TypeError("The stream ended."))
        continue
      }
      try {
        if (error === undefined) asker.body.close()
        else asker.body.error(error)
      } catch {
        // The asker cancelled its body.
      }
    }
    linger(entry)
  }

  function refuse(entry: Entry, response: Response, text: string) {
    const askers = [...entry.askers]
    entry.askers.clear()
    drop(entry)
    const headers = new Headers()
    for (const name of refusalHeaders) {
      const value = response.headers.get(name)
      if (value !== null) headers.set(name, value)
    }
    for (const asker of askers) {
      asker.forget()
      asker.resolve(
        new Response(text === "" ? null : text, {
          status: response.status,
          statusText: response.statusText,
          headers,
        }),
      )
    }
  }

  async function run(entry: Entry, request: AbortController, headers: Headers) {
    const current = () => entry.request === request
    let response: Response
    try {
      response = await network(entry.route.url, {
        headers,
        cache: "no-store",
        signal: request.signal,
      })
    } catch (error) {
      if (current()) finish(entry, error)
      return
    }
    if (!current()) {
      await response.body?.cancel().catch(() => undefined)
      return
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "")
      if (current()) refuse(entry, response, text)
      return
    }
    entry.open = true
    for (const asker of entry.askers) {
      if (asker.body === null) attach(entry, asker)
    }
    try {
      if (response.body !== null) {
        // A keepalive is no message, and each asker must still see it.
        const heard = () => {
          if (!current()) return
          for (const asker of entry.askers) asker.body?.enqueue(HEARD)
        }
        for await (const message of sseMessages(response.body, heard)) {
          if (!current()) return
          entry.cache.take(message)
          const bytes = encodeMessage(message)
          for (const asker of entry.askers) asker.body?.enqueue(bytes)
        }
      }
      if (current()) finish(entry, undefined)
    } catch (error) {
      if (current()) finish(entry, error)
    }
  }

  function start(entry: Entry) {
    const request = new AbortController()
    entry.request = request
    entry.open = false
    const headers = new Headers(entry.headers)
    const cursor = entry.cache.cursor
    if (cursor !== null) headers.set("last-event-id", cursor)
    entry.cache.connect()
    void run(entry, request, headers)
  }

  function entryOf(route: StreamRoute, init: RequestInit | undefined): Entry {
    const known = entries.get(route.key)
    if (known !== undefined) return known
    const headers = new Headers(init?.headers)
    headers.delete("last-event-id")
    const entry: Entry = {
      route,
      headers,
      cache: replayCache(route.kind),
      request: null,
      open: false,
      askers: new Set(),
      timer: undefined,
    }
    entries.set(route.key, entry)
    return entry
  }

  const fetch: Fetch = (input, init) => {
    const route = routeOf(options.origin, input, init?.method)
    if (route === null) return network(input, init)
    const known = entries.get(route.key)
    // A log over the cap of its cache: a late asker reads on its own.
    if (known?.open === true && !known.cache.whole) return network(input, init)
    const signal = init?.signal ?? null
    if (signal?.aborted === true) return Promise.reject(signal.reason)
    const entry = entryOf(route, init)
    clearTimeout(entry.timer)
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => leave(entry, asker, signal?.reason)
      const asker: Asker = {
        cursor: new Headers(init?.headers).get("last-event-id"),
        body: null,
        resolve,
        reject,
        forget: () => signal?.removeEventListener("abort", onAbort),
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      entry.askers.add(asker)
      if (entry.request === null) start(entry)
      else if (entry.open) attach(entry, asker)
    })
  }

  return { fetch }
}
