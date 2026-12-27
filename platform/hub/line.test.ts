// The line of a runner to the hub, end to end: a fake runner opens the real
// WebSocket of the server with a real runner credential, and the copy lands
// in a real Postgres (hub copy spec 5.2 to 5.6, sign-in spec 5.8).

import {
  HUB_FEATURES,
  type Entry,
  type Log,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, jest, test } from "bun:test"
import { join } from "node:path"

import { checkCredential } from "../access/credential"
import { raiseSeen, readCopy } from "../db/copy"
import { putHubFileRow } from "../db/hub-files"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { connectFakeRunner, type FakeThread } from "./fake-runner"
import {
  createLineServer,
  defaultLineCheck,
  LINE_HELLO_TIMEOUT_MS,
  LINE_MAX_PAYLOAD_BYTES,
  LINE_MAX_WAITING_FRAMES,
  LINE_PATH,
  type LineServer,
  type LineServerOptions,
  type LiveFrame,
} from "./line"
import { loadConfig, type Config } from "@/platform/config"
import { loadRegistry, type Registry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { wrappedDb } from "@/tests/support/faulty-db"
import { waitForLockWait } from "@/tests/support/lock-wait"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

let postgres: TestPostgres
let db: Db
let config: Config
let registry: Registry
let executor: Executor
let line: LineServer
let server: HttpServer
let url: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  // A hub that speaks versions 1 and 2 (hub copy spec 5.4).
  line = createLineServer({ db, versions: { min: 1, max: 2 }, log: () => {} })
  server = startServer({
    config,
    deps: {
      db,
      line,
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
  url = `ws://127.0.0.1:${server.port}${LINE_PATH}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

const hello = (runner: string, extra: Record<string, unknown> = {}) => ({
  type: "hello",
  version: 2,
  runner,
  name: "Test Mac",
  ...extra,
})

function threadOf(runner: string, turns: number, perTurn: number): FakeThread {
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
  for (let turn = 1; turn <= turns; turn++) {
    entries.push({
      seq: entries.length + 1,
      at: 1_000 + entries.length,
      turn: `turn-${turn}`,
      event: { type: "user.message", text: `Turn ${turn}.` },
    })
    for (let step = 1; step < perTurn; step++) {
      entries.push({
        seq: entries.length + 1,
        at: 1_000 + entries.length,
        turn: `turn-${turn}`,
        event: { type: "step.start", step, kind: "text" },
      })
    }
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
    firstAt: null,
    lastAt: null,
    seq: entries.length,
    archived: false,
  }
  return { log, summary }
}

// A server of its own, for a test that sets an option of the line server.
function ownServer(options: Omit<LineServerOptions, "db">, lineDb: Db = db) {
  const own = startServer({
    config,
    deps: {
      db,
      line: createLineServer({ db: lineDb, log: () => {}, ...options }),
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
  return { server: own, url: `ws://127.0.0.1:${own.port}${LINE_PATH}` }
}

// A close that does not come in 1s fails at once, not at the test timeout.
const withinOneSecond = <T>(closed: Promise<T>) =>
  Promise.race([closed, Bun.sleep(1000).then(() => "still open" as const)])

async function seenRow(thread: string) {
  const rows = await db.query<{ seq: number }>(
    "SELECT seq FROM thread_seen WHERE thread_id = $1",
    [thread],
  )
  return rows[0]?.seq ?? null
}

async function runnerRow(id: string) {
  const rows = await db.query<{ version: number; heard_at: Date }>(
    "SELECT version, heard_at FROM hub_runners WHERE id = $1",
    [id],
  )
  return rows[0] ?? null
}

// Bug: the copy of a thread on the hub differs from the log on the Mac, so
// the phone shows a thread that is not the one the owner ran.
test("a copy of a log of three turns differs from the log", async () => {
  const credential = await signIn(db, { runner: "mac-copy" })
  // 751 entries: more than one batch of 500.
  const thread = threadOf("mac-copy", 3, 250)
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-copy"),
    threads: [thread],
  })
  const last = thread.log.entries.length
  await runner.next("ack", (ack) => ack.seq === last)
  expect(await readCopy(db, thread.summary.id)).toEqual(thread.log)
  expect(await runnerRow("mac-copy")).toMatchObject({ version: 2 })
  runner.close()
})

// Bug: a second line of the same runner leaves two lines open, so two lines
// write one copy and a command can go down the stale one (rule 2).
test("a second line of the same runner leaves two lines open", async () => {
  const credential = await signIn(db, { runner: "mac-twice" })
  const options = {
    authorization: credential.authorization,
    hello: hello("mac-twice"),
  }
  const first = await connectFakeRunner(url, options)
  await first.next("welcome")
  const second = await connectFakeRunner(url, options)
  await second.next("welcome")
  expect(await first.closed).toEqual({ code: 4409, reason: "replaced" })
  expect(line.isOpen("mac-twice")).toBe(true)
  second.close()
})

// Bug: a frame before welcome changes the copy, so a runner skips the check
// of its hello and writes threads.
test("a frame before welcome changes the copy", async () => {
  const credential = await signIn(db, { runner: "mac-early" })
  const thread = threadOf("mac-early", 1, 2)
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: null,
  })
  runner.send({
    type: "index",
    threads: [
      {
        thread: thread.summary.id,
        log: thread.log.id,
        seq: thread.summary.seq,
        summary: thread.summary,
      },
    ],
  })
  expect(await runner.closed).toEqual({ code: 4400, reason: "frame_invalid" })
  expect(await readCopy(db, thread.summary.id)).toBeNull()
  expect(await runnerRow("mac-early")).toBeNull()
})

