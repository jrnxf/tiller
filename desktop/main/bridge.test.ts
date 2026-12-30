// The bridge to the runner on the fake runner, with no Electron. The hidden
// Electron check (desktop/e2e/bridge.spec.ts) proves what Chromium sends;
// this file proves what the bridge does with it, on every CI run.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { createServer as createSocketServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  FAKE_THREAD,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { remoteBridge, RUNNER_BODY_MAX, runnerBridge } from "./bridge"

let runner: FakeRunner

beforeAll(async () => {
  runner = await startFakeRunner()
})

afterAll(async () => {
  await runner.stop()
})

// Each test reads only the requests that it sent itself.
beforeEach(() => {
  runner.requests.length = 0
})

/** A request of the scheme, with the initiator that Electron sets. */
function schemeRequest(
  path: string,
  options: {
    initiator?: string
    dest?: string
    method?: string
    body?: BodyInit
    headers?: Record<string, string>
  } = {},
): Request {
  const headers = new Headers({
    "Protocol-Version": String(PROTOCOL_VERSION),
    ...options.headers,
  })
  if (options.dest !== undefined) headers.set("Sec-Fetch-Dest", options.dest)
  const request = new Request(`app://app${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  })
  return options.initiator === undefined
    ? request
    : Object.assign(request, { initiatorOrigin: options.initiator })
}

// A request of agent HTML (a sandboxed frame), of another origin, or that
// the browser started itself must not reach the runner: a command can run
// code on the Mac. Nor may a runner answer load as a page, a frame or a
// script of the app origin.
test("a request that is not a fetch of the page of the app never reaches the runner", async () => {
  const bridge = runnerBridge(runner.path)
  const refused: Request[] = [
    schemeRequest("/runner/v1/info", { initiator: "null" }),
    schemeRequest("/runner/v1/info"),
    schemeRequest("/runner/v1/info", { initiator: "https://example.com" }),
    schemeRequest("/runner/v1/info", { initiator: "app://app.example.com" }),
    schemeRequest(`/runner/v1/threads/${FAKE_THREAD}/commands`, {
      initiator: "null",
      method: "POST",
      body: "{}",
    }),
    ...[
      "document",
      "iframe",
      "frame",
      "object",
      "embed",
      "script",
      "style",
      "worker",
      "sharedworker",
      "serviceworker",
    ].map((dest) =>
      schemeRequest("/runner/v1/attachments/a", {
        initiator: "app://app",
        dest,
      }),
    ),
    // The private push key, and who may read which machine.
    ...["/push/keys", "/push/./keys?a", "/home", "/door/machines"].map((path) =>
      schemeRequest(`/runner/v1${path}`, { initiator: "app://app" }),
    ),
  ]
  for (const request of refused) {
    const answer = await bridge(request)
    expect(answer.status).toBe(403)
    expect(answer.headers.get("Content-Security-Policy")).toBe("sandbox")
    expect(answer.headers.get("X-Content-Type-Options")).toBe("nosniff")
  }
  expect(runner.requests).toEqual([])
})

// "The page reached a machine that I did not add", or the paths of an added one
// that only the main process may call.
test("a path of an added machine reaches that machine only, with the id of its runner", async () => {
  const asked: string[] = []
  const bridge = remoteBridge((id) => {
    asked.push(id)
    if (id !== "runner-1") return null
    return {
      socket: () => runner.path,
      answered: () => undefined,
      reason: () => "not-running",
    }
  })
  const call = async (path: string, initiator = "app://app") =>
    (await bridge(schemeRequest(path, { initiator }))).status
  expect(await call("/remote/runner-1/v1/info", "null")).toBe(403)
  expect(await call("/remote/runner-1/v1/push/./keys?a")).toBe(403)
  expect(await call("/remote/runner-2/v1/info")).toBe(404)
  expect(await call("/remote/%72unner-1/v1/info")).toBe(404)
  expect(await call("/remote//v1/info")).toBe(404)
  expect(runner.requests).toEqual([])
  expect(await call("/remote/runner-1/v1/info?a=1")).toBe(200)
  expect(runner.requests).toMatchObject([
    { path: "/v1/info?a=1", headers: { "runner-id": "runner-1" } },
  ])
})

// "I trusted a folder on my second machine, and this Mac trusts it too", or the
// other way round.
test("a folder that I trust or remove on one machine changes no other one", async () => {
  const other = await startFakeRunner()
  try {
    const here = runnerBridge(runner.path)
    const there = remoteBridge((id) =>
      id === "runner-1"
        ? {
            socket: () => other.path,
            answered: () => undefined,
            reason: () => "not-running",
          }
        : null,
    )
    const writes = [
      { method: "POST", path: "/v1/repositories", body: "{}" },
      { method: "DELETE", path: "/v1/repositories/a" },
    ]
    const asked = ({ requests }: FakeRunner) =>
      requests.map(({ method, path }) => ({ method, path }))
    const wanted = writes.map(({ method, path }) => ({ method, path }))
    for (const { path, ...init } of writes) {
      const send = { ...init, initiator: "app://app" }
      await there(schemeRequest(`/remote/runner-1${path}`, send))
    }
    expect(asked(other)).toEqual(wanted)
    expect(asked(runner)).toEqual([])
    other.requests.length = 0
    for (const { path, ...init } of writes) {
      const send = { ...init, initiator: "app://app" }
      await here(schemeRequest(`/runner${path}`, send))
    }
    expect(asked(runner)).toEqual(wanted)
    expect(asked(other)).toEqual([])
  } finally {
    await other.stop()
  }
})

// "A machine that I added sent my command on to the runner of this Mac." The
// window follows a redirect inside app://app, with the method and the body.
test("a redirect of a runner never reaches the window, on a command and on a stream", async () => {
  const to = `app://app/runner/v1/threads/${FAKE_THREAD}/commands`
  const bad = await startFakeRunner({
    routes: ["GET", "POST"].map((method) => ({
      method,
      path: /^\/v1\/go\/\d+$/,
      handle: ({ request, response }) => {
        response.writeHead(Number(request.path.split("/").at(-1)), {
          Location: to,
          "Content-Type": "text/event-stream",
        })
        // A stream that stays open.
        response.write("data: 1\n\n")
      },
    })),
  })
  const warn = spyOn(console, "warn").mockImplementation(() => undefined)
  try {
    const added = remoteBridge(() => ({
      socket: () => bad.path,
      answered: () => undefined,
      reason: () => "not-running",
    }))
    for (const status of [301, 302, 303, 307, 308]) {
      for (const method of ["GET", "POST"]) {
        const answer = await added(
          schemeRequest(`/remote/runner-1/v1/go/${status}`, {
            initiator: "app://app",
            dest: "empty",
            method,
            ...(method === "POST" ? { body: "{}" } : {}),
          }),
        )
        expect([method, status, answer.status]).toEqual([method, status, 502])
        expect(answer.headers.get("Location")).toBeNull()
        expect(await answer.json()).toMatchObject({ code: "runner_redirect" })
      }
    }
  } finally {
    warn.mockRestore()
    await bad.stop()
  }
})

