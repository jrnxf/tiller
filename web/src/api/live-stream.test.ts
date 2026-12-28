import { afterEach, jest, test } from "bun:test"

import { followLive } from "./live-stream"

import type { Fetch } from "@jrnxf/tiller/chat/client"

afterEach(() => {
  jest.useRealTimers()
})

async function until(check: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 5000; turn++) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error(`Never reached: ${what}`)
}

// The bug: after one dropped connection, such as a restart of the runner, the
// open Phone page never shows a change of the devices again.
test("the page follows the stream again after the runner restarts", async () => {
  jest.useFakeTimers()
  const bodies: ReadableStreamDefaultController<Uint8Array>[] = []
  const fetch: Fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          bodies.push(controller)
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  const devices = new TextEncoder().encode("event: devices\ndata: {}\n\n")

  const frames: string[] = []
  const stop = followLive({
    fetch,
    url: "/v1/devices/events",
    onFrame: (name) => frames.push(name),
  })
  await until(() => bodies.length === 1, "the first request")
  bodies[0]?.enqueue(devices)
  await until(() => frames.length === 1, "the first frame")

  // The runner restarts: the body fails, and the next try waits 1s.
  bodies[0]?.error(new TypeError("network error"))
  await until(() => jest.getTimerCount() === 1, "the wait")
  jest.advanceTimersByTime(1000)
  await until(() => bodies.length === 2, "the second request")
  bodies[1]?.enqueue(devices)
  await until(() => frames.length === 2, "the frame after the restart")
  stop()
})