// Bug: a frame that fails its schema after welcome is stored or skipped, so
// a broken runner writes a copy that no reader can parse.
test("a frame that fails its schema after welcome keeps the line open", async () => {
  const credential = await signIn(db, { runner: "mac-bad-frame" })
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-bad-frame"),
  })
  await runner.next("welcome")
  runner.send({ type: "entries", thread: "not-a-uuid", log: "x", entries: [] })
  expect(await runner.closed).toEqual({ code: 4400, reason: "frame_invalid" })
})

// Bug: the hub refuses a runner that speaks an older version it still
// speaks, or welcomes one that speaks only a newer version (spec 5.4).
test("a runner that speaks only 3 gets a welcome", async () => {
  const old = await signIn(db, { runner: "mac-v1" })
  const oldRunner = await connectFakeRunner(url, {
    authorization: old.authorization,
    hello: hello("mac-v1", { version: 1 }),
  })
  expect(await oldRunner.next("welcome")).toMatchObject({ version: 1 })
  oldRunner.close()

  const newer = await signIn(db, { runner: "mac-v3" })
  const newRunner = await connectFakeRunner(url, {
    authorization: newer.authorization,
    hello: hello("mac-v3", { version: 3, versions: { min: 3, max: 3 } }),
  })
  expect(await newRunner.closed).toEqual({
    code: 4426,
    reason: "version_runner",
  })
  expect(newRunner.received).toEqual([])
})

// Bug: the welcome does not name the hub, so a runner that checks the id in
// its hub.json refuses every line (sign-in spec 5.8).
test("the welcome does not name the hub", async () => {
  const credential = await signIn(db, { runner: "mac-hub-id" })
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-hub-id"),
  })
  const info = await fetch(`http://127.0.0.1:${server.port}/v1/info`)
  const { id } = (await info.json()) as { id: string }
  expect(await runner.next("welcome")).toEqual({
    type: "welcome",
    version: 2,
    hub: id,
    features: Object.values(HUB_FEATURES),
  })
  runner.close()
})

// Bug: a runner credential opens the line of another runner, so a stolen
// credential of one Mac writes the threads of another (sign-in spec 5.8).
test("a runner credential opens the line of another runner", async () => {
  await signIn(db, { runner: "mac-victim" })
  const thief = await signIn(db, { runner: "mac-thief" })
  const runner = await connectFakeRunner(url, {
    authorization: thief.authorization,
    hello: hello("mac-victim"),
  })
  expect(await withinOneSecond(runner.closed)).toEqual({
    code: 4403,
    reason: "runner_mismatch",
  })
  expect(runner.received).toEqual([])
  expect(await runnerRow("mac-victim")).toBeNull()
})