// A command that loses its body or its path on the way does the wrong
// thing, or nothing, on the Mac. A stopped runner must give an answer that
// the window can read, not a hang.
test("a command of the page reaches the runner whole, and a missing socket answers 503", async () => {
  const bridge = runnerBridge(runner.path)
  const body = JSON.stringify({
    id: "00000000-0000-4000-8000-0000000000aa",
    thread: FAKE_THREAD,
    type: "message.send",
    how: "auto",
    draft: { text: "x".repeat(200_000) },
  })
  const answer = await bridge(
    schemeRequest(`/runner/v1/threads/${FAKE_THREAD}/commands?try=1`, {
      initiator: "app://app",
      dest: "empty",
      method: "POST",
      body,
    }),
  )
  expect(answer.status).toBe(200)
  expect(answer.headers.get("Content-Security-Policy")).toBe("sandbox")
  expect(await answer.json()).toEqual({
    command: "00000000-0000-4000-8000-0000000000aa",
    state: "accepted",
  })
  const [got] = runner.requests
  expect(got?.path).toBe(`/v1/threads/${FAKE_THREAD}/commands?try=1`)
  expect(got?.headers["protocol-version"]).toBe(String(PROTOCOL_VERSION))
  expect(got?.body).toBe(body)

  const gone = await runnerBridge(join(runner.path, "..", "none.sock"))(
    schemeRequest("/runner/v1/info", { initiator: "app://app" }),
  )
  expect(gone.status).toBe(503)
  expect(await gone.json()).toMatchObject({
    code: "runner_unreachable",
    reason: "starting",
  })
})

