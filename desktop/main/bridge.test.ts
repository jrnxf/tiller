// The bridge to the runner on the fake runner, with no Electron. The hidden
// Electron check (desktop/e2e/bridge.spec.ts) proves what Chromium sends;
// this file proves what the bridge does with it, on every CI run.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { Agent, createServer } from "node:https"
import { createServer as createTcpServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { constants, createBrotliCompress } from "node:zlib"

import {
  FAKE_THREAD,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import {
  HUB_BODIES_MAX,
  HUB_BODY_MAX,
  hubBridge,
  remoteBridge,
  runnerBridge,
} from "./bridge"

import type { IncomingMessage, ServerResponse } from "node:http"
import type { IncomingHttpHeaders } from "node:http"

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

// The scheme of the app never hands such a path to the bridge (scheme.test.ts).
// The bridge refuses it as well, so a change of the scheme cannot open it.
test("a hub path with an escape that does not decode never reaches the hub", async () => {
  // Bug: a path such as /v1/pair%u002fredeem went to the hub, and a proxy
  // that reads %u002f as a slash would redeem a code for the window.
  const bridge = hubBridge({
    access: async () => ({
      origin: "https://hub.example.com",
      credential: "agd_test",
      credentialId: "device-1",
    }),
    agent: () => new Agent(),
  })
  for (const path of ["/v1/pair%u002fredeem", "/v1/pair%c0%afredeem"]) {
    const answer = await bridge(
      schemeRequest(`/hub${path}`, { initiator: "app://app", method: "POST" }),
    )
    expect(answer.status, path).toBe(400)
  }
})

type TlsHub = {
  bridge: ReturnType<typeof hubBridge>
  /** Each request that reached the hub, in order. */
  seen: { path: string; headers: IncomingHttpHeaders; bytes: number }[]
  stop(): Promise<void>
}

/**
 * A hub on loopback with a certificate of its own, and its bridge. With
 * `readAfterMs`, the hub reads no byte of a body for that long, as a hub on a
 * slow line does: the bytes wait in the socket.
 */
async function startTlsHub(
  options: {
    readAfterMs?: number
    answerTimeoutMs?: number
    /** Answers each request in place of the `{}` of the hub. */
    answer?: (request: IncomingMessage, response: ServerResponse) => void
  } = {},
): Promise<TlsHub> {
  const folder = mkdtempSync(join(tmpdir(), "bridge-hub-"))
  const key = join(folder, "key.pem")
  const cert = join(folder, "cert.pem")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  )
  const seen: TlsHub["seen"] = []
  const hub = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (request, response) => {
      if (options.answer !== undefined) {
        seen.push({
          path: request.url ?? "",
          headers: request.headers,
          bytes: 0,
        })
        options.answer(request, response)
        return
      }
      let bytes = 0
      request.on("end", () => {
        seen.push({ path: request.url ?? "", headers: request.headers, bytes })
        const status = request.method === "POST" ? 201 : 200
        response.writeHead(status, { "content-type": "application/json" })
        response.end("{}")
      })
      const read = () =>
        request.on("data", (chunk: Buffer) => (bytes += chunk.length))
      if (options.readAfterMs === undefined) read()
      else setTimeout(read, options.readAfterMs)
    },
  )
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve))
  const address = hub.address()
  if (address === null || typeof address === "string") {
    throw new Error("The hub has no port.")
  }
  const agent = new Agent({ ca: readFileSync(cert) })
  const bridge = hubBridge({
    access: async () => ({
      origin: `https://127.0.0.1:${address.port}`,
      credential: "agd_test",
      credentialId: "device-1",
    }),
    agent: () => agent,
    ...(options.answerTimeoutMs === undefined
      ? {}
      : { answerTimeoutMs: options.answerTimeoutMs }),
  })
  return {
    bridge,
    seen,
    async stop() {
      agent.destroy()
      hub.closeAllConnections()
      await new Promise<void>((resolve) => hub.close(() => resolve()))
      rmSync(folder, { recursive: true, force: true })
    },
  }
}