// Bug: the line opens with no credential, or with a device credential, so
// anyone who reaches the hub can write a copy (sign-in spec 5.9).
test("an upgrade with no credential or a device credential opens the line", async () => {
  const device: SignedIn = await signIn(db)
  const upgrade = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${server.port}${LINE_PATH}`, {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      },
    })
  expect((await upgrade({})).status).toBe(401)
  expect((await upgrade({ Authorization: device.authorization })).status).toBe(
    403,
  )
})

// Bug: a message over the limit is taken, so one runner can hold many MB of
// hub memory with each frame (spec 5.2).
test("a message over 4 MB keeps the line open", async () => {
  const credential = await signIn(db, { runner: "mac-big" })
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-big"),
  })
  await runner.next("welcome")
  runner.sendText(
    JSON.stringify({ type: "ping", pad: "x".repeat(LINE_MAX_PAYLOAD_BYTES) }),
  )
  // Bun 1.4.3 sends 1009 and ends the socket at once, so the runner sees
  // 1009 when the close frame comes first and 1006 when the end comes first.
  expect([1006, 1009]).toContain((await runner.closed).code)
  expect(line.isOpen("mac-big")).toBe(false)
})

// Bug: an app stream of a watched thread gets no deltas, or gets the deltas
// that another runner sends for that thread (spec 5.6).
test("a watched thread gets the deltas of another runner", async () => {
  const owner = await signIn(db, { runner: "mac-watched" })
  const other = await signIn(db, { runner: "mac-other" })
  const thread = threadOf("mac-watched", 1, 2)
  const runner = await connectFakeRunner(url, {
    authorization: owner.authorization,
    hello: hello("mac-watched"),
    threads: [thread],
  })
  const id = thread.summary.id
  await runner.next("ack", (ack) => ack.seq === thread.summary.seq)
  const stranger = await connectFakeRunner(url, {
    authorization: other.authorization,
    hello: hello("mac-other"),
  })
  await stranger.next("welcome")

  const got: LiveFrame[] = []
  const first = line.watch(id, (frame) => got.push(frame))
  const second = line.watch(id, () => {})
  await runner.next("watch", (watch) => watch.thread === id && watch.watched)
  const delta = (text: string) => ({
    type: "delta",
    thread: id,
    turn: "turn-2",
    event: { type: "text.delta", step: 1, text, stored: false },
  })
  stranger.send(delta("from another Mac"))
  runner.send(delta("from the owner"))
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(got.map((frame) => frame.type === "delta" && frame.event)).toEqual([
    { type: "text.delta", step: 1, text: "from the owner", stored: false },
  ])

  first()
  expect(
    runner.received.filter((frame) => frame.type === "watch"),
  ).toHaveLength(1)
  second()
  await runner.next("watch", (watch) => watch.thread === id && !watch.watched)
  runner.close()
  stranger.close()
})

// Bug: a runner raises the seen mark of a thread of another runner, so a
// thread shows as read on the phone that the owner never read.
test("a runner raises the seen mark of a thread of another runner", async () => {
  const owner = await signIn(db, { runner: "mac-seen" })
  const other = await signIn(db, { runner: "mac-seen-other" })
  const thread = threadOf("mac-seen", 1, 4)
  const runner = await connectFakeRunner(url, {
    authorization: owner.authorization,
    hello: hello("mac-seen"),
    threads: [thread],
  })
  const id = thread.summary.id
  await runner.next("ack", (ack) => ack.seq === thread.summary.seq)
  const stranger = await connectFakeRunner(url, {
    authorization: other.authorization,
    hello: hello("mac-seen-other"),
  })
  await stranger.next("welcome")

  stranger.send({ type: "seen", thread: id, seq: 3 })
  stranger.send({ type: "ping" })
  await stranger.next("pong")
  expect(await seenRow(id)).toBeNull()

  runner.send({ type: "seen", thread: id, seq: 2 })
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(await seenRow(id)).toBe(2)
  runner.close()
  stranger.close()
})

// Bug: a stop of the hub ends each line with 1006, which tells the runner
// nothing, so it cannot tell a restart from a dead network (spec 5.2).
test("a stop of the hub ends each line with no code", async () => {
  const own = startServer({
    config,
    deps: {
      db,
      line: createLineServer({ db, log: () => {} }),
      engine: engineRoutes({ config, registry, db, executor }),
    },
    port: 0,
  })
  const credential = await signIn(db, { runner: "mac-restart" })
  const runner = await connectFakeRunner(
    `ws://127.0.0.1:${own.port}${LINE_PATH}`,
    { authorization: credential.authorization, hello: hello("mac-restart") },
  )
  await runner.next("welcome")
  await own.stop()
  expect(await runner.closed).toEqual({ code: 1001, reason: "restart" })
})

