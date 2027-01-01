// The `fetch` of the event streams from the door of a runner. A machine that
// loses its power or its network closes no connection, and a browser can keep
// such a connection as open for many minutes. The door sends a keepalive on a
// quiet stream, so a stream with no byte for `DOOR_SILENT_MS` is lost: it then
// fails, and its reader opens it again from its cursor.
//
// Only silence ends a stream. A slow machine that sends any byte in that time
// keeps it, and each entry that came moves the cursor, so the next request
// starts later and the reader does not read the same part again and again.
import { DOOR_SILENT_MS } from "../page/stream"

import type { Fetch } from "@jrnxf/tiller/chat/client"

/**
 * How often a stream looks at its last byte. It compares times and does not
 * wait with one long timer, because a timer stands still while a phone sleeps.
 */
const LOOK_MS = 5_000

/** Makes the answer of a stream again, with a body that ends when silent. */
export type WithBody = (
  response: Response,
  body: ReadableStream<Uint8Array>,
) => Response

const plainAnswer: WithBody = (response, body) =>
  new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })

/**
 * The `fetch` of a door over the `fetch` of the platform. The phone gives its
 * own `withBody`: the `Response` of React Native takes no stream.
 */
export const makeDoorFetch =
  (fetch: Fetch, withBody: WithBody = plainAnswer): Fetch =>
  async (input, init) => {
    const accept = new Headers(init?.headers).get("accept")
    if (accept !== "text/event-stream") return fetch(input, init)

    const request = new AbortController()
    const outer = init?.signal ?? null
    let look: ReturnType<typeof setInterval> | undefined
    const end = () => {
      clearInterval(look)
      outer?.removeEventListener("abort", stop)
    }
    const stop = () => {
      end()
      request.abort(outer?.reason)
    }

    let heardAt = Date.now()
    /** The page waits for a byte. A page that does not read hears nothing. */
    let waits = true
    /** Ends the stream when it was silent for too long. */
    const check = () => {
      if (!waits || Date.now() - heardAt < DOOR_SILENT_MS) return
      end()
      request.abort(new TypeError("The machine is silent."))
    }
    look = setInterval(check, LOOK_MS)
    if (outer?.aborted === true) stop()
    outer?.addEventListener("abort", stop, { once: true })

    let response: Response
    try {
      response = await fetch(input, { ...init, signal: request.signal })
    } catch (error) {
      end()
      throw error
    }
    if (!response.ok || response.body === null) {
      end()
      return response
    }
    waits = false
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          waits = true
          heardAt = Date.now()
          const part = await reader.read()
          // A page that slept can first read what came before the sleep. That
          // part says nothing about now, so a new stream must tell.
          check()
          request.signal.throwIfAborted()
          waits = false
          if (!part.done) return controller.enqueue(part.value)
          end()
          controller.close()
        } catch (error) {
          end()
          controller.error(error)
        }
      },
      cancel(reason) {
        end()
        return reader.cancel(reason)
      },
    })
    return withBody(response, body)
  }