// A proxy in front of the hub may act on a header that the window sets, or
// cut a path at a NUL, and then route the request as a redeem.
test("a header or a path that a proxy may read as a redeem never reaches the hub", async () => {
  // Bug: the bridge passed each header of the window but four, so
  // X-Original-URL reached the hub. A path with %00 reached it as it was.
  const hub = await startTlsHub()
  try {
    const read = await hub.bridge(
      schemeRequest("/hub/v1/threads", {
        initiator: "app://app",
        headers: {
          "X-Original-URL": "/v1/pair/redeem",
          "Session-Commands": "changes",
        },
      }),
    )
    expect(read.status).toBe(200)
    const nul = await hub.bridge(
      schemeRequest("/hub/v1/pair/redeem%00.json", {
        initiator: "app://app",
        method: "POST",
      }),
    )
    expect(nul.status).toBe(400)
    expect(hub.seen.map(({ path }) => path)).toEqual(["/v1/threads"])
    expect(hub.seen[0]?.headers["x-original-url"]).toBeUndefined()
    // Without it, the hub sends up to 64 KiB of slash commands in each state.
    expect(hub.seen[0]?.headers["session-commands"]).toBe("changes")
  } finally {
    await hub.stop()
  }
})

// A body over the cap would fill the memory of the main process, as the
// bridge reads the whole body to send its length (the hidden Electron check
// proves that an upload of the window reaches the hub, hub.spec.ts).
test("a body over the cap of the hub never reaches the hub", async () => {
  const hub = await startTlsHub()
  try {
    const answer = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=big.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(HUB_BODY_MAX + 1),
      }),
    )
    expect(answer.status).toBe(413)
    expect(hub.seen).toEqual([])
  } finally {
    await hub.stop()
  }
})

// The answer timer must start once the body has gone out, not when the
// bridge hands it to the request: a large upload to a slow hub takes longer
// to send than the timer runs.
test("a large upload to a slow hub reaches it, and the timer waits for the body", async () => {
  // Bug: the bridge started the answer timer before the first byte went out,
  // so a 24 MiB upload to a hub that reads it in 1s got 504 at 500ms.
  const hub = await startTlsHub({ readAfterMs: 1_000, answerTimeoutMs: 500 })
  try {
    const size = 24 * 1024 * 1024
    const answer = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=big.bin", {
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
    expect(hub.seen.map(({ bytes }) => bytes)).toEqual([size])
  } finally {
    await hub.stop()
  }
})

test("an upload that fits the socket buffers, to a hub that reads it after the answer timer, gets 201", async () => {
  // Bug: the flush comes when the bytes enter the socket buffers, not when
  // the hub reads them. The bridge gave the hub only the answer timer from
  // there, so a hub that read the body after 800ms got 504 at 300ms.
  const hub = await startTlsHub({ readAfterMs: 800, answerTimeoutMs: 300 })
  try {
    const size = 64 * 1024
    const answer = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=small.bin", {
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
    expect(hub.seen.map(({ bytes }) => bytes)).toEqual([size])
  } finally {
    await hub.stop()
  }
})