// Bug: a thread that the owner read on the phone shows as new on the Mac
// after the line connects again (protocol spec 5.16).
test("a runner that connects again misses the larger seen mark of the hub", async () => {
  const credential = await signIn(db, { runner: "mac-seen-later" })
  const thread = threadOf("mac-seen-later", 1, 4)
  const options = {
    authorization: credential.authorization,
    hello: hello("mac-seen-later"),
    threads: [thread],
  }
  const id = thread.summary.id
  const first = await connectFakeRunner(url, options)
  await first.next("ack", (ack) => ack.seq === thread.summary.seq)
  first.close()
  await first.closed
  // A device raises the mark on the hub while the Mac is away.
  expect(await raiseSeen(db, id, 3)).toEqual({ seq: 3, raised: true })

  const again = await connectFakeRunner(url, options)
  expect(await again.next("seen", (seen) => seen.thread === id)).toEqual({
    type: "seen",
    thread: id,
    seq: 3,
  })
  again.close()
})

// Bug: the hub listed no file of its copies after `welcome`, so a file that
// the runner sent before the line dropped, or a thread copied before the
// file sender, never reached it. A list that named the files the hub holds
// would send their bytes again at each connect.
test("a reconnect lists the files of the copies that the hub lacks, and only those", async () => {
  const runner = "mac-files-missing"
  const credential = await signIn(db, { runner })
  const thread = threadOf(runner, 1, 1)
  const held = "a".repeat(64)
  const lacked = "b".repeat(64)
  const last = thread.log.entries.length
  for (const [at, id] of [held, lacked].entries()) {
    thread.log.entries.push({
      seq: last + at + 1,
      at: 2_000 + at,
      turn: "turn-1",
      event: {
        type: "user.message",
        text: "Look at this.",
        attachments: [{ id, name: "photo.png", kind: "image", bytes: 10 }],
      },
    })
  }
  thread.summary.seq = thread.log.entries.length
  const options = {
    authorization: credential.authorization,
    hello: hello(runner),
    threads: [thread],
  }
  const first = await connectFakeRunner(url, options)
  await first.next("ack", (ack) => ack.seq === thread.summary.seq)
  first.close()
  await first.closed
  // The runner sent one file before the drop.
  await putHubFileRow(db, {
    sha256: held,
    bytes: 10,
    mediaType: "image/png",
    name: "photo.png",
  })

  const again = await connectFakeRunner(url, options)
  expect(await again.next("files")).toEqual({ type: "files", ids: [lacked] })
  again.close()
})

// Bug: the owner reads a thread on the Mac past the end of the copy of the
// hub, which lags the log, and the phone shows the thread as new (protocol
// spec 5.16: the hub does not limit a mark of the runner by its copy).
test("the hub cuts a seen mark of the runner down to its copy", async () => {
  const credential = await signIn(db, { runner: "mac-seen-ahead" })
  const thread = threadOf("mac-seen-ahead", 1, 4)
  const id = thread.summary.id
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-seen-ahead"),
    threads: [{ ...thread, summary: { ...thread.summary, seenSeq: 3 } }],
  })
  await runner.next("ack", (ack) => ack.seq === thread.summary.seq)
  // The `index` carried the mark of the runner.
  expect(await seenRow(id)).toBe(3)

  // The log of the runner is at 9 now, and the copy still ends at 5.
  runner.send({ type: "seen", thread: id, seq: 9 })
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(await seenRow(id)).toBe(9)
  runner.close()
})

