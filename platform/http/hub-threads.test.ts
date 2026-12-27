// The copy routes of the hub, end to end (hub copy spec 5.7, issue 05): a
// fake runner fills the copy over the real line, and a device reads it
// through the real server, with real credentials and a real Postgres.

import {
  type Entry,
  type Log,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  hubRunnerListSchema,
  type PlanLimitWindow,
  readPlanLimits,
  summaryFactsOf,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createConnection, type Socket } from "node:net"
import { join } from "node:path"

import { copyEntries, copyGone, GONE_KEEP_MS } from "../db/copy"
import { readLastChange } from "../db/copy-reads"
import { readHeldCommand } from "../db/mailbox"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { connectFakeRunner, type FakeLineRunner } from "../hub/fake-runner"
import { createLineServer, LINE_PATH } from "../hub/line"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { COPY_STREAMS_MAX } from "./routes/threads"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let base: string
let lineUrl: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  const registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  server = startServer({
    config,
    deps: {
      db,
      line: createLineServer({ db, log: () => {} }),
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  lineUrl = `ws://127.0.0.1:${server.port}${LINE_PATH}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function send(
  method: string,
  path: string,
  as: Pick<SignedIn, "authorization"> | null,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(new URL(path, base), {
    method,
    headers: {
      origin: base,
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      ...(as === null ? {} : { authorization: as.authorization }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/** The code of an error: `{ code }` of protocol 5.11, or `{ error: { code } }` of the guard. */
async function codeOf(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as {
    code?: string
    error?: { code?: string }
  }
  return body.code ?? body.error?.code
}

/** The status and code of an answer. A stream that opened gives its status only. */
async function statusOf(response: Response): Promise<string> {
  if (response.ok) {
    await response.body?.cancel()
    return String(response.status)
  }
  return `${response.status} ${await codeOf(response)}`
}

type Frame = { event: string; id: string | null; data: unknown }

type Stream = {
  readonly frames: readonly Frame[]
  /** Resolves with the first frame from `after` on that fits, and its place. */
  next(
    event: string,
    options?: { after?: number; fits?: (frame: Frame) => boolean },
  ): Promise<{ frame: Frame; index: number }>
  readonly ended: Promise<"ended">
  close(): void
}

/** Opens an SSE path as a device, and parses its frames as they come. */
async function openStream(
  path: string,
  as: SignedIn,
  at = base,
): Promise<Stream> {
  const abort = new AbortController()
  const response = await fetch(new URL(path, at), {
    headers: {
      origin: base,
      authorization: as.authorization,
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
    },
    signal: abort.signal,
  })
  expect(response.status).toBe(200)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error("The stream has no body.")
  const frames: Frame[] = []
  const waits = new Set<() => void>()
  let done = false
  const ended = (async () => {
    const decoder = new TextDecoder()
    let text = ""
    try {
      for (;;) {
        const { done: end, value } = await reader.read()
        if (end) break
        text += decoder.decode(value, { stream: true })
        let cut = text.indexOf("\n\n")
        while (cut >= 0) {
          const message = text.slice(0, cut)
          text = text.slice(cut + 2)
          cut = text.indexOf("\n\n")
          const fields = new Map<string, string>()
          for (const line of message.split("\n")) {
            if (line.startsWith(":")) continue
            const colon = line.indexOf(": ")
            if (colon > 0)
              fields.set(line.slice(0, colon), line.slice(colon + 2))
          }
          const event = fields.get("event")
          if (event === undefined) continue
          frames.push({
            event,
            id: fields.get("id") ?? null,
            data: JSON.parse(fields.get("data") ?? "null"),
          })
          for (const wake of waits) wake()
        }
      }
    } catch {
      // An abort or a reset ends the stream too.
    }
    done = true
    for (const wake of waits) wake()
    return "ended" as const
  })()
  return {
    frames,
    ended,
    next(event, options = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waits.delete(look)
          reject(new Error(`No ${event} frame came in 5s.`))
        }, 5000)
        function look() {
          for (let index = options.after ?? 0; index < frames.length; index++) {
            const frame = frames[index]
            if (frame === undefined || frame.event !== event) continue
            if (options.fits !== undefined && !options.fits(frame)) continue
            clearTimeout(timer)
            waits.delete(look)
            resolve({ frame, index })
            return
          }
          if (done) {
            clearTimeout(timer)
            waits.delete(look)
            reject(new Error(`The stream ended with no ${event} frame.`))
          }
        }
        waits.add(look)
        look()
      })
    },
    close: () => abort.abort(),
  }
}

const withinOneSecond = (ended: Promise<"ended">) =>
  Promise.race([ended, Bun.sleep(1000).then(() => "still open" as const)])

/** A log of `turns` turns: each a message, `steps` text steps and a result. */
function logOf(runner: string, turns: number, steps: number) {
  const id = crypto.randomUUID()
  const entries: Entry[] = [
    {
      seq: 1,
      at: 1_000,
      event: {
        type: "thread.start",
        runner,
        place: {},
        provider: "claude",
        model: "model",
        permissionMode: "default",
      },
    },
  ]
  const push = (turn: string, event: Entry["event"]) =>
    entries.push({
      seq: entries.length + 1,
      at: 1_000 + entries.length,
      turn,
      event,
    })
  for (let index = 1; index <= turns; index++) {
    const turn = `turn-${index}`
    push(turn, { type: "user.message", text: `Turn ${index}.` })
    for (let step = 1; step <= steps; step++) {
      push(turn, { type: "step.start", step, kind: "text" })
    }
    push(turn, { type: "result", status: "success", subtype: "success" })
  }
  const log: Log = { id: `log-${id}`, entries }
  const summary: ThreadSummary = {
    id,
    runner,
    state: "idle",
    needsYou: false,
    place: {},
    provider: "claude",
    model: "model",
    firstAt: 1_000,
    lastAt: entries.at(-1)?.at ?? null,
    seq: entries.length,
    archived: false,
  }
  return { log, summary }
}

/** A runner with its line open, once the hub copied each of its threads. */
async function connect(
  runner: string,
  threads: ReturnType<typeof logOf>[],
): Promise<FakeLineRunner> {
  const credential = await signIn(db, { runner })
  const line = await connectFakeRunner(lineUrl, {
    authorization: credential.authorization,
    hello: {
      type: "hello",
      version: PROTOCOL_VERSION,
      runner,
      name: `Mac ${runner}`,
    },
    threads,
  })
  for (const { log, summary } of threads) {
    const last = log.entries.length
    await line.next(
      "ack",
      (ack) => ack.thread === summary.id && ack.seq === last,
    )
  }
  return line
}

async function listed(as: SignedIn, thread: string) {
  const response = await send("GET", "/v1/threads", as)
  expect(response.status).toBe(200)
  const body = (await response.json()) as { threads: ThreadSummary[] }
  return body.threads.find((summary) => summary.id === thread)
}

// Bug: the phone list shows another latest event, last result or stop than
// the Mac list for the same thread (decision 6.2 item 6).
test("a copied thread shows other gap fields than the Mac", async () => {
  const device = await signIn(db)
  // 604 entries: two batches of the line, so the hub folds a batch onto the
  // fold of the batch before.
  const thread = logOf("mac-gaps", 3, 199)
  // The summary of the index holds facts of an older part of the log.
  thread.summary.latestEvent = { kind: "message", text: "Old." }
  thread.summary.lastResult = null
  const line = await connect("mac-gaps", [thread])

  const first = await listed(device, thread.summary.id)
  const facts = summaryFactsOf(thread.log.entries)
  expect(facts.lastResult).not.toBeNull()
  expect(first).toMatchObject({
    ...facts,
    owner: { runner: "mac-gaps", name: "Mac mac-gaps", open: true },
    mailboxWaiting: 0,
  })

  // A new turn on the Mac reaches the copy as one more batch.
  const seq = thread.log.entries.length
  const added: Entry[] = [
    {
      seq: seq + 1,
      at: 9_000,
      turn: "turn-4",
      event: { type: "user.message", text: "Next." },
    },
  ]
  line.send({
    type: "entries",
    thread: thread.summary.id,
    log: thread.log.id,
    entries: added,
  })
  await line.next("ack", (ack) => ack.seq === seq + 1)
  const second = await listed(device, thread.summary.id)
  expect(second).toMatchObject(
    summaryFactsOf([...thread.log.entries, ...added]),
  )

  // After a restart, the hub holds no fold: it folds the copy again. An
  // event with no turn keeps the latest event of the log.
  const restarted = createDb(postgres.url)
  const late: Entry[] = [
    { seq: seq + 2, at: 9_500, event: { type: "note.later" } },
  ]
  try {
    const result = await copyEntries(restarted, "mac-gaps", {
      type: "entries",
      thread: thread.summary.id,
      log: thread.log.id,
      entries: late,
    })
    expect(result).toMatchObject({ kind: "followed", added: 1 })
  } finally {
    await restarted.close()
  }
  const third = await listed(device, thread.summary.id)
  const all = summaryFactsOf([...thread.log.entries, ...added, ...late])
  expect(all.latestEvent).not.toBeNull()
  expect(third).toMatchObject(all)
  line.close()
})

// Bug: a phone that reconnects after a gone thread was purged keeps the
// thread in its list for good, as it never gets its `thread.gone`.
test("a list cursor older than the oldest tombstone misses a gone thread", async () => {
  const device = await signIn(db)
  const kept = logOf("mac-purge", 1, 1)
  const lost = logOf("mac-purge", 1, 1)
  const line = await connect("mac-purge", [kept, lost])

  const before = await openStream("/v1/threads/events", device)
  await before.next("live")
  // The last change: the host frames before `live` carry no id.
  const cursor = before.frames.findLast((frame) => frame.id !== null)?.id
  before.close()
  expect(cursor).toEqual(expect.any(String))

  // The owner deletes a thread, and a later delete purges its row.
  line.send({ type: "gone", thread: lost.summary.id })
  await waitForGone(lost.summary.id)
  const later = new Date(Date.now() + GONE_KEEP_MS + 60_000)
  const purge = logOf("mac-purge", 1, 1)
  line.send({ type: "index", threads: [indexItem(purge)] })
  await line.next("want", (want) => want.thread === purge.summary.id)
  expect(await copyGone(db, "mac-purge", purge.summary.id, later)).toEqual({
    kind: "stored",
  })

  const after = await openStream(`/v1/threads/events?after=${cursor}`, device)
  const { index: reset } = await after.next("reset")
  const { index: live } = await after.next("live", { after: reset })
  const threads = after.frames
    .slice(reset, live)
    .filter((frame) => frame.event === "thread")
    .map((frame) => (frame.data as { summary: ThreadSummary }).summary.id)
  expect(threads).toContain(kept.summary.id)
  expect(threads).not.toContain(lost.summary.id)
  after.close()
  line.close()
})

function indexItem({ log, summary }: ReturnType<typeof logOf>) {
  return { thread: summary.id, log: log.id, seq: log.entries.length, summary }
}

async function waitForGone(thread: string): Promise<void> {
  for (let index = 0; index < 100; index++) {
    const rows = await db.query<{ gone: boolean }>(
      "SELECT gone_at IS NOT NULL AS gone FROM thread_copies WHERE thread_id = $1",
      [thread],
    )
    if (rows[0]?.gone === true) return
    await Bun.sleep(20)
  }
  throw new Error("The copy did not go.")
}

// Bug: the phone lowers the seen mark that the Mac set, so a thread that the
// owner read on the Mac shows as unread again.
test("a seen mark goes back", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-seen", 1, 3)
  const id = thread.summary.id
  const line = await connect("mac-seen", [thread])
  const copied = thread.log.entries.length

  // A raise from the phone goes to the runner on the line.
  const raised = await send("PUT", `/v1/threads/${id}/seen`, device, { seq: 2 })
  expect(await raised.json()).toEqual({ seq: 2 })
  await line.next("seen", (seen) => seen.thread === id && seen.seq === 2)
  // A lower mark keeps the higher one.
  const lower = await send("PUT", `/v1/threads/${id}/seen`, device, { seq: 1 })
  expect(await lower.json()).toEqual({ seq: 2 })

  // The Mac read past the copy. Its mark is not limited by the copy.
  line.send({ type: "seen", thread: id, seq: copied + 10 })
  await waitFor(async () => (await listed(device, id))?.seenSeq === copied + 10)
  // A phone mark past the copy goes no further than the copy, and never
  // lowers the mark of the Mac.
  const past = await send("PUT", `/v1/threads/${id}/seen`, device, {
    seq: copied + 50,
  })
  expect(await past.json()).toEqual({ seq: copied + 10 })
  line.close()
})

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let index = 0; index < 100; index++) {
    if (await check()) return
    await Bun.sleep(20)
  }
  throw new Error("The wait ran out.")
}

// Bug: a stolen runner credential reads each thread of each runner.
test("a runner credential reads the copy", async () => {
  const runner = await signIn(db, { runner: "mac-kind" })
  const id = crypto.randomUUID()
  const paths: [string, string][] = [
    ["GET", "/v1/threads"],
    ["GET", "/v1/threads/events"],
    ["GET", `/v1/threads/${id}/events`],
    ["GET", `/v1/threads/${id}/history`],
    ["PUT", `/v1/threads/${id}/seen`],
  ]
  const answers: string[] = []
  for (const [method, path] of paths) {
    const body = method === "PUT" ? { seq: 1 } : undefined
    const asRunner = await send(method, path, runner, body)
    const asNone = await send(method, path, null, body)
    answers.push(
      `${method} ${path}: ${asRunner.status} ${await codeOf(asRunner)}, ${asNone.status} ${await codeOf(asNone)}`,
    )
  }
  expect(answers).toEqual(
    paths.map(
      ([method, path]) =>
        `${method} ${path}: 403 credential_kind, 401 signin_required`,
    ),
  )
})

// Bug: an app of another protocol version, or an old app that sends no
// version, reads the copy as if it spoke this one, and shows wrong fields with
// no "update" words (protocol 5.10).
test("an app of an unknown protocol version reads the copy", async () => {
  const device = await signIn(db)
  const id = crypto.randomUUID()
  const paths: [string, string][] = [
    ["GET", "/v1/threads"],
    ["GET", "/v1/threads/events"],
    ["GET", `/v1/threads/${id}/events`],
    ["GET", `/v1/threads/${id}/history`],
    ["PUT", `/v1/threads/${id}/seen`],
  ]
  const answers: string[] = []
  for (const [method, path] of paths) {
    const body = method === "PUT" ? { seq: 1 } : undefined
    const newer = await send(method, path, device, body, {
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION + 1),
    })
    const bad = await send(method, path, device, body, {
      [PROTOCOL_VERSION_HEADER]: "one",
    })
    // An app with no header speaks version 1 (protocol 5.10).
    const none = await fetch(new URL(path, base), {
      method,
      headers: {
        origin: base,
        authorization: device.authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    answers.push(
      `${method} ${path}: ${await statusOf(newer)}, ${await statusOf(bad)}, ${await statusOf(none)}`,
    )
  }
  expect(answers).toEqual(
    paths.map(
      ([method, path]) =>
        `${method} ${path}: 400 version_server, 400 version_header, 400 version_app`,
    ),
  )
})

// Bug: a removed phone keeps reading the threads through the streams that it
// opened before, and the Mac keeps sending the live text of the thread.
test("a removed device keeps its copy streams", async () => {
  const owner = await signIn(db)
  const lost = await signIn(db)
  const thread = logOf("mac-removed", 1, 1)
  const id = thread.summary.id
  const line = await connect("mac-removed", [thread])

  const list = await openStream("/v1/threads/events", lost)
  const one = await openStream(`/v1/threads/${id}/events`, lost)
  await Promise.all([list.next("live"), one.next("live")])
  await line.next("watch", (watch) => watch.thread === id && watch.watched)

  const removed = await send("DELETE", `/v1/devices/${lost.id}`, owner)
  expect(removed.status).toBe(204)
  expect(await withinOneSecond(list.ended)).toBe("ended")
  expect(await withinOneSecond(one.ended)).toBe("ended")
  // The last stream of the thread closed: the Mac stops the live text.
  await line.next("watch", (watch) => watch.thread === id && !watch.watched)
  line.close()
})

// Bug: the phone shows a new step of a Mac thread only after a reload
// ("done when" item 5).
test("a new entry waits for a reload", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-live", 1, 1)
  const id = thread.summary.id
  const line = await connect("mac-live", [thread])
  const stream = await openStream(`/v1/threads/${id}/events`, device)
  const { index: live } = await stream.next("live")
  expect(stream.frames[0]?.event).toBe("clock")
  expect(stream.frames.filter((frame) => frame.id !== null)).toHaveLength(
    thread.log.entries.length,
  )
  await line.next("watch", (watch) => watch.thread === id && watch.watched)

  // A delta of the watched thread passes through, as it comes.
  line.send({
    type: "delta",
    thread: id,
    turn: "turn-2",
    event: { type: "text.delta", step: 1, text: "Hel", stored: false },
  })
  await stream.next("text.delta", { after: live })

  const seq = thread.log.entries.length + 1
  const sentAt = Date.now()
  line.send({
    type: "entries",
    thread: id,
    log: thread.log.id,
    entries: [
      {
        seq,
        at: 9_000,
        turn: "turn-2",
        event: { type: "user.message", text: "Next." },
      },
    ],
  })
  const { frame } = await stream.next("user.message", { after: live })
  expect(Date.now() - sentAt).toBeLessThan(2000)
  expect(frame).toMatchObject({
    id: `${thread.log.id}:${seq}`,
    data: { seq, loggedAt: 9_000, turnId: "turn-2", text: "Next." },
  })
  stream.close()
  line.close()
})

/**
 * Opens a thread stream on a raw socket, reads it up to `live`, then stops
 * reading: the socket takes no more bytes, as a phone that went quiet.
 */
async function openStalled(path: string, as: SignedIn): Promise<Socket> {
  const socket = createConnection({ host: "127.0.0.1", port: server.port })
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  let text = ""
  socket.setEncoding("utf8")
  socket.on("error", reject)
  socket.on("data", (chunk: string) => {
    text += chunk
    if (!text.startsWith("HTTP/1.1 200")) {
      reject(new Error(`The stream failed: ${text.slice(0, 40)}`))
    } else if (text.includes("event: live\n")) {
      socket.pause()
      resolve()
    }
  })
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n` +
      `Origin: ${base}\r\n` +
      `Authorization: ${as.authorization}\r\n` +
      `${PROTOCOL_VERSION_HEADER}: ${PROTOCOL_VERSION}\r\n\r\n`,
  )
  await promise
  return socket
}

// Bug: a phone that stops reading keeps its stream open for good, and the
// Mac keeps sending the live text of the thread to the hub.
test("a stalled reader keeps the live text on", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-stall", 1, 1)
  const id = thread.summary.id
  const line = await connect("mac-stall", [thread])
  const socket = await openStalled(`/v1/threads/${id}/events`, device)
  await line.next("watch", (watch) => watch.thread === id && watch.watched)
  expect(await overflow(line, id)).toBe("unwatched")
  socket.destroy()
  line.close()
})

