// Bug: a client that stops reading holds its socket on the service for good
// after its chat stream closed, so many quiet clients use up the sockets of
// the service. A stream turns the idle timeout of its socket off, and each
// way that it closes must turn the timeout back on. A live, quiet stream must
// keep it off. PR 703 fixed the same leak in the hub.

import { expect, test } from "bun:test"

import { CLOSED_IDLE_SECONDS, type SseStream, sseResponse } from "./sse"

function opened(open: (stream: SseStream) => Promise<void> = quiet) {
  const calls: number[] = []
  const abort = new AbortController()
  const request = new Request("http://service.test/api/runs/a/events", {
    signal: abort.signal,
  })
  const server = {
    timeout(seen: Request, seconds: number) {
      expect(seen).toBe(request)
      calls.push(seconds)
    },
  }
  let stream: SseStream | null = null
  let ended = () => {}
  const closed = new Promise<void>((resolve) => {
    ended = resolve
  })
  const response = sseResponse(
    request,
    { server, keepaliveMs: 60_000, onError: () => {} },
    (created) => {
      stream = created
      created.onClose(ended)
      return open(created)
    },
  )
  const { body } = response
  function route(): SseStream {
    if (stream === null) throw new Error("open did not run")
    return stream
  }
  return { calls, abort, body, closed, route }
}

// A route with nothing to send: the stream ends only when it closes.
async function quiet(): Promise<void> {}

test("a live, quiet stream keeps the idle timeout off", async () => {
  const live = opened()
  const reader = live.body?.getReader()
  const first = await reader?.read()
  expect(new TextDecoder().decode(first?.value)).toBe(": open\n\n")
  expect(live.calls).toEqual([0])
  live.route().close()
  await live.closed
})

test("each way a stream closes turns the idle timeout back on", async () => {
  // The route ends it (the run ended, or a credential was removed).
  const routed = opened()
  routed.route().close()
  await routed.closed
  expect(routed.calls).toEqual([0, CLOSED_IDLE_SECONDS])

  // The client goes away.
  const aborted = opened()
  aborted.abort.abort()
  await aborted.closed
  expect(aborted.calls).toEqual([0, CLOSED_IDLE_SECONDS])

  // The reader cancels the body.
  const cancelled = opened()
  await cancelled.body?.cancel()
  await cancelled.closed
  expect(cancelled.calls).toEqual([0, CLOSED_IDLE_SECONDS])

  // `open` throws.
  const failed = opened(() => Promise.reject(new Error("the run is gone")))
  await failed.closed
  expect(failed.calls).toEqual([0, CLOSED_IDLE_SECONDS])
})

// Bug: a proxy drops a stream that is quiet for a minute.
test("a quiet stream sends nothing", async () => {
  const { body } = sseResponse(
    new Request("http://service.test/events"),
    { server: null, keepaliveMs: 1, onError: () => {} },
    quiet,
  )
  const reader = body?.getReader()
  await reader?.read()
  const next = await reader?.read()
  expect(new TextDecoder().decode(next?.value)).toBe(": keepalive\n\n")
  await reader?.cancel()
})