// Bug: one thread with a seen mark past the Postgres integer closes the line
// with 1011 on each connect, and the runner loses the line for every thread.
test("a seen mark too large for the hub closes the line", async () => {
  const credential = await signIn(db, { runner: "mac-seen-huge" })
  const huge = threadOf("mac-seen-huge", 1, 2)
  const good = threadOf("mac-seen-huge", 1, 4)
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-seen-huge"),
    threads: [
      { ...huge, summary: { ...huge.summary, seenSeq: 2 ** 31 } },
      { ...good, summary: { ...good.summary, seenSeq: 3 } },
    ],
  })
  await runner.next("ack", (ack) => ack.thread === good.summary.id)
  runner.send({ type: "seen", thread: huge.summary.id, seq: 2 ** 31 })
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(await seenRow(good.summary.id)).toBe(3)
  expect(await seenRow(huge.summary.id)).toBeNull()
  runner.close()
})

// Counts the frames of one type that the runner got. A test that sends a
// ping waits for one more pong than it had.
const count = (
  runner: { received: readonly { type: string }[] },
  type: string,
) => runner.received.filter((frame) => frame.type === type).length

async function stateSeqRow(thread: string) {
  const rows = await db.query<{ state_seq: number }>(
    "SELECT state_seq FROM thread_copies WHERE thread_id = $1",
    [thread],
  )
  return rows[0]?.state_seq ?? null
}

// Bug: one state with a seq past the Postgres integer closes the line with
// 1011, and the runner loses the line for every thread.
test("a state seq too large for the hub closes the line", async () => {
  const credential = await signIn(db, { runner: "mac-state-huge" })
  const thread = threadOf("mac-state-huge", 1, 2)
  const id = thread.summary.id
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-state-huge"),
    threads: [thread],
  })
  await runner.next("ack", (ack) => ack.seq === thread.summary.seq)
  const state = (seq: number) => ({
    type: "state",
    thread: id,
    seq,
    state: {
      state: "idle",
      can: { send: false, cancel: false, approvals: false, attachments: false },
      options: [],
      queued: [],
    },
  })
  runner.send(state(2 ** 31))
  runner.send(state(2))
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(await stateSeqRow(id)).toBe(2)
  expect(line.isOpen("mac-state-huge")).toBe(true)
  runner.close()
})

// Bug: the hub stores a state with no slash commands, because it dropped its
// copy after the runner sent the list. The slash menu of the phone is then
// empty until the list changes.
test("the hub stores a state without its slash commands", async () => {
  const credential = await signIn(db, { runner: "mac-commands" })
  const thread = threadOf("mac-commands", 1, 2)
  const { id, seq } = thread.summary
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-commands"),
    threads: [thread],
  })
  await runner.next("ack", (ack) => ack.seq === seq)
  const info = {
    can: { send: false, cancel: false, approvals: false, attachments: false },
    options: [],
    queued: [],
  }
  const stored = async () => {
    const rows = await db.query<{ state: unknown }>(
      "SELECT state FROM thread_copies WHERE thread_id = $1",
      [id],
    )
    return rows[0]?.state ?? null
  }
  /** Sends a state, and waits until the hub read it. */
  const state = async (fields: Record<string, unknown>) => {
    const pongs = () => runner.received.filter((each) => each.type === "pong")
    const before = pongs().length
    runner.send({
      type: "state",
      thread: id,
      seq,
      state: { ...info, ...fields },
    })
    runner.send({ type: "ping" })
    await runner.next("pong", () => pongs().length > before)
  }
  const wants = () =>
    runner.received.filter((each) => each.type === "want" && each.seq === 0)
  const asked = wants().length

  await state({ state: "running", commandsKept: true })
  expect(await stored()).toBeNull()
  expect(wants()).toHaveLength(asked + 1)

  const commands = [{ name: "plan", description: "Plan.", source: "agent" }]
  await state({ state: "running", commands })
  await state({ state: "idle", commandsKept: true })
  expect(await stored()).toEqual({ ...info, state: "idle", commands })

  // An empty list is a list: it takes the last one away.
  await state({ state: "idle", commands: [] })
  await state({ state: "running", commandsKept: true })
  expect(await stored()).toEqual({ ...info, state: "running", commands: [] })
  expect(wants()).toHaveLength(asked + 1)
  runner.close()
})