/**
 * Sends deltas of `thread` well past the queue of a stream and the buffers
 * of its socket, 1 MiB at a time, until the hub lets go of the watch.
 */
async function overflow(
  line: FakeLineRunner,
  thread: string,
): Promise<"unwatched" | "still watched"> {
  const text = "x".repeat(256 * 1024)
  const unwatched = () =>
    line.received.some(
      (frame) =>
        frame.type === "watch" && frame.thread === thread && !frame.watched,
    )
  for (let sent = 0; sent < 64 && !unwatched(); sent++) {
    for (let index = 0; index < 4; index++) {
      line.send({
        type: "delta",
        thread,
        turn: "turn-2",
        event: { type: "text.delta", step: 1, text, stored: false },
      })
    }
    await Bun.sleep(10)
  }
  return Promise.race([
    line
      .next("watch", (watch) => watch.thread === thread && !watch.watched)
      .then(() => "unwatched" as const),
    Bun.sleep(2000).then(() => "still watched" as const),
  ])
}

// Bug: a bad query reads the whole copy, or fails with a 500.
test("a bad cursor, tail or mark fails with a 500", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-input", 1, 1)
  const id = thread.summary.id
  const line = await connect("mac-input", [thread])
  const log = thread.log.id
  const cases: [string, string, unknown, number, string][] = [
    ["GET", "/v1/threads?archived=all", undefined, 400, "query_invalid"],
    ["GET", "/v1/threads?after=bad", undefined, 400, "cursor_invalid"],
    ["GET", "/v1/threads/events?after=-1", undefined, 400, "cursor_invalid"],
    ["GET", "/v1/threads/events?after=1e3", undefined, 400, "cursor_invalid"],
    [
      "GET",
      "/v1/threads/not-a-thread/events",
      undefined,
      404,
      "thread_unknown",
    ],
    [
      "GET",
      `/v1/threads/${crypto.randomUUID()}/events`,
      undefined,
      404,
      "thread_unknown",
    ],
    [
      "GET",
      `/v1/threads/${id}/events?after=nocolon`,
      undefined,
      400,
      "cursor_invalid",
    ],
    [
      "GET",
      `/v1/threads/${id}/events?after=${log}:99999999999999999999`,
      undefined,
      400,
      "cursor_invalid",
    ],
    [
      "GET",
      `/v1/threads/${id}/events?tail=-1`,
      undefined,
      400,
      "query_invalid",
    ],
    [
      "GET",
      `/v1/threads/${id}/events?tail=1.5`,
      undefined,
      400,
      "query_invalid",
    ],
    [
      "GET",
      `/v1/threads/${id}/history?turns=0`,
      undefined,
      400,
      "query_invalid",
    ],
    [
      "GET",
      `/v1/threads/${id}/history?turns=21`,
      undefined,
      400,
      "query_invalid",
    ],
    [
      "GET",
      `/v1/threads/${id}/history?before=other:1`,
      undefined,
      400,
      "cursor_invalid",
    ],
    ["PUT", `/v1/threads/${id}/seen`, { seq: -1 }, 400, "body_invalid"],
    ["PUT", `/v1/threads/${id}/seen`, { seq: 1.5 }, 400, "body_invalid"],
    ["PUT", `/v1/threads/${id}/seen`, { seq: "1" }, 400, "body_invalid"],
    [
      "PUT",
      `/v1/threads/${crypto.randomUUID()}/seen`,
      { seq: 1 },
      404,
      "thread_unknown",
    ],
  ]
  const answers: string[] = []
  for (const [method, path, body, status, code] of cases) {
    const response = await send(method, path, device, body)
    const got = `${response.status} ${await codeOf(response)}`
    if (got !== `${status} ${code}`) answers.push(`${method} ${path}: ${got}`)
  }
  expect(answers).toEqual([])

  // A tail past the turns of the log reads the whole log, with no gap. A
  // tail of any length is capped, as one past 1000 is.
  const tail = await openStream(
    `/v1/threads/${id}/events?tail=${"9".repeat(400)}`,
    device,
  )
  await tail.next("live")
  expect(tail.frames.some((frame) => frame.event === "gap")).toBe(false)
  expect(tail.frames.filter((frame) => frame.id !== null)).toHaveLength(
    thread.log.entries.length,
  )
  tail.close()
  // A list cursor past each change is not one of this hub.
  const list = await openStream(
    "/v1/threads/events?after=9007199254740991",
    device,
  )
  await list.next("reset")
  await list.next("live")
  list.close()
  line.close()
})

