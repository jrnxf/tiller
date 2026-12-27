import { afterEach, expect, jest, test } from "bun:test"

import { keys } from "./keys"
import { liveChanges } from "./live-changes"
import { followLive } from "./live-stream"

import type { Fetch } from "@jrnxf/tiller/chat/client"
import type { QueryKey } from "@tanstack/react-query"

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

// The bug: after one dropped connection, such as a restart of the service,
// an open page never shows the changes of an automation again, and it misses
// the changes of the time that the stream was down.
test("the page follows the changes again after the service restarts, and reads what it missed", async () => {
  jest.useFakeTimers()
  const encoder = new TextEncoder()
  const bodies: ReadableStreamDefaultController<Uint8Array>[] = []
  const fetch: Fetch = async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodies.push(controller)
      },
    })
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    })
  }
  const frame = (type: string) =>
    encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type })}\n\n`)

  const read: QueryKey[] = []
  let frames = 0
  const oldAfter = liveChanges()
  const stop = followLive({
    fetch,
    url: "/api/events",
    onFrame: (name) => {
      frames += 1
      read.push(...oldAfter(name))
    },
  })

  await until(() => bodies.length === 1, "the first request")
  bodies[0]?.enqueue(frame("snapshot"))
  bodies[0]?.enqueue(frame("marks"))
  await until(() => frames === 2, "the first frames")
  // The page loaded its reads a moment ago: the first snapshot reads none.
  expect(read.splice(0)).toEqual([keys.repositoryMarks])

  // The service restarts: the body fails, and the next try waits 1s.
  bodies[0]?.error(new TypeError("network error"))
  await until(() => jest.getTimerCount() === 1, "the wait")
  jest.advanceTimersByTime(1000)
  await until(() => bodies.length === 2, "the second request")
  bodies[1]?.enqueue(frame("snapshot"))
  await until(() => frames === 3, "the second snapshot")
  expect(read.splice(0)).toEqual([keys.automations, keys.repositoryMarks])

  bodies[1]?.enqueue(frame("automations"))
  await until(() => frames === 4, "the change")
  expect(read).toEqual([keys.automations])
  stop()
})