// Bug: one state with a `since` that the bigint column cannot hold closes
// the line with 1011, and the runner loses the line for every thread.
test("a state since that is not a whole number closes the line", async () => {
  const credential = await signIn(db, { runner: "mac-since-bad" })
  const thread = threadOf("mac-since-bad", 1, 2)
  const id = thread.summary.id
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-since-bad"),
    threads: [thread],
  })
  await runner.next("ack", (ack) => ack.seq === thread.summary.seq)
  const state = (seq: number, since: number) => ({
    type: "state",
    thread: id,
    seq,
    since,
    state: {
      state: "idle",
      can: { send: false, cancel: false, approvals: false, attachments: false },
      options: [],
      queued: [],
    },
  })
  runner.send(state(1, 1.5))
  runner.send(state(1, 1e21))
  runner.send(state(2, 1_700_000_000_000))
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(await stateSeqRow(id)).toBe(2)
  expect(line.isOpen("mac-since-bad")).toBe(true)
  runner.close()
})

// Bug: one entry with an `at` that is not a whole number closes the line
// with 1011 on each connect, and the runner loses the line for every
// thread.
test("an entry at that is not a whole number closes the line", async () => {
  const credential = await signIn(db, { runner: "mac-at-fraction" })
  // Two entries: the start of the thread and one message.
  const bad = threadOf("mac-at-fraction", 1, 1)
  const good = threadOf("mac-at-fraction", 1, 4)
  const fraction: FakeThread = {
    ...bad,
    log: {
      ...bad.log,
      entries: bad.log.entries.map((entry) =>
        entry.seq === 2 ? { ...entry, at: 1.5 } : entry,
      ),
    },
  }
  // The bad thread comes first, so the hub reads its batch before the batch
  // of the good one.
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-at-fraction"),
    threads: [fraction, good],
  })
  await runner.next(
    "ack",
    (ack) => ack.thread === good.summary.id && ack.seq === good.summary.seq,
  )
  expect(await readCopy(db, good.summary.id)).toEqual(good.log)
  // The copy of the bad thread stops at the index: it takes no entry.
  expect(await readCopy(db, bad.summary.id)).toEqual({
    id: bad.log.id,
    entries: [],
  })
  expect(line.isOpen("mac-at-fraction")).toBe(true)
  runner.close()
})

// Bug: U+0000 in the name of a hello, in a log id, or in the turn or the
// type of an entry closes the line with 1011 on each connect: Postgres
// refuses the byte in a text column, and the runner loses the line for every
// thread.
test("U+0000 in a runner name, a log id or an entry closes the line", async () => {
  const credential = await signIn(db, { runner: "mac-nul" })
  const turnNul = threadOf("mac-nul", 1, 1)
  const typeNul = threadOf("mac-nul", 1, 1)
  const logNul = threadOf("mac-nul", 1, 1)
  const good = threadOf("mac-nul", 1, 4)
  const withSecond = (thread: FakeThread, change: object): FakeThread => ({
    ...thread,
    log: {
      ...thread.log,
      entries: thread.log.entries.map((entry) =>
        entry.seq === 2 ? { ...entry, ...change } : entry,
      ),
    },
  })
  const runner = await connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: hello("mac-nul", { name: "Mac\u0000 nul" }),
    threads: [
      withSecond(turnNul, { turn: "turn\u0000-1" }),
      withSecond(typeNul, { event: { type: "note\u0000" } }),
      { ...logNul, log: { ...logNul.log, id: "log\u0000-1" } },
      good,
    ],
  })
  await runner.next(
    "ack",
    (ack) => ack.thread === good.summary.id && ack.seq === good.summary.seq,
  )
  expect(await readCopy(db, good.summary.id)).toEqual(good.log)
  for (const bad of [turnNul, typeNul]) {
    expect(await readCopy(db, bad.summary.id)).toEqual({
      id: bad.log.id,
      entries: [],
    })
  }
  expect(await readCopy(db, logNul.summary.id)).toBeNull()
  const [runnerRow] = await db.query<{ name: string }>(
    "SELECT name FROM hub_runners WHERE id = 'mac-nul'",
  )
  expect(runnerRow?.name).toBe("Mac nul")
  // A new log for a thread that the hub holds: the hub would drop the copy
  // and write the new log id.
  runner.send({
    type: "entries",
    thread: good.summary.id,
    log: "log\u0000-2",
    entries: good.log.entries.slice(0, 1),
  })
  runner.send({ type: "ping" })
  await runner.next("pong")
  expect(await readCopy(db, good.summary.id)).toEqual(good.log)
  expect(line.isOpen("mac-nul")).toBe(true)
  runner.close()
})