// Bug: the phone opens a long thread with a turn missing or shown twice
// between its tail and the first older page (protocol 5.13 and 5.14).
test("a tail and its history pages skip a turn", async () => {
  const device = await signIn(db)
  // seq 1 is thread.start, then 4 turns of 4 entries: 2-5, 6-9, 10-13, 14-17.
  const thread = logOf("mac-tail", 4, 2)
  const id = thread.summary.id
  const log = thread.log.id
  const line = await connect("mac-tail", [thread])

  const tail = await openStream(`/v1/threads/${id}/events?tail=1`, device)
  const { index: live } = await tail.next("live")
  const { frame: gap } = await tail.next("gap")
  expect(gap.data).toEqual({ type: "gap", before: `${log}:9`, turns: 2 })
  const seqs = (frames: readonly Frame[]) =>
    frames
      .filter((frame) => frame.id !== null)
      .map((frame) => (frame.data as { seq: number }).seq)
  expect(seqs(tail.frames.slice(0, live))).toEqual([
    10, 11, 12, 13, 14, 15, 16, 17,
  ])
  tail.close()

  const page = await send(
    "GET",
    `/v1/threads/${id}/history?before=${log}:9&turns=1`,
    device,
  )
  const first = (await page.json()) as {
    entries: Entry[]
    before: string | null
    turns: number
  }
  expect(first.entries.map((entry) => entry.seq)).toEqual([6, 7, 8, 9])
  expect(first).toMatchObject({ before: `${log}:5`, turns: 1 })

  const last = await send(
    "GET",
    `/v1/threads/${id}/history?before=${log}:5`,
    device,
  )
  const rest = (await last.json()) as {
    entries: Entry[]
    before: string | null
    turns: number
  }
  // The oldest page holds the entries before the first turn.
  expect(rest.entries.map((entry) => entry.seq)).toEqual([1, 2, 3, 4, 5])
  expect(rest).toMatchObject({ before: null, turns: 0 })
  line.close()
})

