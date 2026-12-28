// The bounds of an event stream at the door (no server spec 5.1), as the hub
// has them: a keepalive each 15s, and an end for each reader that is gone but
// whose connection stays open. The socket has none of these, as only the
// processes of the owner reach it.

import { DOOR_KEEPALIVE_MS } from "../../shared/page/stream"

export const DOOR_STREAM = {
  /** The open streams of one device. */
  max: 32,
  keepaliveMs: DOOR_KEEPALIVE_MS,
  /**
   * A reader that takes no frame for this long loses its stream: its frames
   * wait in the memory of the runner.
   */
  stalledMs: 60_000,
  /**
   * A stream ends at its first quiet keepalive after this age, and the app
   * opens it again from its cursor. So a reader that never reads a quiet
   * stream holds no connection for good, and the credential is checked again.
   * A stream that is never quiet ends at twice the age.
   */
  ageMs: 10 * 60_000,
} as const

export type DoorStreamBounds = {
  keepaliveMs: number
  stalledMs: number
  ageMs: number
}

const KEEPALIVE = new TextEncoder().encode(": keepalive\n\n")

/**
 * The body of a stream under the bounds. `onEnd` runs one time, at whichever
 * end comes first. `close` ends the stream now.
 */
export function boundStream(
  body: ReadableStream<Uint8Array>,
  bounds: DoorStreamBounds,
  onEnd: () => void,
): { body: ReadableStream<Uint8Array>; close: () => void } {
  const reader = body.getReader()
  const opened = performance.now()
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  /** A pull waits for a frame: the reader took each frame before. */
  let waiting = false
  let lastTaken = opened
  let sent = false
  let ended = false

  function close(): void {
    if (ended) return
    ended = true
    clearInterval(timer)
    // The source lets go of the thread. A pull that waits then ends.
    reader.cancel().catch(() => undefined)
    try {
      controller?.close()
    } catch {
      // The reader cancelled the body already.
    }
    onEnd()
  }

  function tick(): void {
    const now = performance.now()
    const age = now - opened
    if (age >= 2 * bounds.ageMs) return close()
    if (!waiting) {
      if (now - lastTaken >= bounds.stalledMs) close()
      return
    }
    const quiet = !sent
    sent = false
    if (!quiet) return
    if (age >= bounds.ageMs) return close()
    controller?.enqueue(KEEPALIVE)
  }

  const timer = setInterval(tick, bounds.keepaliveMs)

  return {
    close,
    body: new ReadableStream<Uint8Array>({
      start(created) {
        controller = created
      },
      async pull(created) {
        waiting = true
        lastTaken = performance.now()
        const next = await reader.read().catch(() => null)
        waiting = false
        lastTaken = performance.now()
        if (ended) return
        if (next === null || next.done) return close()
        sent = true
        created.enqueue(next.value)
      },
      cancel: close,
    }),
  }
}