// Bug: two runners index the same new thread at once. The line of the one
// whose insert lost takes the thread, so the hub sends it `watch` and drops
// the text deltas of the real owner.
test("the runner that lost the race for a new thread gets watch", async () => {
  const a = await signIn(db, { runner: "mac-race-a" })
  const b = await signIn(db, { runner: "mac-race-b" })
  const thread = threadOf("mac-race-a", 1, 2)
  const id = thread.summary.id
  // Runner A opened a line before, so it has its row.
  await db.query(
    "INSERT INTO hub_runners (id, name, version) VALUES ('mac-race-a', 'Mac A', 2)",
  )
  // The insert of runner A is in flight: it has not committed.
  const client = await db.pool.connect()
  try {
    await client.query("BEGIN")
    await client.query(
      "INSERT INTO thread_copies (thread_id, runner_id, log_id, summary) VALUES ($1, 'mac-race-a', $2, $3)",
      [id, thread.log.id, JSON.stringify(thread.summary)],
    )
    const loser = await connectFakeRunner(url, {
      authorization: b.authorization,
      hello: hello("mac-race-b"),
      threads: [
        { ...thread, summary: { ...thread.summary, runner: "mac-race-b" } },
      ],
    })
    // The insert of runner B read no row, and waits on the insert of A.
    await waitForLockWait(db)
    await client.query("COMMIT")
    loser.send({ type: "ping" })
    await loser.next("pong")

    const unwatch = line.watch(id, () => {})
    const owner = await connectFakeRunner(url, {
      authorization: a.authorization,
      hello: hello("mac-race-a"),
      threads: [thread],
    })
    await owner.next("watch", (watch) => watch.thread === id && watch.watched)
    loser.send({ type: "ping" })
    await loser.next("pong", () => count(loser, "pong") >= 2)
    expect(loser.received.filter((frame) => frame.type === "watch")).toEqual([])
    unwatch()
    owner.close()
    loser.close()
  } finally {
    // A client left in a transaction would break the next test that the
    // pool gives it to.
    await client.query("ROLLBACK")
    client.release()
  }
})

// Bug: a Mac whose line stays up for 30 days gets a 401 on its next connect,
// and the app says that the hub removed it (sign-in spec 5.2).
test("a line that stays open for 30 days loses its credential", async () => {
  const day = 24 * 60 * 60 * 1000
  const start = Date.now()
  let clock = start
  const own = ownServer({ now: () => new Date(clock) })
  const credential = await signIn(db, { runner: "mac-long" })
  const runner = await connectFakeRunner(own.url, {
    authorization: credential.authorization,
    hello: hello("mac-long"),
  })
  await runner.next("welcome")

  clock = start + 29 * day
  // The hub writes the last use after the frame that it follows, so the
  // pong of the second ping comes after the write.
  runner.send({ type: "ping" })
  runner.send({ type: "ping" })
  await runner.next(
    "pong",
    () => runner.received.filter((frame) => frame.type === "pong").length >= 2,
  )
  expect(
    await checkCredential(db, credential.secret, {
      now: new Date(start + 31 * day),
    }),
  ).not.toBeNull()
  runner.close()
  await own.server.stop()
})