// Bug: two phones that mark a thread read at the same time both send `seen`
// to the Mac, so the Mac gets the same mark two times.
test("two seen marks at once send seen two times", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-seen-race", 1, 3)
  const id = thread.summary.id
  const line = await connect("mac-seen-race", [thread])

  const answers = await Promise.all(
    Array.from({ length: 8 }, () =>
      send("PUT", `/v1/threads/${id}/seen`, device, { seq: 2 }),
    ),
  )
  for (const answer of answers) expect(await answer.json()).toEqual({ seq: 2 })
  // A later raise: the line keeps its order, so each `seen` of the marks
  // above came before this one.
  await send("PUT", `/v1/threads/${id}/seen`, device, { seq: 3 })
  await line.next("seen", (seen) => seen.thread === id && seen.seq === 3)
  const sent = line.received.filter(
    (frame) => frame.type === "seen" && frame.thread === id && frame.seq === 2,
  )
  expect(sent).toHaveLength(1)
  line.close()
})

// Bug: a phone that never reads a quiet stream holds a socket of the hub for
// good: the keepalive is a few bytes, so its socket never fills.
test("a quiet stream ends past its age, and the reader goes on from its cursor", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-age", 1, 1)
  const id = thread.summary.id
  const log = thread.log.id
  const line = await connect("mac-age", [thread])
  // A second hub on the same copy, whose streams are past their age at once.
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  const aged = startServer({
    config,
    deps: {
      db,
      line: createLineServer({ db, log: () => {} }),
      engine: engineRoutes({
        config,
        registry: await loadRegistry(
          join(import.meta.dir, "../../tests/fixtures/agents"),
        ),
        db,
        executor,
      }),
      copyStreams: { keepaliveMs: 20, maxAgeMs: () => 0 },
    },
    port: 0,
  })
  const at = `http://127.0.0.1:${aged.port}`
  try {
    const list = await openStream("/v1/threads/events", device, at)
    const one = await openStream(`/v1/threads/${id}/events`, device, at)
    await Promise.all([list.next("live"), one.next("live")])
    // The first quiet tick ends each stream, after the whole replay.
    expect(await list.ended).toBe("ended")
    expect(await one.ended).toBe("ended")
    const last = one.frames.filter((frame) => frame.id !== null).at(-1)?.id
    expect(last).toBe(`${log}:${thread.log.entries.length}`)

    const seq = thread.log.entries.length + 1
    line.send({
      type: "entries",
      thread: id,
      log,
      entries: [
        {
          seq,
          at: 9_000,
          turn: "turn-2",
          event: { type: "user.message", text: "Next." },
        },
      ],
    })
    await line.next("ack", (ack) => ack.thread === id && ack.seq === seq)
    const again = await openStream(
      `/v1/threads/${id}/events?after=${last}`,
      device,
      at,
    )
    await again.next("live")
    expect(
      again.frames
        .filter((frame) => frame.id !== null)
        .map((frame) => frame.id),
    ).toEqual([`${log}:${seq}`])
    again.close()

    // An end at the age gives the place of the stream back: more streams
    // than the cap open one after the other.
    for (let index = 0; index <= COPY_STREAMS_MAX; index++) {
      const each = await openStream("/v1/threads/events", device, at)
      expect(await each.ended).toBe("ended")
    }
  } finally {
    await aged.stop()
    line.close()
  }
})

