// The read loop of a stream of the runner that sends no cursor: a `fetch` and
// its SSE body, as the thread list reads its streams. A body that ends or fails is
// read again after a wait that doubles from 1s up to 15s. The wait starts at
// 1s again once a request gives a message, so after a body that ends at once
// the wait still doubles. A caller reads its
// data again at the first message of each request.
import { sseMessages, type Fetch } from "@jrnxf/tiller/chat/client"

const firstRetryMs = 1000
const maxRetryMs = 15_000

/** Waits `ms`, or less when `signal` aborts. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

/**
 * Follows the stream at `url` until the cleanup runs. `onFrame` gets the name
 * and the data of each frame. Gives the cleanup.
 */
export function followLive(options: {
  fetch: Fetch
  url: string
  onFrame: (name: string, data: string) => void
}): () => void {
  const { fetch, url, onFrame } = options
  const controller = new AbortController()
  const { signal } = controller

  async function run(): Promise<void> {
    let delay = firstRetryMs
    while (!signal.aborted) {
      try {
        const response = await fetch(url, {
          headers: { accept: "text/event-stream" },
          cache: "no-store",
          signal,
        })
        if (response.ok && response.body !== null) {
          for await (const message of sseMessages(response.body)) {
            if (signal.aborted) return
            delay = firstRetryMs
            onFrame(message.event, message.data)
          }
        } else {
          await response.body?.cancel().catch(() => undefined)
        }
      } catch {
        // A network error or a cut body: the next try reads it again.
      }
      if (signal.aborted) return
      await wait(delay, signal)
      delay = Math.min(delay * 2, maxRetryMs)
    }
  }

  void run()
  return () => controller.abort()
}