// Bug: a socket that never sends `hello` stays open for good, and one
// credential holds as many of them as it opens (spec 5.2).
test("a socket that never sends hello stays open", async () => {
  const credential = await signIn(db, { runner: "mac-silent" })
  jest.useFakeTimers()
  try {
    const runner = await connectFakeRunner(url, {
      authorization: credential.authorization,
      hello: null,
    })
    jest.advanceTimersByTime(LINE_HELLO_TIMEOUT_MS)
    expect(await runner.closed).toEqual({ code: 4408, reason: "hello_timeout" })
  } finally {
    jest.useRealTimers()
  }
})

// Bug: a runner that sends frames faster than the hub reads them fills the
// memory of the hub, 4 MB for each frame (spec 5.2).
test("a runner that sends faster than the hub reads holds its frames in memory", async () => {
  // The check of `hello` waits, so each frame after it waits to be read.
  const gate = Promise.withResolvers<void>()
  const own = ownServer({
    check: async (credential, frame) => {
      await gate.promise
      return defaultLineCheck(credential, frame)
    },
  })
  const credential = await signIn(db, { runner: "mac-flood" })
  const runner = await connectFakeRunner(own.url, {
    authorization: credential.authorization,
    hello: hello("mac-flood"),
  })
  for (let frame = 0; frame < LINE_MAX_WAITING_FRAMES; frame++) {
    runner.send({ type: "ping" })
  }
  expect(await runner.closed).toEqual({ code: 1013, reason: "busy" })
  expect(runner.received).toEqual([])
  gate.resolve()
  await own.server.stop()
})

// The hub copies the frames that wait on a line in one transaction. A reply
// or a pong that left before the commit would tell the runner that a frame
// is safe when a failed commit then drops it.
test("each reply and pong leaves after its commit, in frame order", async () => {
  let holding = false
  const held: (() => void)[] = []
  let commitWait: (() => void) | null = null
  const lineDb = wrappedDb(db, async (text, _values, send) => {
    if (holding && text === "COMMIT") {
      const gate = Promise.withResolvers<void>()
      held.push(gate.resolve)
      commitWait?.()
      await gate.promise
    }
    return send()
  })
  const heldCommit = async () => {
    while (held.length === 0) {
      await new Promise<void>((resolve) => {
        commitWait = resolve
      })
    }
    commitWait = null
    return held.shift() ?? (() => {})
  }
  const own = ownServer({}, lineDb)
  const credential = await signIn(db, { runner: "mac-order" })
  const thread = threadOf("mac-order", 1, 2)
  const id = thread.summary.id
  const runner = await connectFakeRunner(own.url, {
    authorization: credential.authorization,
    hello: hello("mac-order"),
    threads: [thread],
  })
  const last = thread.summary.seq
  await runner.next("ack", (ack) => ack.thread === id && ack.seq === last)
  const before = runner.received.length
  const replies = () => runner.received.slice(before)
  const state = (seq: number) => ({
    type: "state",
    thread: id,
    seq,
    state: {
      state: "idle",
      can: { send: false, cancel: false, approvals: false, attachments: false },
      options: [],
      queued: [],
    },
  })

  holding = true
  // The commit of this frame holds the line, so the next four wait in the
  // inbox and go in one transaction.
  runner.send(state(last))
  const first = await heldCommit()
  const added: Entry[] = [1, 2].map((step) => ({
    seq: last + step,
    at: 2_000 + step,
    turn: "turn-2",
    event: { type: "user.message", text: `Added ${step}.` },
  }))
  runner.send({
    type: "entries",
    thread: id,
    log: thread.log.id,
    entries: added,
  })
  runner.send({ type: "ping" })
  runner.send(state(last + 2))
  runner.send({ type: "ping" })
  await Bun.sleep(100)
  first()
  const second = await heldCommit()
  await Bun.sleep(100)
  expect(replies()).toEqual([])
  holding = false
  second()
  await runner.next("pong", () => replies().length >= 3)
  expect(replies()).toEqual([
    { type: "ack", thread: id, log: thread.log.id, seq: last + 2 },
    { type: "pong" },
    { type: "pong" },
  ])
  const [row] = await db.query<{ seq: number; state_seq: number }>(
    "SELECT seq, state_seq FROM thread_copies WHERE thread_id = $1",
    [id],
  )
  expect(row).toEqual({ seq: last + 2, state_seq: last + 2 })
  runner.close()
  await own.server.stop()
})
