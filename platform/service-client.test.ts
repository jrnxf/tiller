// Bug: on a machine that the service does not trust, `tiller runs watch`
// gets 401 because one kind of request (a read, a change or the event
// stream) leaves without the runs token.
//
// Bug: another program answers HTML at the address (a web app on port 3000),
// and `tiller runs list` prints "JSON Parse error: Unrecognized token '<'".

import { afterAll, expect, test } from "bun:test"

import { createClient, ServiceError } from "./service-client"

const seen: (string | null)[] = []
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    seen.push(request.headers.get("authorization"))
    if (new URL(request.url).pathname.endsWith("/events")) {
      return new Response("", {
        headers: { "content-type": "text/event-stream" },
      })
    }
    return Response.json({})
  },
})

const html = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const missing = new URL(request.url).pathname.startsWith("/api/runs/")
    return new Response("<!doctype html><title>Another app</title>", {
      status: missing ? 404 : 200,
      headers: { "content-type": "text/html" },
    })
  },
})

afterAll(async () => {
  await server.stop(true)
  await html.stop(true)
})

test("each request carries the runs token, and none without one", async () => {
  const origin = `http://127.0.0.1:${server.port}`
  const token = "fedcba9876543210".repeat(4)
  const client = createClient(origin, token)
  await client.get("/api/runs")
  await client.send("POST", "/api/runs/1/cancel")
  await (await client.stream("/api/runs/1/events", 3)).body?.cancel()
  await createClient(origin).get("/api/runs")
  expect(seen).toEqual([
    `Bearer ${token}`,
    `Bearer ${token}`,
    `Bearer ${token}`,
    null,
  ])
})

test("an address that answers HTML gets one line that names it", async () => {
  const origin = `http://127.0.0.1:${html.port}`
  const client = createClient(origin)
  // A 200 read, a 200 change, a 404 read and a 200 stream.
  // One at a time: a read that fails before its await is an unhandled error.
  const reads = [
    () => client.get("/api/runs"),
    () => client.send("POST", "/api/runs", {}),
    () => client.get("/api/runs/1"),
    () => client.stream("/api/stream", 0),
  ]
  for (const read of reads) {
    const error = await read().then(
      () => null,
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(ServiceError)
    expect(error instanceof Error ? error.message : "").toMatch(
      new RegExp(
        `^${origin} does not answer as a tiller service \\(status \\d+, .+\\)\\. Name the service with --url or TILLER_URL\\.$`,
      ),
    )
  }
})
