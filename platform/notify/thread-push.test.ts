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
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { setThreadEndPush } from "../db/push"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import {
  connectFakeRunner,
  type FakeLineRunner,
  type FakeThread,
} from "../hub/fake-runner"
import { createLineServer, LINE_PATH, type LineServer } from "../hub/line"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  startThreadPush,
  threadPushOf,
  type ThreadPush,
  type ThreadPushInput,
} from "./thread-push"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn } from "@/tests/support/sign-in"

import type { Notification } from "./channel"

let postgres: TestPostgres
let db: Db
let executor: Executor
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
  const registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  line = createLineServer({ db, log: () => {} })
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

// --- The rule ---------------------------------------------------------------

// Bug: the payload of a push changes, so the phone shows the wrong line, or
// the lock screen shows a secret from the input of a tool.
test("the push texts of a runner thread", () => {
  const now = 10 * 24 * HOUR
  const base = (
    events: readonly Event[],
    summary: Partial<ThreadSummary>,
    more: Partial<ThreadPushInput> = {},
  ): ThreadPushInput => {
    const entries = events.map((event, index) => ({
      seq: index + 2,
      at: now - HOUR,
      event,
    }))
    return {
      summary: {
        id: crypto.randomUUID(),
        runner: "mac",
        title: "Fix the login",
        state: "idle",
        needsYou: false,
        place: {},
        provider: "claude",
        model: "model",
        firstAt: null,
        lastAt: null,
        seq: entries.length + 1,
        archived: false,
        ...summary,
      },
      logId: "log-1",
      seq: entries.length + 1,
      stopSeq: more.seq ?? entries.length + 1,
      entries,
      now,
      seenSeq: 0,
      threadEndSince: null,
      childRuns: false,
      ...more,
    }
  }
  const secret = {
    ...approval("a1", "Bash"),
    input: { command: "curl -H 'Authorization: Bearer sk-secret' example.com" },
    question: "Run curl -H 'Authorization: Bearer sk-secret' example.com?",
  }
  const question: Event = {
    type: "question",
    id: "q1",
    step: 1,
    toolUseId: "use-q1",
    questions: [
      {
        question: "Which branch?",
        header: "Branch",
        options: [],
        multiSelect: false,
      },
    ],
    state: "pending",
  }
  const waiting = { state: "waiting", needsYou: true } as const
  const good = {
    turn: "t1",
    status: "success",
    subtype: "success",
    at: now - HOUR,
  } as const
  const task = { id: "b1", description: "bun dev", startedAt: now - HOUR }
  const ended = (
    summary: Partial<ThreadSummary> = {},
    threadEndSince: number | null = now - 2 * HOUR,
  ) =>
    base(
      [result("success")],
      { lastResult: good, ...summary },
      { threadEndSince },
    )
  const cases: [string, ThreadPushInput, ThreadPush | null][] = [
    [
      "an approval: the tool name only",
      base([secret], waiting),
      { key: "entry:log-1:2", title: "Fix the login", body: "Wants to Bash" },
    ],
    [
      "an approval named by its title",
      base(
        [
          approval(
            "a1",
            "curl -H 'Authorization: Bearer sk-secret' example.com",
          ),
        ],
        waiting,
      ),
      { key: "entry:log-1:2", title: "Fix the login", body: "Wants approval" },
    ],
    [
      "a question",
      base([question], waiting),
      { key: "entry:log-1:2", title: "Fix the login", body: "Asks a question" },
    ],
    [
      "a failed turn",
      base([result("error")], { state: "failed", needsYou: true }),
      { key: "entry:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      "an approval after an old result, on a failed thread",
      base([result("error"), approval("a1", "Bash")], {
        state: "failed",
        needsYou: true,
      }),
      { key: "entry:log-1:3", title: "Fix the login", body: "Wants to Bash" },
    ],
    [
      "an approval left open before a failed turn",
      base([approval("a1", "Bash"), result("error")], {
        state: "failed",
        needsYou: true,
      }),
      { key: "entry:log-1:3", title: "Fix the login", body: "Failed" },
    ],
    [
      "a host stop with no result",
      base([approval("a1", "Bash"), answered("a1")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
      }),
      {
        key: `stop:log-1:3:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      "a host stop after a good turn",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "success",
          subtype: "success",
          at: now - HOUR,
        },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A rename on a host with no provider writes an entry, but no new fact.
      "a rename after a host stop",
      base(
        [result("success"), { type: "thread.update", title: "Fix the login" }],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - HOUR,
          },
        },
        { stopSeq: 2 },
      ),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // The entry of a failed restart check is the fact, also after a
      // rename: a later failed start writes no new one, so no new push.
      "a failed restart check, then a rename",
      base(
        [
          result("success"),
          { type: "restart.failed" },
          { type: "thread.update", title: "Fix the login" },
        ],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - HOUR,
          },
        },
        { stopSeq: 3 },
      ),
      { key: "entry:log-1:3", title: "Fix the login", body: "Failed" },
    ],
    [
      // A start fault fails the restart check of each thread. One that was
      // idle for days gets the entry, and no push.
      "a failed restart check on a thread idle for 10 days",
      base(
        [result("success"), { type: "restart.failed" }],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - 10 * 24 * HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - 10 * 24 * HOUR,
          },
        },
        { stopSeq: 3 },
      ),
      null,
    ],
    [
      // The first stop pushed its key. A new stop with only a rename since
      // has a new state time, so it is a new fact.
      "a second stop after only a rename",
      base(
        [result("success"), { type: "thread.update", title: "Fix the login" }],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR / 2,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "success",
            subtype: "success",
            at: now - HOUR,
          },
        },
        { stopSeq: 2 },
      ),
      {
        key: `stop:log-1:2:${now - HOUR / 2}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A source that sends no state time keeps the key of the stop seq.
      "a host stop from a source with no state time",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        lastAt: now - HOUR,
      }),
      { key: "stop:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      // The first stop pushed stop:log-1:2. The new turn has no result, so
      // the facts give no last result.
      "a second stop after a new turn",
      base(
        [result("success")],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: null,
          seq: 5,
        },
        { seq: 5 },
      ),
      {
        key: `stop:log-1:5:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A runner start with no provider marks each thread failed, now.
      "a provider gone on an old thread",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        stateSince: now,
        lastAt: now - 25 * HOUR,
      }),
      null,
    ],
    [
      // The runner names why the thread cannot run: its provider is gone. No
      // turn failed, so the phone gets no push.
      "a provider gone on a recent thread",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        reason: 'This runner does not know the provider "codex".',
        stateSince: now,
        lastAt: now - HOUR,
      }),
      null,
    ],
    [
      "a failed turn, by the facts",
      base(
        [result("error")],
        {
          state: "failed",
          needsYou: true,
          stateSince: now - HOUR,
          lastAt: now - HOUR,
          lastResult: {
            turn: "turn-1",
            status: "error",
            subtype: "error",
            at: now - HOUR,
          },
          seq: 5,
        },
        { seq: 5 },
      ),
      { key: "entry:log-1:2", title: "Fix the login", body: "Failed" },
    ],
    [
      "a host stop from 2 days ago",
      base([result("success")], {
        state: "failed",
        needsYou: true,
        stateSince: now - 48 * HOUR,
        lastAt: now - HOUR,
      }),
      null,
    ],
    [
      "a host stop with an open card and no result",
      base([approval("a1", "Bash")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
      }),
      { key: "entry:log-1:2", title: "Fix the login", body: "Wants to Bash" },
    ],
    [
      // The owner stopped the turn: it did not fail, so the stop made the state.
      "a cancelled turn, then a host stop",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "error",
          at: now - HOUR,
          cancelled: true,
        },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // The owner denied a card, so the turn did not fail: the stop made the
      // state, and its age is from the stop.
      "a denied turn, then a host stop",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "error",
          at: now - HOUR,
        },
        lastCardAnswer: { answer: "deny", toolName: "Bash" },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      // A limit stopped the turn, so it did not fail: the stop made the state.
      "a limit stop, then a host stop",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        stateSince: now - HOUR,
        lastAt: now - HOUR,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "error",
          at: now - HOUR,
        },
        limit: { window: "five_hour", resetsAt: null },
      }),
      {
        key: `stop:log-1:2:${now - HOUR}`,
        title: "Fix the login",
        body: "Failed",
      },
    ],
    [
      "a thread with no title",
      base([result("error")], {
        state: "failed",
        needsYou: true,
        title: undefined,
      }),
      { key: "entry:log-1:2", title: "New thread", body: "Failed" },
    ],
    ["a done turn with the switch off", ended({}, null), null],
    [
      "a done turn with the switch on",
      ended(),
      { key: "entry:log-1:2", title: "Fix the login", body: "Done" },
    ],
    // Bug: the owner turns the switch on, then renames an old thread, and the
    // phone says that it is done.
    [
      "a turn that ended before the switch was on",
      ended({}, now - HOUR / 2),
      null,
    ],
    // Bug: a watch that runs each hour and finds nothing buzzes the phone.
    ["a quiet run", ended({ lastResult: { ...good, quiet: true } }), null],
    // Bug: one task with five children buzzes the phone six times.
    ["a child thread", ended({ parent: crypto.randomUUID() }), null],
    // Bug: the subagent ends, the agent wakes a moment later, and the phone
    // buzzes for the old end and again for the new one.
    [
      "a subagent still runs in the background",
      ended({ tasks: [{ ...task, kind: "agent" }] }),
      {
        key: "entry:log-1:2",
        title: "Fix the login",
        body: "Done",
        silent: true,
      },
    ],
    // Bug: a dev server in the background holds back each "Done".
    [
      "a shell still runs in the background",
      ended({ tasks: [{ ...task, kind: "shell" }] }),
      { key: "entry:log-1:2", title: "Fix the login", body: "Done" },
    ],
    // Bug: the owner stops a turn that had its result, and gets "Done".
    [
      "a stopped turn",
      ended({ lastResult: { ...good, cancelled: true } }),
      null,
    ],
    // Bug: a new turn stops with no result, and the old one says "Done".
    ["a new turn with no result", ended({ lastResult: null }), null],
    // Bug: a Mac that was away connects, and the phone buzzes for each
    // thread that the owner read on it.
    ["an end that the owner saw", { ...ended(), seenSeq: 2 }, null],
    // Bug: a thread leaves the archive, and its old end buzzes the phone.
    [
      "an archived thread",
      ended({ archived: true }),
      {
        key: "entry:log-1:2",
        title: "Fix the login",
        body: "Done",
        silent: true,
      },
    ],
    [
      "a copy behind its summary",
      base([approval("a1", "Bash")], { ...waiting, seq: 3 }),
      null,
    ],
  ]
  for (const [name, input, expected] of cases) {
    expect([name, threadPushOf(input)]).toEqual([name, expected])
  }
})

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
  await fake.waitFor((n) => n.body === "Wants to pr.open")
  first.close()
  await first.closed
  await watch.stop()

  // A new hub process: the claims in Postgres are all that it knows.
  watch = startThreadPush({ db, line, channel: fake.channel, log: () => {} })
  try {
    const again = await connect("mac-replay", [thread])
    await again.next("ack")
    nextApproval(again, thread, "pr.open", "pr.merge")
    await fake.waitFor((n) => n.body === "Wants to pr.merge")
    expect(fake.sent.map(pushOf)).toEqual([
      "Replay: Wants to pr.open",
      "Replay: Wants to pr.merge",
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
    await fake.waitFor((n) => n.body === "Wants to pr.open")
    expect(fake.sent.map(pushOf)).toEqual(["Watched: Wants to pr.open"])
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
    await fake.waitFor((n) => n.body === "Wants to pr.open")
    expect(fake.sent.map(pushOf)).toEqual([
      "Stopped: Failed",
      "Stopped: Wants to pr.open",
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
    await fake.waitFor((n) => n.body === "Wants to pr.open")
    await fake.waitFor((n) => n.body === "Wants to pr.merge")
    expect(fake.sent.map(pushOf).toSorted()).toEqual([
      "Failed: Failed",
      "Failed: Wants to pr.open",
      "Stale: Wants to pr.merge",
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