/**
 * Opens a stream as soon as the credential has a free place, and holds it
 * unread. A refusal at the cap tries again: the hub gives a place back when
 * it sees the close, a moment after the client.
 */
async function holdWhenFree(
  path: string,
  as: SignedIn,
): Promise<AbortController> {
  for (let tries = 0; tries < 200; tries += 1) {
    const abort = new AbortController()
    const response = await fetch(new URL(path, base), {
      headers: {
        origin: base,
        authorization: as.authorization,
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      },
      signal: abort.signal,
    })
    if (response.status === 200) return abort
    expect(response.status).toBe(429)
    await response.body?.cancel()
    await Bun.sleep(10)
  }
  throw new Error(`${path} got no free place after 200 tries`)
}

// Bug: one device, or a stolen credential, opens streams with no bound and
// uses up the sockets of the hub. A stream that never gives its place back
// locks the phone out for good.
test("a credential past its stream cap gets 429, and each close gives a place back", async () => {
  const device = await signIn(db)
  const other = await signIn(db)
  const thread = logOf("mac-cap", 1, 1)
  const id = thread.summary.id
  const line = await connect("mac-cap", [thread])
  const lists: Stream[] = []
  for (let index = 1; index < COPY_STREAMS_MAX; index++) {
    const list = await openStream("/v1/threads/events", device)
    await list.next("live")
    lists.push(list)
  }
  // The last place: a thread stream whose reader stops reading.
  const stalled = await openStalled(`/v1/threads/${id}/events`, device)
  await line.next("watch", (watch) => watch.thread === id && watch.watched)

  const refused = await send("GET", "/v1/threads/events", device)
  expect(refused.status).toBe(429)
  const seconds = Number(refused.headers.get("retry-after"))
  expect(seconds >= 5 && seconds <= 10).toBe(true)
  expect(await codeOf(refused)).toBe("stream_limit")
  const path = `/v1/threads/${id}/events`
  expect(await statusOf(await send("GET", path, device))).toBe(
    "429 stream_limit",
  )
  // The cap is of each credential.
  expect(await statusOf(await send("GET", path, other))).toBe("200")

  // The reader goes away.
  lists.shift()?.close()
  const held = await holdWhenFree("/v1/threads/events", device)
  expect(await statusOf(await send("GET", path, device))).toBe(
    "429 stream_limit",
  )

  // The hub ends the stream of the reader that lets its live text wait.
  expect(await overflow(line, id)).toBe("unwatched")
  const again = await holdWhenFree("/v1/threads/events", device)

  for (const list of lists) list.close()
  held.abort()
  again.abort()
  stalled.destroy()
  line.close()
})

