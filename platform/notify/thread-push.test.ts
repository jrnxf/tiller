// The push of runner threads (hub copy spec 5.11, issue 12). A fake runner
// copies its threads down the real line into a real Postgres, and the push
// watch hears each write through the bus, as in the service.
//
// A test that expects no push ends with a new fact on the same thread and
// waits for its push. The checks of one thread run in order. The rename test
// also waits for the hub ack of the rename: the ack proves that the bus fired
// for the rename.

import {
  type Entry,
  PROTOCOL_VERSION,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { setThreadEndPush } from "../db/push"
import { startServer, type HttpServer } from "../http/server"
import {
  connectFakeRunner,
  type FakeLineRunner,
  type FakeThread,
} from "../hub/fake-runner"
import { createLineServer, LINE_PATH, type LineServer } from "../hub/line"
import { startThreadPush } from "./thread-push"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn } from "@/platform/testing/sign-in"

import type { Notification } from "./channel"

let postgres: TestPostgres
let db: Db
let line: LineServer
let server: HttpServer
let url: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  line = createLineServer({ db, log: () => {} })
  server = startServer({
    config,
    deps: {
      db,
      line,
    },
    port: 0,
  })
  url = `ws://127.0.0.1:${server.port}${LINE_PATH}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await db?.close()
  await postgres?.stop()
})

const HOUR = 60 * 60 * 1000

// --- A log and its summary --------------------------------------------------

type Event = Entry["event"]

const approval = (id: string, toolName: string): Event => ({
  type: "approval",
  id,
  step: 1,
  toolName,
  toolUseId: `use-${id}`,
  input: {},
  reason: null,
  question: `Run ${toolName}?`,
  effect: "",
  fields: [],
  body: null,
})
const answered = (id: string): Event => ({
  type: "approval.update",
  id,
  state: "approved",
  note: null,
})
const result = (status: "success" | "error"): Event => ({
  type: "result",
  status,
  subtype: status,
})

/** A thread of `runner` whose log holds `events`, each at its time. */
function threadOf(
  runner: string,
  title: string,
  events: readonly { at: number; event: Event }[],
  summary: Pick<ThreadSummary, "state" | "needsYou">,
): FakeThread {
  const id = crypto.randomUUID()
  const entries: Entry[] = [
    {
      seq: 1,
      at: events[0]?.at ?? Date.now(),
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
  for (const { at, event } of events) {
    entries.push({ seq: entries.length + 1, at, turn: "turn-1", event })
  }
  return {
    log: { id: `log-${id}`, entries },
    summary: {
      id,
      runner,
      title,
      ...summary,
      place: {},
      provider: "claude",
      model: "model",
      firstAt: null,
      lastAt: null,
      seq: entries.length,
      archived: false,
    },
  }
}

/**
 * The runner writes `events` to the log of `thread` and sends its new
 * summary, as a runner does after each change.
 */
function append(
  runner: FakeLineRunner,
  thread: FakeThread,
  events: readonly Event[],
  summary: Pick<ThreadSummary, "state" | "needsYou">,
  at = Date.now(),
): void {
  for (const event of events) {
    thread.log.entries.push({
      seq: thread.log.entries.length + 1,
      at,
      turn: "turn-2",
      event,
    })
  }
  const seq = thread.log.entries.length
  Object.assign(thread.summary, summary, { seq })
  runner.send({
    type: "index",
    threads: [
      {
        thread: thread.summary.id,
        log: thread.log.id,
        seq,
        summary: thread.summary,
      },
    ],
  })
}

/** The owner answers the open card, and the agent asks for `toolName`. */
function nextApproval(
  runner: FakeLineRunner,
  thread: FakeThread,
  open: string,
  toolName: string,
): void {
  append(runner, thread, [answered(open), approval(toolName, toolName)], {
    state: "waiting",
    needsYou: true,
  })
}

// --- The channel ------------------------------------------------------------

function fakeChannel() {
  const sent: Notification[] = []
  const waits = new Set<() => void>()
  return {
    sent,
    channel: {
      name: "fake",
      send(notification: Notification) {
        sent.push(notification)
        for (const wake of waits) wake()
        return Promise.resolve()
      },
    },
    /** Waits for a push that fits. */
    waitFor(fits: (notification: Notification) => boolean): Promise<void> {
      return new Promise((resolve) => {
        const wake = () => {
          if (!sent.some(fits)) return
          waits.delete(wake)
          resolve()
        }
        waits.add(wake)
        wake()
      })
    },
  }
}

const pushOf = (n: Notification) => `${n.title}: ${n.body}`

/**
 * Waits until the hub claimed the push of the entry `seq` of `thread`. It
 * fails after 2s, so a test that never claims fails at once and leaves no
 * watch that takes the claims of the next test.
 */
async function claimed(thread: FakeThread, seq: number): Promise<void> {
  const key = `entry:${thread.log.id}:${seq}`
  const until = Date.now() + 2_000
  while (Date.now() < until) {
    const rows = await db.query(
      "SELECT 1 FROM thread_push_claims WHERE thread_id = $1 AND key = $2",
      [thread.summary.id, key],
    )
    if (rows.length > 0) return
    await Bun.sleep(10)
  }
  throw new Error(`The hub claimed no push of ${key}.`)
}

async function connect(runner: string, threads: FakeThread[]) {
  const credential = await signIn(db, { runner })
  return connectFakeRunner(url, {
    authorization: credential.authorization,
    hello: {
      type: "hello",
      version: PROTOCOL_VERSION,
      runner,
      name: "Test Mac",
    },
    threads,
  })
}

// --- Through the line -------------------------------------------------------

// Bug: the hub restarts, the runner copies the same batch again, and the
// phone buzzes a second time for an approval that it showed already.
test("a replayed batch pushes the same fact twice", async () => {
  const fake = fakeChannel()
  const thread = threadOf(
    "mac-replay",
    "Replay",
    [{ at: Date.now(), event: approval("pr.open", "pr.open") }],
    { state: "waiting", needsYou: true },
  )
  let watch = startThreadPush({
    db,
    line,
    channel: fake.channel,
    log: () => {},
  })
  const first = await connect("mac-replay", [thread])
  await fake.waitFor((n) => n.body === "Wants to run pr.open")
  first.close()
  await first.closed
  await watch.stop()

  // A new hub process: the claims in Postgres are all that it knows.
  watch = startThreadPush({ db, line, channel: fake.channel, log: () => {} })
  try {
    const again = await connect("mac-replay", [thread])
    await again.next("ack")
    nextApproval(again, thread, "pr.open", "pr.merge")
    await fake.waitFor((n) => n.body === "Wants to run pr.merge")
    expect(fake.sent.map(pushOf)).toEqual([
      "Replay: Wants to run pr.open",
      "Replay: Wants to run pr.merge",
    ])
    expect(fake.sent[0]?.url).toBe(`/threads/${thread.summary.id}`)
    again.close()
  } finally {
    await watch.stop()
  }
})

// Bug: the owner looks at a thread on the phone, and the phone still
// buzzes for it, or buzzes later for what the owner saw.
test("a thread that an app streams still pushes", async () => {
  const fake = fakeChannel()
  const thread = threadOf(
    "mac-watched",
    "Watched",
    [{ at: Date.now(), event: approval("git.push", "git.push") }],
    { state: "waiting", needsYou: true },
  )
  const watch = startThreadPush({
    db,
    line,
    channel: fake.channel,
    log: () => {},
  })
  try {
    const unwatch = line.watch(thread.summary.id, () => {})
    const runner = await connect("mac-watched", [thread])
    // The check claims the approval while the stream is open.
    await claimed(thread, 2)
    unwatch()
    // The stream closed. The same fact comes again, as on a new line.
    append(runner, thread, [], { state: "waiting", needsYou: true })
    nextApproval(runner, thread, "git.push", "pr.open")
    await fake.waitFor((n) => n.body === "Wants to run pr.open")
    expect(fake.sent.map(pushOf)).toEqual(["Watched: Wants to run pr.open"])
    runner.close()
  } finally {
    await watch.stop()
  }
})

// Bug: the provider of a stopped thread is gone, the owner renames the
// thread, and the phone shows "Failed" a second time.
test("a rename on a stopped thread pushes Failed once", async () => {
  const fake = fakeChannel()
  const recent = Date.now() - HOUR
  const thread = threadOf(
    "mac-rename",
    "Stopped",
    [{ at: recent, event: result("success") }],
    { state: "failed", needsYou: true },
  )
  Object.assign(thread.summary, { lastAt: recent, stateSince: recent })
  const watch = startThreadPush({
    db,
    line,
    channel: fake.channel,
    log: () => {},
  })
  try {
    const runner = await connect("mac-rename", [thread])
    await fake.waitFor((n) => n.body === "Failed")
    append(runner, thread, [{ type: "thread.update", title: "Stopped" }], {
      state: "failed",
      needsYou: true,
    })
    // The copy holds the rename while the thread is still failed.
    const renamed = thread.log.entries.length
    await runner.next(
      "ack",
      (a) => a.thread === thread.summary.id && a.seq === renamed,
    )
    append(runner, thread, [approval("a1", "pr.open")], {
      state: "waiting",
      needsYou: true,
    })
    await fake.waitFor((n) => n.body === "Wants to run pr.open")
    expect(fake.sent.map(pushOf)).toEqual([
      "Stopped: Failed",
      "Stopped: Wants to run pr.open",
    ])
    runner.close()
  } finally {
    await watch.stop()
  }
})

// A turn after a stop is a new fact, so the next stop pushes again.
test("a stop after a new turn pushes Failed again", async () => {
  const fake = fakeChannel()
  const recent = Date.now() - HOUR
  const thread = threadOf(
    "mac-restop",
    "Restop",
    [{ at: recent, event: result("success") }],
    { state: "failed", needsYou: true },
  )
  Object.assign(thread.summary, { lastAt: recent, stateSince: recent })
  const failed = () => fake.sent.filter((n) => n.body === "Failed").length
  const watch = startThreadPush({
    db,
    line,
    channel: fake.channel,
    log: () => {},
  })
  try {
    const runner = await connect("mac-restop", [thread])
    await fake.waitFor(() => failed() === 1)
    // The provider is back, and a turn ends well.
    append(runner, thread, [result("success")], {
      state: "idle",
      needsYou: false,
    })
    const turn = thread.log.entries.length
    await runner.next(
      "ack",
      (a) => a.thread === thread.summary.id && a.seq === turn,
    )
    const second = Date.now()
    Object.assign(thread.summary, { lastAt: second, stateSince: second })
    append(runner, thread, [], { state: "failed", needsYou: true })
    // The second stop claims a new key. Wait 2s at most, so that a test that
    // fails stops its watch before the next test starts.
    let keys: string[] = []
    const until = Date.now() + 2_000
    while (keys.length < 2 && Date.now() < until) {
      await Bun.sleep(10)
      const rows = await db.query(
        "SELECT key FROM thread_push_claims WHERE thread_id = $1 ORDER BY key",
        [thread.summary.id],
      )
      keys = rows.map((row) => String(row.key))
    }
    expect(keys).toEqual([
      `stop:${thread.log.id}:2:${recent}`,
      `stop:${thread.log.id}:${turn}:${second}`,
    ])
    await fake.waitFor(() => failed() === 2)
    expect(fake.sent.map(pushOf)).toEqual(["Restop: Failed", "Restop: Failed"])
    runner.close()
  } finally {
    await watch.stop()
  }
})

// Bug: a Mac with a long history joins the hub, and the phone buzzes for
// each old approval of its threads.
test("a log that copies for the first time pushes each old approval", async () => {
  const fake = fakeChannel()
  const recent = Date.now() - HOUR
  // Three approvals the owner answered, then a turn that failed.
  const failed = threadOf(
    "mac-history",
    "Failed",
    [
      { at: recent, event: approval("a1", "Bash") },
      { at: recent, event: answered("a1") },
      { at: recent, event: approval("a2", "Edit") },
      { at: recent, event: answered("a2") },
      { at: recent, event: approval("a3", "Write") },
      { at: recent, event: answered("a3") },
      { at: recent, event: result("error") },
    ],
    { state: "failed", needsYou: true },
  )
  // An approval that has waited for two days: past the TTL of a push.
  const stale = threadOf(
    "mac-history",
    "Stale",
    [{ at: Date.now() - 48 * HOUR, event: approval("old", "Bash") }],
    { state: "waiting", needsYou: true },
  )
  const watch = startThreadPush({
    db,
    line,
    channel: fake.channel,
    log: () => {},
  })
  try {
    const runner = await connect("mac-history", [failed, stale])
    await fake.waitFor((n) => n.title === "Failed")
    const last = stale.log.entries.length
    await runner.next(
      "ack",
      (a) => a.thread === stale.summary.id && a.seq === last,
    )
    append(runner, failed, [approval("b1", "pr.open")], {
      state: "waiting",
      needsYou: true,
    })
    nextApproval(runner, stale, "old", "pr.merge")
    await fake.waitFor((n) => n.body === "Wants to run pr.open")
    await fake.waitFor((n) => n.body === "Wants to run pr.merge")
    expect(fake.sent.map(pushOf).toSorted()).toEqual([
      "Failed: Failed",
      "Failed: Wants to run pr.open",
      "Stale: Wants to run pr.merge",
    ])
    runner.close()
  } finally {
    await watch.stop()
  }
})

/** The runner ends a good turn of `thread` and sends its summary. */
function endTurn(runner: FakeLineRunner, thread: FakeThread): void {
  const at = Date.now()
  thread.summary.lastResult = {
    turn: "turn-2",
    status: "success",
    subtype: "success",
    at,
  }
  // The result entry and the summary hold one time, as on a real runner.
  const idle = { state: "idle", needsYou: false } as const
  append(runner, thread, [result("success")], idle, at)
}

// Bugs: a change of the switch needs a restart, or the ends from while it was
// off go out when it turns on. A parent says "Done" while its child works.
test("the switch sends Done from the next end on", async () => {
  const fake = fakeChannel()
  const idle = { state: "idle", needsYou: false } as const
  const parent = threadOf("mac-done", "Parent", [], idle)
  const child = threadOf("mac-done", "Child", [], {
    state: "running",
    needsYou: false,
  })
  const other = threadOf("mac-done", "Other", [], idle)
  child.summary.parent = parent.summary.id
  child.summary.turn = "turn-1"
  const watch = startThreadPush({
    db,
    line,
    channel: fake.channel,
    log: () => {},
  })
  try {
    const runner = await connect("mac-done", [parent, child, other])
    const copied = (thread: FakeThread) =>
      runner.next(
        "ack",
        (a) =>
          a.thread === thread.summary.id && a.seq === thread.log.entries.length,
      )
    // The switch is off.
    endTurn(runner, other)
    await copied(other)
    await Bun.sleep(5)
    await setThreadEndPush(db, true, new Date())
    // The old end comes again, with a rename.
    append(runner, other, [{ type: "thread.update", title: "Other" }], idle)
    await copied(other)
    // The parent waits for its child, and the child tells only its parent.
    endTurn(runner, parent)
    await claimed(parent, parent.log.entries.length)
    delete child.summary.turn
    endTurn(runner, child)
    await copied(child)
    endTurn(runner, parent)
    await fake.waitFor((n) => n.title === "Parent")
    endTurn(runner, other)
    await fake.waitFor((n) => n.title === "Other")
    expect(fake.sent.map(pushOf)).toEqual(["Parent: Done", "Other: Done"])
    const keys = await db.query(
      "SELECT key FROM thread_push_claims WHERE thread_id = $1",
      [parent.summary.id],
    )
    // The hub claimed the first end too, so it never goes.
    expect(keys).toHaveLength(2)
    runner.close()
  } finally {
    await setThreadEndPush(db, false, new Date())
    await watch.stop()
  }
})