// Each body waits whole in the main process. Many large uploads at once must
// not fill its memory, and an upload that the window cancels during the read
// must end and give its bytes back.
test("uploads over the budget of the bridge get 503, and a cancel frees the budget", async () => {
  // Bug: the bridge held each body with no cap across requests, and a
  // cancel during the read went unseen, so the request hung for good.
  const hub = await startTlsHub()
  try {
    const part = HUB_BODIES_MAX / 2
    let taken = 0
    const held = [new AbortController(), new AbortController()]
    const open = held.map((controller) =>
      hub.bridge(
        Object.assign(
          new Request("app://app/hub/api/attachments?name=part.bin", {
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
    const busy = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=more.bin", {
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
    const after = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=small.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(1024),
      }),
    )
    expect(after.status).toBe(201)
    expect(hub.seen.map(({ path }) => path)).toEqual([
      "/api/attachments?name=small.bin",
    ])
  } finally {
    await hub.stop()
  }
})

// Node refuses some header values that fetch lets through. Such a request
// must not keep its body in the budget, or each later upload gets 503 until
// the app restarts.
test("an upload with a header that Node refuses gets 400 and frees the budget", async () => {
  // Bug: the bridge counted the body, then the request threw on the header,
  // and nothing gave the bytes back.
  const hub = await startTlsHub()
  try {
    for (let index = 0; index < 2; index += 1) {
      const bad = await hub.bridge(
        schemeRequest("/hub/api/attachments?name=bad.bin", {
          initiator: "app://app",
          method: "POST",
          headers: { "Content-Type": "a\x01b" },
          body: new Uint8Array(HUB_BODIES_MAX / 2),
        }),
      )
      expect(bad.status).toBe(400)
    }
    const after = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=small.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(1024),
      }),
    )
    expect(after.status).toBe(201)
    expect(hub.seen.map(({ path }) => path)).toEqual([
      "/api/attachments?name=small.bin",
    ])
  } finally {
    await hub.stop()
  }
})

// A hub that takes the TCP connection and then hangs, before the TLS
// handshake, takes no byte of a body. The answer timer starts only at the
// flush of the body, so the send timer must end the request.
test("an upload to a hub that takes the connection and never reads gets 504", async () => {
  // Bug: a POST with a body to such a hub got no answer at all, where a
  // bridge with no send timer waits for a flush that never comes.
  const sockets: Socket[] = []
  const hung = createTcpServer((socket) => sockets.push(socket))
  await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve))
  const address = hung.address()
  if (address === null || typeof address === "string") {
    throw new Error("The hub has no port.")
  }
  const agent = new Agent()
  const bridge = hubBridge({
    access: async () => ({
      origin: `https://127.0.0.1:${address.port}`,
      credential: "agd_test",
      credentialId: "device-1",
    }),
    agent: () => agent,
    sendIdleMs: 300,
  })
  try {
    const answer = await bridge(
      schemeRequest("/hub/api/attachments?name=small.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(200),
      }),
    )
    expect(answer.status).toBe(504)
    expect(await answer.json()).toMatchObject({ code: "hub_timeout" })
  } finally {
    agent.destroy()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => hung.close(() => resolve()))
  }
})

async function waitFor(check: () => boolean): Promise<void> {
  const until = performance.now() + 2_000
  while (!check()) {
    if (performance.now() > until) throw new Error("The wait timed out.")
    await Bun.sleep(10)
  }
}

test("a compressed stream of the hub reaches the window plain, one flushed frame at a time", async () => {
  // Bug: the bridge asked for no coding, so the Mac app read each hub list
  // and thread stream plain, 4x to 17x the bytes, on a slow link too. The
  // risk of the fix: a decoder that holds a flushed frame stalls a live
  // thread until the next one comes.
  const second = Promise.withResolvers<void>()
  const hub = await startTlsHub({
    answer(_request, response) {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "content-encoding": "br",
      })
      const encoder = createBrotliCompress()
      encoder.pipe(response)
      encoder.write("event: live\ndata: {}\n\n")
      encoder.flush(constants.BROTLI_OPERATION_FLUSH)
      void second.promise.then(() => encoder.end("event: entry\ndata: {}\n\n"))
    },
  })
  try {
    const answer = await hub.bridge(
      schemeRequest("/hub/v1/threads/events", { initiator: "app://app" }),
    )
    expect(hub.seen[0]?.headers["accept-encoding"]).toBe("br, gzip")
    expect(answer.status).toBe(200)
    expect(answer.headers.get("content-encoding")).toBeNull()
    const reader = answer.body?.getReader()
    if (reader === undefined) throw new Error("The answer has no body.")
    const decoder = new TextDecoder()
    const first = await reader.read()
    expect(decoder.decode(first.value)).toBe("event: live\ndata: {}\n\n")
    second.resolve()
    let rest = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += decoder.decode(value, { stream: true })
    }
    expect(rest).toBe("event: entry\ndata: {}\n\n")
  } finally {
    await hub.stop()
  }
})