/** A `thread.create` command of a new thread on `runner`. */
function createOn(runner: string) {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "thread.create",
    runner,
    place: {},
    provider: "claude",
    model: "model",
    message: { id: crypto.randomUUID(), text: "Fix the login." },
  }
}

function postCommand(as: SignedIn, command: { thread: string }) {
  return send("POST", `/v1/threads/${command.thread}/commands`, as, command)
}

/** Closes the line of `runner`, and waits until the hub saw it close. */
async function closeLine(
  line: FakeLineRunner,
  as: SignedIn,
  runner: string,
  thread: string,
): Promise<void> {
  line.close()
  await line.closed
  for (let i = 0; i < 400; i++) {
    if ((await listed(as, thread))?.owner?.open === false) return
    await Bun.sleep(5)
  }
  throw new Error(`The hub still holds the line of ${runner}.`)
}

// Bug: a command that waited for a Mac that the owner then removed stays
// waiting for good, and the copy of the Mac goes away with it (hub copy
// spec 5.9, rule 6).
test("a removal refuses the waiting commands of the runner and keeps its copy readable", async () => {
  const runner = "mac-taken-away"
  const device = await signIn(db)
  const thread = logOf(runner, 1, 1)
  const id = thread.summary.id
  await closeLine(await connect(runner, [thread]), device, runner, id)
  const waiting = createOn(runner)
  expect(await (await postCommand(device, waiting)).json()).toEqual({
    command: waiting.id,
    state: "waiting",
  })

  const removed = await send("DELETE", `/v1/runners/${runner}/access`, device)
  expect(removed.status).toBe(204)

  expect(await readHeldCommand(db, waiting.id)).toMatchObject({
    state: "refused",
    reason: { code: "runner_removed" },
  })
  expect(await statusOf(await postCommand(device, createOn(runner)))).toBe(
    "409 runner_removed",
  )
  expect((await listed(device, id))?.owner).toMatchObject({
    runner,
    removed: true,
  })
  expect(
    await statusOf(await send("GET", `/v1/threads/${id}/history`, device)),
  ).toBe("200")
  const runners = (await (await send("GET", "/v1/runners", device)).json()) as {
    runners: { id: string; removed: boolean; threads: number }[]
  }
  expect(runners.runners.find((each) => each.id === runner)).toMatchObject({
    removed: true,
    threads: 1,
  })

  // A new pairing and a new line take the Mac back, and an open list sees
  // the mark go.
  const list = await openStream("/v1/threads/events", device)
  const { index: live } = await list.next("live")
  await closeLine(await connect(runner, [thread]), device, runner, id)
  await list.next("thread", {
    after: live,
    fits: (frame) => {
      const { summary } = frame.data as { summary: ThreadSummary }
      return summary.id === id && summary.owner?.removed === undefined
    },
  })
  list.close()
  expect((await listed(device, id))?.owner?.removed).toBeUndefined()
  const again = createOn(runner)
  expect(await (await postCommand(device, again)).json()).toEqual({
    command: again.id,
    state: "waiting",
  })
})