// A runner that takes the connection and then hangs (stuck on a lock, or
// paused) must not hang the window for good: the bridge answers 504 and
// drops the connection. The timer must stop at the answer, or it would cut
// each live stream at the same time.
test("a runner that never answers gives a 504 in time, and a stream outlives the timer", async () => {
  const hung = await startFakeRunner({
    routes: [{ method: "GET", path: /^\/v1\/hang$/, handle: () => {} }],
  })
  try {
    const timeoutMs = 200
    const bridge = runnerBridge(hung.path, { answerTimeoutMs: timeoutMs })
    const started = performance.now()
    const answer = await bridge(
      schemeRequest("/runner/v1/hang", { initiator: "app://app" }),
    )
    expect(performance.now() - started).toBeLessThan(timeoutMs + 1_000)
    expect(answer.status).toBe(504)
    expect(await answer.json()).toMatchObject({ code: "runner_timeout" })
    await waitFor(() => hung.closed.some((one) => one.path === "/v1/hang"))

    const stream = await bridge(
      schemeRequest("/runner/v1/threads/events", { initiator: "app://app" }),
    )
    expect(stream.status).toBe(200)
    const reader = stream.body?.getReader()
    if (reader === undefined) throw new Error("The stream has no body.")
    const decoder = new TextDecoder()
    let text = ""
    const until = performance.now() + timeoutMs * 3
    while (performance.now() < until) {
      const { value, done } = await reader.read()
      if (done) throw new Error("The stream ended at the timer.")
      text += decoder.decode(value)
    }
    await reader.cancel()
    expect(text).toContain("event: thread")
  } finally {
    await hung.stop()
  }
})

type SlowRunner = {
  bridge: ReturnType<typeof runnerBridge>
  /** Each request that reached the runner, in order. */
  seen: { path: string; bytes: number }[]
  stop(): Promise<void>
}

/**
 * A runner that takes each upload, and its bridge. With `readAfterMs`, it
 * reads no byte of a body for that long, as a runner at the far end of a slow
 * SSH connection does: the bytes wait in the socket.
 */
async function startSlowRunner(
  options: { readAfterMs?: number; answerTimeoutMs?: number } = {},
): Promise<SlowRunner> {
  const folder = mkdtempSync(join(tmpdir(), "bridge-"))
  const path = join(folder, "runner.sock")
  const seen: SlowRunner["seen"] = []
  const server = createServer((request, response) => {
    let bytes = 0
    request.on("end", () => {
      seen.push({ path: request.url ?? "", bytes })
      response.writeHead(201, { "content-type": "application/json" })
      response.end("{}")
    })
    const read = () =>
      request.on("data", (chunk: Buffer) => (bytes += chunk.length))
    if (options.readAfterMs === undefined) read()
    else setTimeout(read, options.readAfterMs)
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  return {
    bridge: runnerBridge(
      path,
      options.answerTimeoutMs === undefined
        ? {}
        : { answerTimeoutMs: options.answerTimeoutMs },
    ),
    seen,
    async stop() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(folder, { recursive: true, force: true })
    },
  }
}

// A body over the cap would fill the memory of the main process, as the
// bridge reads the whole body to send its length.
test("a body over the cap of the bridge never reaches the runner", async () => {
  const slow = await startSlowRunner()
  try {
    const answer = await slow.bridge(
      schemeRequest("/runner/v1/attachments?name=big.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(RUNNER_BODY_MAX + 1),
      }),
    )
    expect(answer.status).toBe(413)
    expect(slow.seen).toEqual([])
  } finally {
    await slow.stop()
  }
})

// The answer timer must start once the body has gone out, not when the
// bridge hands it to the request: a large upload to a slow runner takes longer
// to send than the timer runs.
test("a large upload to a slow runner reaches it, and the timer waits for the body", async () => {
  // Bug: the bridge started the answer timer before the first byte went out,
  // so a 24 MiB upload to a runner that reads it in 1s got 504 at 500ms.
  const slow = await startSlowRunner({
    readAfterMs: 1_000,
    answerTimeoutMs: 500,
  })
  try {
    const size = 24 * 1024 * 1024
    const answer = await slow.bridge(
      schemeRequest("/runner/v1/attachments?name=big.bin", {
        initiator: "app://app",
        method: "POST",
        // Electron gives a file as one chunk.
        body: new ReadableStream<Uint8Array>({
          start: (stream) => {
            stream.enqueue(new Uint8Array(size))
            stream.close()
          },
        }),
      }),
    )
    expect(answer.status).toBe(201)
    expect(slow.seen.map(({ bytes }) => bytes)).toEqual([size])
  } finally {
    await slow.stop()
  }
})

test("an upload that fits the socket buffers, to a runner that reads it after the answer timer, gets 201", async () => {
  // Bug: the flush comes when the bytes enter the socket buffers, not when
  // the runner reads them. The bridge gave the runner only the answer timer from
  // there, so a runner that read the body after 800ms got 504 at 300ms.
  const slow = await startSlowRunner({ readAfterMs: 800, answerTimeoutMs: 300 })
  try {
    const size = 64 * 1024
    const answer = await slow.bridge(
      schemeRequest("/runner/v1/attachments?name=small.bin", {
        initiator: "app://app",
        method: "POST",
        body: new ReadableStream<Uint8Array>({
          start: (stream) => {
            stream.enqueue(new Uint8Array(size))
            stream.close()
          },
        }),
      }),
    )
    expect(answer.status).toBe(201)
    expect(slow.seen.map(({ bytes }) => bytes)).toEqual([size])
  } finally {
    await slow.stop()
  }
})