// Bug: a delete of the copy deletes the threads of a Mac that is still
// paired, or of a Mac that paired again but has no line yet. Bug: that Mac
// shows as not removed, but each send to it gets 409.
test("a delete of the copy answers 409 while the runner is paired, and deletes only the copy of a removed runner", async () => {
  const device = await signIn(db)
  const kept = logOf("mac-kept", 1, 1)
  const gone = logOf("mac-deleted", 1, 1)
  const keptLine = await connect("mac-kept", [kept])
  await connect("mac-deleted", [gone])

  expect(
    await statusOf(await send("DELETE", "/v1/runners/mac-kept/copy", device)),
  ).toBe("409 runner_not_removed")
  expect(await listed(device, kept.summary.id)).toBeDefined()

  const remove = () => send("DELETE", "/v1/runners/mac-deleted/access", device)
  expect((await remove()).status).toBe(204)
  // A new pairing with no line yet: the Mac is paired again.
  await signIn(db, { runner: "mac-deleted" })
  expect(
    await statusOf(
      await send("DELETE", "/v1/runners/mac-deleted/copy", device),
    ),
  ).toBe("409 runner_not_removed")
  expect(await listed(device, gone.summary.id)).toBeDefined()
  // The same rule takes its commands: a send waits, with no 409.
  const repaired = createOn("mac-deleted")
  expect(await (await postCommand(device, repaired)).json()).toEqual({
    command: repaired.id,
    state: "waiting",
  })

  expect((await remove()).status).toBe(204)
  const deleted = await send("DELETE", "/v1/runners/mac-deleted/copy", device)
  expect(deleted.status).toBe(204)
  expect(await listed(device, gone.summary.id)).toBeUndefined()
  expect(await listed(device, kept.summary.id)).toBeDefined()
  expect(
    await statusOf(await send("DELETE", "/v1/runners/mac-none/copy", device)),
  ).toBe("404 not_found")
  keptLine.close()
})

type RunnerCard = {
  id: string
  waiting: number
  waitingThreads: { thread: string; title: string | null }[]
}

// Bug: the Machines card of one Mac says "2 messages wait", or links a
// thread, for a message that waits for another Mac (hub copy issue 13).
test("the waiting count of a runner card counts only the waiting commands of that runner", async () => {
  const device = await signIn(db)
  const titled = logOf("mac-a", 1, 1)
  titled.summary.title = "Fix the login"
  const other = logOf("mac-b", 1, 1)
  const a = await connect("mac-a", [titled])
  const b = await connect("mac-b", [other])
  await closeLine(a, device, "mac-a", titled.summary.id)
  await closeLine(b, device, "mac-b", other.summary.id)

  const toTitled = {
    id: crypto.randomUUID(),
    thread: titled.summary.id,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: "And the logout." },
    how: "auto",
  }
  const created = createOn("mac-a")
  for (const command of [toTitled, created, createOn("mac-b")]) {
    expect((await postCommand(device, command)).status).toBe(200)
  }

  const response = await send("GET", "/v1/runners", device)
  const { runners } = (await response.json()) as { runners: RunnerCard[] }
  const card = (id: string) => runners.find((each) => each.id === id)
  expect(card("mac-a")).toMatchObject({
    waiting: 2,
    waitingThreads: [
      { thread: titled.summary.id, title: "Fix the login" },
      { thread: created.thread, title: null },
    ],
  })
  expect(card("mac-b")?.waiting).toBe(1)
  expect(card("mac-b")?.waitingThreads).toHaveLength(1)
})

// Bug: one plan window that this hub cannot read, as from a newer runner,
// closes the line of the Mac and stops the copy of each of its threads, or
// hides the other windows from the phone (thread protocol spec 5.30).
test("a phone reads the plan limits of a Mac past one window that nobody can read", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-limits", 1, 1)
  const line = await connect("mac-limits", [thread])
  const week: PlanLimitWindow = {
    window: "seven_day",
    label: "Week",
    utilization: 0.41,
    resetsAt: 1_900_000_000,
    status: "allowed",
  }
  line.send({
    type: "machine",
    turns: 0,
    cpu: 0.1,
    memory: { used: 1, total: 2 },
    disk: { free: 1 },
    limits: [
      {
        provider: "claude",
        at: 1_899_990_000,
        windows: [week, { ...week, window: "month", status: "throttled" }],
      },
      { provider: "codex" },
    ],
  })
  const read = async () => {
    const response = await send("GET", "/v1/runners", device)
    const { runners } = hubRunnerListSchema.parse(await response.json())
    return runners.find((each) => each.id === "mac-limits")
  }
  for (let i = 0; i < 400 && !(await read())?.machine; i++) await Bun.sleep(5)
  const runner = await read()
  expect(runner?.open).toBe(true)
  expect(readPlanLimits(runner?.machine?.limits)).toEqual([
    { provider: "claude", at: 1_899_990_000, windows: [week] },
  ])
  // An older runner sends none.
  expect(readPlanLimits(undefined)).toEqual([])
  line.close()
})

// Bug: the phone shows a Mac as awake after the Mac slept, until the next
// write of one of its threads (hub copy issue 13).
test("a line that closes sends each copy of its runner again with the line closed", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-sleeps", 1, 1)
  const id = thread.summary.id
  const list = await openStream("/v1/threads/events", device)
  const line = await connect("mac-sleeps", [thread])
  const ownerOpen = (open: boolean) => (frame: Frame) => {
    const { summary } = frame.data as { summary: ThreadSummary }
    return summary.id === id && summary.owner?.open === open
  }
  // A frame at or past the last write of the copy, so no write of the line
  // that the close raced sends the line closed in place of the fix.
  const last = await readLastChange(db)
  const awake = await list.next("thread", {
    fits: (frame) => ownerOpen(true)(frame) && Number(frame.id) >= last,
  })
  line.close()
  await line.closed
  await list.next("thread", { after: awake.index, fits: ownerOpen(false) })
  list.close()
})

// Bug: a list stream that comes back with a cursor never learns that a line
// closed while it was away, so a phone shows a sleeping Mac as awake.
test("a list stream that comes back with a cursor gets the copies of a line that closed while it was away", async () => {
  const device = await signIn(db)
  const thread = logOf("mac-sleeps-away", 1, 1)
  const id = thread.summary.id
  const line = await connect("mac-sleeps-away", [thread])
  const first = await openStream("/v1/threads/events", device)
  await first.next("live")
  first.close()
  const cursor = await readLastChange(db)
  // The hub has the line closed, and woke no stream of it.
  await closeLine(line, device, "mac-sleeps-away", id)
  const again = await openStream(`/v1/threads/events?after=${cursor}`, device)
  await again.next("thread", {
    fits: (frame) => {
      const { summary } = frame.data as { summary: ThreadSummary }
      return summary.id === id && summary.owner?.open === false
    },
  })
  again.close()
})