// Each body waits whole in the main process. Many large uploads at once must
// not fill its memory, and an upload that the window cancels during the read
// must end and give its bytes back.
test("uploads over the budget of the bridge get 503, and a cancel frees the budget", async () => {
  // Bug: the bridge held each body with no cap across requests, and a
  // cancel during the read went unseen, so the request hung for good.
  const slow = await startSlowRunner()
  try {
    const part = RUNNER_BODY_MAX
    let taken = 0
    const held = [new AbortController(), new AbortController()]
    const open = held.map((controller) =>
      slow.bridge(
        Object.assign(
          new Request("app://app/runner/v1/attachments?name=part.bin", {
            method: "POST",
            signal: controller.signal,
            body: new ReadableStream<Uint8Array>({
              start: (stream) => stream.enqueue(new Uint8Array(part)),
              // The bridge took the one chunk. The body never ends.
              pull: () => {
                taken += 1
                return new Promise<void>(() => {})
              },
            }),
          }),
          { initiatorOrigin: "app://app" },
        ),
      ),
    )
    await waitFor(() => taken === 2)
    // The bridge counts a chunk in the same turn as it takes it.
    await Bun.sleep(0)
    const busy = await slow.bridge(
      schemeRequest("/runner/v1/attachments?name=more.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(1024),
      }),
    )
    expect(busy.status).toBe(503)
    expect(await busy.json()).toMatchObject({ code: "bridge_busy" })
    for (const controller of held) controller.abort()
    for (const answer of await Promise.all(open)) {
      expect(answer.status).toBe(499)
    }
    const after = await slow.bridge(
      schemeRequest("/runner/v1/attachments?name=small.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(1024),
      }),
    )
    expect(after.status).toBe(201)
    expect(slow.seen.map(({ path }) => path)).toEqual([
      "/v1/attachments?name=small.bin",
    ])
  } finally {
    await slow.stop()
  }
})

// Node refuses some header values that fetch lets through. Such a request
// must not keep its body in the budget, or each later upload gets 503 until
// the app restarts.
test("an upload with a header that Node refuses gets 400 and frees the budget", async () => {
  // Bug: the bridge counted the body, then the request threw on the header,
  // and nothing gave the bytes back.
  const slow = await startSlowRunner()
  try {
    for (let index = 0; index < 2; index += 1) {
      const bad = await slow.bridge(
        schemeRequest("/runner/v1/attachments?name=bad.bin", {
          initiator: "app://app",
          method: "POST",
          headers: { "Content-Type": "a\x01b" },
          body: new Uint8Array(RUNNER_BODY_MAX),
        }),
      )
      expect(bad.status).toBe(400)
    }
    const after = await slow.bridge(
      schemeRequest("/runner/v1/attachments?name=small.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(1024),
      }),
    )
    expect(after.status).toBe(201)
    expect(slow.seen.map(({ path }) => path)).toEqual([
      "/v1/attachments?name=small.bin",
    ])
  } finally {
    await slow.stop()
  }
})

// A runner that takes the connection and then hangs takes no byte of a body
// once the socket buffers are full. The answer timer starts only at the flush
// of the body, so the send timer must end the request.
test("an upload to a runner that takes the connection and never reads gets 504", async () => {
  // Bug: a POST with a body to such a runner got no answer at all, where a
  // bridge with no send timer waits for a flush that never comes.
  const folder = mkdtempSync(join(tmpdir(), "bridge-"))
  const path = join(folder, "runner.sock")
  const sockets: Socket[] = []
  const hung = createSocketServer({ pauseOnConnect: true }, (socket) =>
    sockets.push(socket),
  )
  await new Promise<void>((resolve) => hung.listen(path, resolve))
  const bridge = runnerBridge(path, {
    sendIdleMs: 300,
    answerTimeoutMs: 60_000,
  })
  try {
    const answer = await bridge(
      schemeRequest("/runner/v1/attachments?name=big.bin", {
        initiator: "app://app",
        method: "POST",
        // More than the socket buffers hold.
        body: new Uint8Array(8 * 1024 * 1024),
      }),
    )
    expect(answer.status).toBe(504)
    expect(await answer.json()).toMatchObject({ code: "runner_timeout" })
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => hung.close(() => resolve()))
    rmSync(folder, { recursive: true, force: true })
  }
})

async function waitFor(check: () => boolean): Promise<void> {
  const until = performance.now() + 2_000
  while (!check()) {
    if (performance.now() > until) throw new Error("The wait timed out.")
    await Bun.sleep(10)
  }
}
