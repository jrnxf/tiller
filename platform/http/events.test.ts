import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { z } from "zod"

import { noLiveSpend } from "../budget/rules"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  appendEvents,
  createRun,
  moveRun,
  readEventsAfter,
  appendEvent,
  readEventLog,
  setRunSession,
  type RunRecord,
} from "../db/runs"
import {
  createExecutor,
  type Executor,
  type ExecutorNotice,
} from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { defineAgent, defineTool } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { approveLimits } from "@/platform/testing/profile"
import echo from "@/tests/fixtures/agents/echo/agent"
import { wrappedDb } from "@/tests/support/faulty-db"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type {
  JsonObject,
  PlatformEvent,
  StoredEventBody,
} from "@jrnxf/tiller/chat/protocol"

import type { Registry } from "../registry"
import type {
  ApiError,
  ApiLiveFrame,
  ApiLogged,
  ApiSession,
  ApiSnapshot,
  ApiStepStart,
  ApiToolInput,
  ApiToolOutput,
} from "./api-types"

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
})

// An agent with a tool that shows its result as a terminal, beside the read
// of echo, which sets no format.
const builder = defineAgent({
  ...echo,
  id: "builder",
  tools: [
    ...echo.tools,
    defineTool({
      name: "shell.run",
      description: "Run one command.",
      effect: "write",
      output: "terminal",
      limitSec: (input, limits) =>
        Math.min(input.timeoutSec ?? 120, limits.commandSec),
      input: z.object({
        command: z.string(),
        timeoutSec: z.number().optional(),
      }),
      handler: async () => "Exit code 0 after 0.1 s.",
    }),
  ],
  workspace: { repository: "example/harbor" },
})

const agents = [echo, builder]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

// An executor that the test drives by hand, so each test picks the order of
// the events and of the reads. It counts the listeners, to find a leak.
function createHub() {
  const listeners = new Set<(notice: ExecutorNotice) => void>()
  const unused = () => {
    throw new Error("The hub only has subscribers.")
  }
  const executor: Executor = {
    submit: unused,
    submitWith: unused,
    recover: unused,
    subscribe: unused,
    interrupt: unused,
    dequeue: unused,
    holdReason: unused,
    hold: unused,
    overrideBudget: unused,
    serviceLine: unused,
    liveSandboxes: unused,
    settleCancelled: unused,
    steer: unused,
    removeSteer: unused,
    sendNow: unused,
    addNote: unused,
    resume: unused,
    announce: unused,
    subscribeAll(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    workspaceChanged: unused,
    slots: () => ({ live: 0, queued: 0 }),
    liveSpend: noLiveSpend,
    idle: async () => undefined,
    close: async () => undefined,
    suspend: async () => [],
  }
  return {
    executor,
    listenerCount: () => listeners.size,
    emit(notice: ExecutorNotice) {
      // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the set
      for (const listener of [...listeners]) listener(notice)
    },
  }
}

type Frame = { id?: string; event?: string; data?: string; comment?: string }

function parseFrame(block: string): Frame {
  const frame: Frame = {}
  for (const line of block.split("\n")) {
    if (line.startsWith(":")) frame.comment = line.slice(1).trim()
    else if (line.startsWith("id: ")) frame.id = line.slice(4)
    else if (line.startsWith("event: ")) frame.event = line.slice(7)
    else if (line.startsWith("data: ")) {
      frame.data =
        (frame.data === undefined ? "" : `${frame.data}\n`) + line.slice(6)
    }
  }
  return frame
}

type Client = {
  response: Response
  /** The next frame that is not a comment. Null when the stream ended. */
  next(): Promise<Frame | null>
  /** Frames up to the end of the stream. */
  rest(): Promise<Frame[]>
  /** Frames up to and with the first one that the test accepts. */
  until(accept: (frame: Frame) => boolean): Promise<Frame[]>
  comments(): string[]
  close(): void
}

async function connect(
  base: string,
  path: string,
  headers: Record<string, string> = {},
  options: { all?: boolean } = {},
): Promise<Client> {
  const controller = new AbortController()
  const response = await api(`${base}${path}`, {
    headers,
    signal: controller.signal,
  })
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let done = false
  const seenComments: string[] = []

  async function raw(): Promise<Frame | null> {
    while (true) {
      const cut = buffer.indexOf("\n\n")
      if (cut !== -1) {
        const frame = parseFrame(buffer.slice(0, cut))
        buffer = buffer.slice(cut + 2)
        return frame
      }
      if (done || reader === undefined) return null
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("No SSE data in 5 s.")), 5000),
      )
      const chunk = await Promise.race([reader.read(), timeout])
      if (chunk.done) done = true
      else buffer += decoder.decode(chunk.value, { stream: true })
    }
  }

  async function next(): Promise<Frame | null> {
    while (true) {
      const frame = await raw()
      if (frame === null) return null
      if (frame.comment !== undefined && frame.event === undefined) {
        seenComments.push(frame.comment)
        continue
      }
      // The clock frame opens each run stream. No test here reads it: the
      // web tests use the offset that it gives. The session and live frames
      // of the run stream have their own test, which reads them raw.
      if (frame.event === "clock") continue
      if (
        !options.all &&
        (frame.event === "session" || frame.event === "live")
      ) {
        continue
      }
      return frame
    }
  }

  return {
    response,
    next,
    async rest() {
      const frames: Frame[] = []
      for (let frame = await next(); frame; frame = await next()) {
        frames.push(frame)
      }
      return frames
    },
    async until(accept) {
      const frames: Frame[] = []
      while (true) {
        const frame = await next()
        if (frame === null) throw new Error("The stream ended too early.")
        frames.push(frame)
        if (accept(frame)) return frames
      }
    },
    comments: () => seenComments,
    close: () => controller.abort(),
  }
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let hub: ReturnType<typeof createHub>
let server: HttpServer
let base: string
// The test sets these to act in the middle of the replay read.
const readHooks: {
  before?: () => Promise<void>
  after?: () => Promise<void>
} = {}

// A Db that lets the test act around a statement, to make a race on purpose.
function spyDb(
  inner: Db,
  around: (text: string, run: () => Promise<void>) => Promise<void>,
): Db {
  return wrappedDb(inner, async (text, _values, send) => {
    let result: Awaited<ReturnType<typeof send>> | undefined
    await around(text, async () => {
      result = await send()
    })
    return result as Awaited<ReturnType<typeof send>>
  })
}

function sseDb(inner: Db): Db {
  return spyDb(inner, async (text, run) => {
    // The read of the log (readEventLog), not a subquery of a write.
    if (!text.startsWith('select "event", "created_at" from "run_events"')) {
      return run()
    }
    await readHooks.before?.()
    await run()
    await readHooks.after?.()
  })
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await approveLimits(db, "example/harbor", { commandSec: 300 })
  hub = createHub()
  const spied = sseDb(db)
  server = startServer({
    config,
    deps: {
      db: spied,
      engine: engineRoutes({
        config,
        registry,
        db: spied,
        executor: hub.executor,
        keepaliveMs: 40,
      }),
    },
    staticDir: "/nonexistent",
    port: 0,
    sse: { keepaliveMs: 40 },
  })
  base = `http://127.0.0.1:${server.port}`
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await db?.close()
  await postgres?.stop()
})

async function newRun(
  to?: "running" | "succeeded" | "failed",
  agentId = "echo",
): Promise<RunRecord> {
  let run = await createRun(db, {
    agentId,
    trigger: { kind: "manual" },
    title: "Echo test",
    pool: "api",
  })
  if (to === undefined) return run
  run = await moveRun(db, run.id, "running")
  if (to === "succeeded") run = await moveRun(db, run.id, "succeeded")
  if (to === "failed") {
    run = await moveRun(db, run.id, "failed", {
      failure: { message: "It broke.", step: null },
    })
  }
  return run
}

// What the executor does: the log first, then the listeners.
async function publish(run: RunRecord, body: StoredEventBody, seq: number) {
  const event = { ...body, seq }
  await appendEvents(db, run.id, [event])
  hub.emit({ type: "event", runId: run.id, agentId: run.agentId, event })
}

function delta(
  run: RunRecord,
  type: "text.delta" | "thinking.delta",
  step: number,
  text: string,
) {
  const event: PlatformEvent = { type, step, text, stored: false }
  hub.emit({ type: "event", runId: run.id, agentId: run.agentId, event })
}

function toolOutput(run: RunRecord, step: number, text: string) {
  const event: PlatformEvent = {
    type: "tool.output",
    step,
    toolUseId: `toolu_${step}`,
    text,
    stored: false,
  }
  hub.emit({ type: "event", runId: run.id, agentId: run.agentId, event })
}

const runStart: StoredEventBody = {
  type: "run.start",
  model: "claude-haiku-5-5",
  tools: [],
  sessionId: "session-1",
  resumed: false,
}
const textStart = (step: number): StoredEventBody => ({
  type: "step.start",
  step,
  kind: "text",
})
const textEnd = (step: number, text: string): StoredEventBody => ({
  type: "step.end",
  step,
  kind: "text",
  status: "done",
  durationMs: 5,
  text,
})

const toolStart = (step: number, toolName: string): StoredEventBody => ({
  type: "step.start",
  step,
  kind: "tool",
  toolName,
  toolUseId: `toolu_${step}`,
})
const toolEnd = (step: number): StoredEventBody => ({
  type: "step.end",
  step,
  kind: "tool",
  status: "done",
  durationMs: 5,
})

function seqs(frames: Frame[]): number[] {
  return frames
    .filter((frame) => frame.id !== undefined)
    .map((frame) => Number(frame.id))
}

function dataOf<T>(frame: Frame): T {
  return JSON.parse(frame.data ?? "null") as T
}

async function waitFor(check: () => boolean, what: string) {
  const until = Date.now() + 3000
  while (!check()) {
    if (Date.now() > until) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

// What a browser client does with the frames of one run.
function assemble(frames: Frame[]): Map<number, string> {
  const text = new Map<number, string>()
  for (const frame of frames) {
    if (frame.event === "snapshot") {
      // The snapshot replaces the partial text of the open block.
      const { block } = dataOf<ApiSnapshot>(frame).open
      if (block?.kind === "text") text.set(block.step, block.text)
    }
    if (frame.event === "text.delta") {
      const body = dataOf<{ step: number; text: string }>(frame)
      text.set(body.step, `${text.get(body.step) ?? ""}${body.text}`)
    }
  }
  return text
}

describe("GET /api/runs/:id/events", () => {
  test("answers 404 as JSON before a stream starts", async () => {
    const missing = await api(
      `${base}/api/runs/00000000-0000-4000-8000-000000000000/events`,
    )
    expect(missing.status).toBe(404)
    expect(missing.headers.get("content-type")).toContain("application/json")
    expect(((await missing.json()) as ApiError).error.code).toBe("not_found")
    const malformed = await api(`${base}/api/runs/nope/events`)
    expect(malformed.status).toBe(404)
  })

  // Bug: a run that is removed after the check of the route gets a stream
  // with only the clock, which the page cannot tell from a failed read.
  test("answers 404 for a run that is gone when the stream reads it", async () => {
    const run = await newRun("succeeded")
    let reads = 0
    // The route reads the run, then the stream reads it again: the run is
    // gone by the second read.
    const removing = wrappedDb(db, async (text, values, send) => {
      const result = await send()
      const isRun =
        text.startsWith('select "id"') &&
        text.includes('from "runs" where "runs"."id" = $1') &&
        values?.[0] === run.id
      if (!isRun || ++reads < 2) return result
      return { ...(result as object), rows: [], rowCount: 0 } as typeof result
    })
    const own = startServer({
      config,
      deps: {
        db: removing,
        engine: engineRoutes({
          config,
          registry,
          db: removing,
          executor: hub.executor,
        }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    try {
      const response = await api(
        `http://127.0.0.1:${own.port}/api/runs/${run.id}/events`,
      )
      expect(reads).toBe(2)
      expect(response.status).toBe(404)
      expect(((await response.json()) as ApiError).error.code).toBe("not_found")
    } finally {
      await own.stop()
    }
  })

  test("sends the SSE headers and a keepalive comment", async () => {
    const run = await newRun("running")
    const client = await connect(base, `/api/runs/${run.id}/events`)
    expect(client.response.headers.get("content-type")).toContain(
      "text/event-stream",
    )
    expect(client.response.headers.get("cache-control")).toBe("no-store")
    // The client reads comments only while it waits for a frame.
    const waiting = client.next().catch(() => null)
    try {
      // The second one shows that the keepalive repeats.
      await waitFor(
        () => client.comments().filter((c) => c === "keepalive").length >= 2,
        "a second keepalive comment",
      )
    } finally {
      client.close()
      await waiting
    }
  })

  test("replays a final run with the seq as id, then ends the stream", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    await publish(run, textEnd(1, "Hi"), 3)
    await moveRun(db, run.id, "succeeded")

    const client = await connect(base, `/api/runs/${run.id}/events`)
    const frames = await client.rest()
    expect(frames.map((frame) => frame.event)).toEqual([
      "run.start",
      "step.start",
      "step.end",
      "end",
    ])
    expect(seqs(frames)).toEqual([1, 2, 3])
    expect(dataOf(frames[2]!)).toMatchObject({ seq: 3, text: "Hi" })
    expect(frames[3]?.id).toBeUndefined()
    expect(dataOf(frames[3]!)).toEqual({ type: "end", state: "succeeded" })
  })

  test("a failed run ends with its state", async () => {
    const run = await newRun("failed")
    const frames = await (
      await connect(base, `/api/runs/${run.id}/events`)
    ).rest()
    expect(dataOf(frames.at(-1)!)).toEqual({ type: "end", state: "failed" })
  })

  test("replays after Last-Event-ID, from the header or the query", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    await publish(run, textEnd(1, "Hi"), 3)
    await moveRun(db, run.id, "succeeded")

    const header = await connect(base, `/api/runs/${run.id}/events`, {
      "Last-Event-ID": "1",
    })
    expect(seqs(await header.rest())).toEqual([2, 3])

    const query = await connect(
      base,
      `/api/runs/${run.id}/events?lastEventId=2`,
    )
    expect(seqs(await query.rest())).toEqual([3])

    // The header wins when a client sends both.
    const both = await connect(
      base,
      `/api/runs/${run.id}/events?lastEventId=1`,
      { "Last-Event-ID": "2" },
    )
    expect(seqs(await both.rest())).toEqual([3])

    const past = await connect(base, `/api/runs/${run.id}/events`, {
      "Last-Event-ID": "99",
    })
    expect((await past.rest()).map((frame) => frame.event)).toEqual(["end"])
  })

  test("answers 400 for a Last-Event-ID that is no seq", async () => {
    const run = await newRun("running")
    for (const value of ["abc", "-1", "1.5", ""]) {
      const response = await api(
        `${base}/api/runs/${run.id}/events?lastEventId=${value}`,
      )
      // An empty value counts as no value.
      expect(response.status).toBe(value === "" ? 200 : 400)
      await response.body?.cancel()
    }
  })

  test("follows a live run until it ends", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    const client = await connect(base, `/api/runs/${run.id}/events`)
    expect((await client.next())?.event).toBe("run.start")

    await publish(run, textStart(1), 2)
    delta(run, "text.delta", 1, "Hi")
    await publish(run, textEnd(1, "Hi"), 3)
    const done = await moveRun(db, run.id, "succeeded")
    hub.emit({ type: "state", run: done })

    const frames = await client.rest()
    expect(frames.map((frame) => frame.event)).toEqual([
      "step.start",
      "text.delta",
      "step.end",
      "end",
    ])
    expect(frames[1]?.id).toBeUndefined()
    expect(dataOf(frames[1]!)).toEqual({
      type: "text.delta",
      step: 1,
      text: "Hi",
    })
  })

  // Bug: the run view cannot show a command as a terminal, because the step
  // does not say how its tool shows its result.
  test("a tool step carries the output format of its tool", async () => {
    const run = await newRun("running", "builder")
    await publish(run, runStart, 1)
    await publish(run, toolStart(1, "mcp__shell__run"), 2)
    await publish(run, toolEnd(1), 3)
    await publish(run, toolStart(2, "mcp__demo__read_note"), 4)
    await publish(run, toolEnd(2), 5)
    // A tool that the definition no longer has.
    await publish(run, toolStart(3, "mcp__gone__tool"), 6)
    const client = await connect(base, `/api/runs/${run.id}/events`)
    // The replay of the log, then a step that starts live.
    const frames = await client.until((frame) => frame.id === "6")
    await publish(run, toolStart(4, "mcp__shell__run"), 7)
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    frames.push(...(await client.rest()))

    const formats = frames
      .filter((frame) => frame.event === "step.start")
      .map((frame) => dataOf<ApiStepStart>(frame).output)
    expect(formats).toEqual(["terminal", "text", "text", "terminal"])
  })

  // Bug: a step time read 1.6s before a restart and 1.5s after it. The
  // time of an event must not depend on when or how the client read it.
  test("a live event and its replay carry the time that the log took it", async () => {
    const run = await newRun("running", "builder")
    await publish(run, toolStart(1, "mcp__shell__run"), 1)
    const client = await connect(base, `/api/runs/${run.id}/events`)
    await client.until((frame) => frame.id === "1")
    // As the executor sends an event of the runner: with its logged time.
    const event = { ...toolEnd(1), seq: 2 }
    const at = await appendEvent(db, run.id, event)
    hub.emit({
      type: "event",
      runId: run.id,
      agentId: run.agentId,
      event,
      at,
    })
    const [live] = await client.until((frame) => frame.id === "2")
    client.close()
    // A later load reads the log again.
    const reload = await connect(base, `/api/runs/${run.id}/events`)
    const replayed = await reload.until((frame) => frame.id === "2")
    reload.close()

    const log = (await readEventLog(db, run.id)).map((row) => row.at.getTime())
    const loggedAt = (frame: Frame | undefined) =>
      dataOf<ApiLogged>(frame!).loggedAt
    expect(loggedAt(live)).toBe(log[1]!)
    expect(loggedAt(replayed.find((f) => f.id === "1"))).toBe(log[0]!)
    expect(loggedAt(replayed.find((f) => f.id === "2"))).toBe(log[1]!)
  })

  // Bug: the time bar of a live command shows the time that the model
  // asked for, and the command is killed earlier, at the limit of the agent.
  test("a tool call carries its time limit", async () => {
    const run = await newRun("running", "builder")
    const input = (step: number, input: JsonObject): StoredEventBody => ({
      type: "tool.input",
      step,
      toolName: step === 3 ? "mcp__demo__read_note" : "mcp__shell__run",
      toolUseId: `toolu_${step}`,
      input,
    })
    await publish(run, runStart, 1)
    await publish(run, input(1, { command: "bun test" }), 2)
    await publish(run, input(2, { command: "bun test", timeoutSec: 900 }), 3)
    // A tool with no time limit.
    await publish(run, input(3, { id: "note-1" }), 4)
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    const client = await connect(base, `/api/runs/${run.id}/events`)

    const limits = (await client.rest())
      .filter((frame) => frame.event === "tool.input")
      .map((frame) => dataOf<ApiToolInput>(frame).limitSec)
    expect(limits).toEqual([120, 300, undefined])
  })

  // Bug: a test suite of 10 minutes shows nothing in the run view until it
  // ends.
  test("follows the output of a running tool call", async () => {
    const run = await newRun("running", "builder")
    await publish(run, runStart, 1)
    await publish(run, toolStart(1, "mcp__shell__run"), 2)
    const client = await connect(base, `/api/runs/${run.id}/events`)
    await client.until((frame) => frame.event === "step.start")

    toolOutput(run, 1, "ok 1\n")
    toolOutput(run, 1, "ok 2\n")
    await publish(run, toolEnd(1), 3)
    // Late output of an ended call: the result holds it.
    toolOutput(run, 1, "late\n")
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })

    const frames = await client.rest()
    expect(frames.map((frame) => frame.event)).toEqual([
      "tool.output",
      "tool.output",
      "step.end",
      "end",
    ])
    expect(frames[0]?.id).toBeUndefined()
    expect(dataOf<ApiToolOutput>(frames[0]!)).toEqual({
      type: "tool.output",
      step: 1,
      toolUseId: "toolu_1",
      text: "ok 1\n",
    })
  })

  // Bug: after a reload during a long command, the view shows only the
  // output that came after the reload.
  test("a client that connects during a tool call gets its output so far first", async () => {
    const run = await newRun("running", "builder")
    await publish(run, runStart, 1)
    await publish(run, toolStart(1, "mcp__shell__run"), 2)
    toolOutput(run, 1, "ok 1\n")
    toolOutput(run, 1, "ok 2\n")

    const client = await connect(base, `/api/runs/${run.id}/events`)
    const frames = await client.until((frame) => frame.event === "snapshot")
    expect(frames.map((frame) => frame.event)).toEqual([
      "run.start",
      "step.start",
      "snapshot",
    ])
    expect(dataOf<ApiSnapshot>(frames[2]!).open).toEqual({
      block: null,
      toolOutputs: [
        { step: 1, toolUseId: "toolu_1", text: "ok 1\nok 2\n", cut: false },
      ],
    })

    toolOutput(run, 1, "ok 3\n")
    await publish(run, toolEnd(1), 3)
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    const rest = await client.rest()
    expect(dataOf<ApiToolOutput>(rest[0]!).text).toBe("ok 3\n")
  })

  test("a state notice of another run does not end the stream", async () => {
    const run = await newRun("running")
    const other = await newRun("running")
    const client = await connect(base, `/api/runs/${run.id}/events`)
    hub.emit({ type: "state", run: await moveRun(db, other.id, "succeeded") })
    await publish(run, runStart, 1)
    expect((await client.next())?.event).toBe("run.start")
    client.close()
  })

  test("an event that arrives after the replay read has no gap", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    // The read returns seq 1 and 2. Seq 3 comes after the read and before
    // the stream follows: only the buffer has it.
    readHooks.after = async () => {
      readHooks.after = undefined
      await publish(run, textEnd(1, "Hi"), 3)
      hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    }
    const client = await connect(base, `/api/runs/${run.id}/events`)
    const frames = await client.rest()
    expect(seqs(frames)).toEqual([1, 2, 3])
    expect(frames.at(-1)?.event).toBe("end")
  })

  test("an event that is in the replay and in the buffer comes one time", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    // Seq 2 is in the log before the read, and the listener heard it too.
    readHooks.before = async () => {
      readHooks.before = undefined
      await publish(run, textStart(1), 2)
      await publish(run, textEnd(1, "Hi"), 3)
      hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    }
    const client = await connect(base, `/api/runs/${run.id}/events`)
    const frames = await client.rest()
    expect(seqs(frames)).toEqual([1, 2, 3])
    expect(frames.filter((frame) => frame.event === "end")).toHaveLength(1)
  })

  test("a client that connects again gets each event one time", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    const first = await connect(base, `/api/runs/${run.id}/events`)
    expect(seqs(await first.until((frame) => frame.id === "1"))).toEqual([1])
    first.close()

    await publish(run, textStart(1), 2)
    const second = await connect(base, `/api/runs/${run.id}/events`, {
      "Last-Event-ID": "1",
    })
    await publish(run, textEnd(1, "Hi"), 3)
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    expect(seqs(await second.rest())).toEqual([2, 3])
  })

  test("a client in the middle of a block gets the partial text first", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    delta(run, "text.delta", 1, "Hel")
    delta(run, "text.delta", 1, "lo ")

    const client = await connect(base, `/api/runs/${run.id}/events`)
    const frames = await client.until((frame) => frame.event === "snapshot")
    expect(frames.map((frame) => frame.event)).toEqual([
      "run.start",
      "step.start",
      "snapshot",
    ])
    expect(dataOf<ApiSnapshot>(frames[2]!).open).toEqual({
      block: { step: 1, kind: "text", text: "Hello " },
      toolOutputs: [],
    })
    expect(frames[2]?.id).toBeUndefined()

    delta(run, "text.delta", 1, "world")
    await publish(run, textEnd(1, "Hello world"), 3)
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    frames.push(...(await client.rest()))

    const end = frames.find((frame) => frame.event === "step.end")
    expect(assemble(frames).get(1)).toBe(dataOf<{ text: string }>(end!).text)

    {
      const run = await newRun("running")
      await publish(run, runStart, 1)
      await publish(run, { type: "step.start", step: 1, kind: "thinking" }, 2)
      delta(run, "thinking.delta", 1, "Hmm")
      const client = await connect(base, `/api/runs/${run.id}/events`)
      const frames = await client.until((frame) => frame.event === "snapshot")
      expect(dataOf<ApiSnapshot>(frames.at(-1)!).open.block).toEqual({
        step: 1,
        kind: "thinking",
        text: "Hmm",
      })
      client.close()
    }
  })

  test("sends the session, the history, the open block, then live, and a new session at the end", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    delta(run, "text.delta", 1, "Hel")

    const client = await connect(
      base,
      `/api/runs/${run.id}/events`,
      {},
      {
        all: true,
      },
    )
    const frames = await client.until((frame) => frame.event === "live")
    expect(frames.map((frame) => frame.event)).toEqual([
      "session",
      "run.start",
      "step.start",
      "snapshot",
      "live",
    ])
    expect(dataOf<ApiSession>(frames[0]!)).toMatchObject({
      state: "running",
      can: { send: { whileBusy: "steer", interrupt: true }, cancel: true },
      queued: [],
    })

    delta(run, "text.delta", 1, "lo")
    await publish(run, textEnd(1, "Hello"), 3)
    // The runner saves the session of the run, so the run can go on.
    await setRunSession(db, run.id, { sessionId: "session-1", mapperState: {} })
    hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    const rest = await client.rest()
    expect(rest.map((frame) => frame.event)).toEqual([
      "text.delta",
      "step.end",
      "session",
      "end",
    ])
    expect(dataOf<ApiSession>(rest[2]!)).toMatchObject({
      state: "idle",
      can: { cancel: false },
    })
  })

  // Bug: the chat of a run that can take no follow-up offers a message box
  // that the service refuses, and its page never closes the stream.
  test("a run that can take no follow-up ends the chat", async () => {
    // Cancelled in the queue, so the run has no session to go on from.
    const run = await moveRun(db, (await newRun()).id, "cancelled")
    const client = await connect(
      base,
      `/api/runs/${run.id}/events`,
      {},
      { all: true },
    )
    const frames = await client.rest()
    const session = frames.find((frame) => frame.event === "session")
    expect(dataOf<ApiSession>(session!)).toMatchObject({
      state: "ended",
      can: { send: false },
    })
    expect(frames.at(-1)?.event).toBe("end")
  })

  test("sends no partial text after the block ended, also when it ended before the read", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    delta(run, "text.delta", 1, "Hi")
    await publish(run, textEnd(1, "Hi"), 3)
    delta(run, "text.delta", 2, "new")

    const client = await connect(base, `/api/runs/${run.id}/events`)
    // Seq 4 is the next block. Only its text is open.
    const frames = await client.until((frame) => frame.event === "snapshot")
    expect(dataOf<ApiSnapshot>(frames.at(-1)!).open.block).toMatchObject({
      step: 2,
      text: "new",
    })
    expect(frames.filter((frame) => frame.event === "text.delta")).toEqual([])
    client.close()

    {
      const run = await newRun("running")
      await publish(run, runStart, 1)
      await publish(run, textStart(1), 2)
      delta(run, "text.delta", 1, "Hello ")
      // The block ends before the read and after the subscribe: the buffer has
      // a delta of an ended block.
      readHooks.before = async () => {
        readHooks.before = undefined
        delta(run, "text.delta", 1, "world")
        await publish(run, textEnd(1, "Hello world"), 3)
        hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
      }
      const client = await connect(base, `/api/runs/${run.id}/events`)
      const frames = await client.rest()
      const endAt = frames.findIndex((frame) => frame.event === "step.end")
      expect(
        frames
          .slice(endAt + 1)
          .filter(
            (frame) =>
              frame.event === "text.delta" || frame.event === "snapshot",
          ),
      ).toEqual([])
      expect(seqs(frames)).toEqual([1, 2, 3])
    }
  })

  test("a block that ends during the replay read gets its text once", async () => {
    const run = await newRun("running")
    await publish(run, runStart, 1)
    await publish(run, textStart(1), 2)
    delta(run, "text.delta", 1, "Hello ")
    // The read is stale: the block ends after it, before the stream follows.
    readHooks.after = async () => {
      readHooks.after = undefined
      delta(run, "text.delta", 1, "world")
      await publish(run, textEnd(1, "Hello world"), 3)
      hub.emit({ type: "state", run: await moveRun(db, run.id, "succeeded") })
    }
    const client = await connect(base, `/api/runs/${run.id}/events`)
    const frames = await client.rest()
    expect(assemble(frames).get(1)).toBe("Hello world")
  })

  test("removes its listener when the client goes away", async () => {
    const before = hub.listenerCount()
    const run = await newRun("running")
    await publish(run, runStart, 1)
    const clients = await Promise.all(
      [1, 2, 3].map(() => connect(base, `/api/runs/${run.id}/events`)),
    )
    for (const client of clients) await client.next()
    expect(hub.listenerCount()).toBe(before + 3)
    for (const client of clients) client.close()
    await waitFor(() => hub.listenerCount() === before, "listeners removed")

    {
      const before = hub.listenerCount()
      const run = await newRun("succeeded")
      await (await connect(base, `/api/runs/${run.id}/events`)).rest()
      await waitFor(() => hub.listenerCount() === before, "listener removed")
    }
    {
      const before = hub.listenerCount()
      const client = await connect(base, "/api/events")
      await client.next()
      expect(hub.listenerCount()).toBe(before + 1)
      client.close()
      await waitFor(() => hub.listenerCount() === before, "listener removed")
    }
  })
})

describe("GET /api/events", () => {
  function frameOf(frame: Frame) {
    return dataOf<ApiLiveFrame>(frame)
  }

  test("starts with a snapshot of the live runs only", async () => {
    const queued = await newRun()
    const running = await newRun("running")
    const finished = await newRun("succeeded")
    const client = await connect(base, "/api/events")
    expect(client.response.headers.get("content-type")).toContain(
      "text/event-stream",
    )
    expect(client.response.headers.get("cache-control")).toBe("no-store")
    const first = await client.next()
    expect(first?.event).toBe("snapshot")
    expect(first?.id).toBeUndefined()
    const body = frameOf(first!)
    if (body.type !== "snapshot") throw new Error("not a snapshot")
    const ids = body.runs.map((run) => run.id)
    expect(ids).toContain(queued.id)
    expect(ids).toContain(running.id)
    expect(ids).not.toContain(finished.id)
    expect(body.runs.find((run) => run.id === running.id)).toEqual({
      id: running.id,
      agentId: "echo",
      number: running.number,
      title: "Echo test",
      state: "running",
      step: null,
      startedAt: running.startedAt?.toISOString() ?? null,
      createdAt: running.createdAt.toISOString(),
      chain: running.id,
      threadTitle: "Echo test",
      threadRuns: 1,
      continues: null,
    })
    client.close()
  })

  test("sends state changes and steps, and knows the current step", async () => {
    const run = await newRun()
    const client = await connect(base, "/api/events")
    await client.until((frame) => frame.event === "snapshot")

    const started = await moveRun(db, run.id, "running")
    hub.emit({ type: "state", run: started })
    const first = await client.next()
    expect(first?.event).toBe("run")
    expect(frameOf(first!)).toMatchObject({
      type: "run",
      run: { id: run.id, state: "running", step: null },
    })

    await publish(run, textStart(3), 1)
    const step = await client.next()
    expect(step?.event).toBe("step")
    expect(frameOf(step!)).toEqual({ type: "step", runId: run.id, step: 3 })
    // Deltas and other events are not part of this stream.
    delta(run, "text.delta", 3, "x")

    const another = await connect(base, "/api/events")
    const snapshot = frameOf((await another.next())!)
    if (snapshot.type !== "snapshot") throw new Error("not a snapshot")
    expect(snapshot.runs.find((item) => item.id === run.id)?.step).toBe(3)
    another.close()

    const ended = await moveRun(db, run.id, "succeeded")
    hub.emit({ type: "state", run: ended })
    const last = await client.next()
    expect(frameOf(last!)).toMatchObject({
      run: { id: run.id, state: "succeeded", step: null },
    })
    client.close()
  })

  test("a change that comes during the snapshot read is not lost", async () => {
    const run = await newRun("running")
    let fired = false
    const slow = spyDb(db, async (text, query) => {
      await query()
      // A state change after the read, before the snapshot goes out.
      if (!fired && /from "runs" where "runs"."state"/i.test(text)) {
        fired = true
        hub.emit({ type: "state", run: { ...run, state: "waiting" } })
      }
    })
    const own = startServer({
      config,
      deps: {
        db: slow,
        engine: engineRoutes({
          config,
          registry,
          db: slow,
          executor: hub.executor,
        }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    try {
      const client = await connect(
        `http://127.0.0.1:${own.port}`,
        "/api/events",
      )
      const frames: Frame[] = []
      frames.push((await client.next())!)
      frames.push(
        ...(await client.until((frame) => frameOf(frame).type === "run")),
      )
      expect(frames[0]?.event).toBe("snapshot")
      expect(frameOf(frames.at(-1)!)).toMatchObject({
        run: { id: run.id, state: "waiting" },
      })
      client.close()
    } finally {
      await own.stop()
    }
  })
})

describe("with the real executor", () => {
  let executor: Executor
  let own: HttpServer
  let ownBase: string

  beforeAll(() => {
    executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: createFakeRunner({
        recordings: () => ({ start: "echo-read" }),
        delayMs: 5,
      }),
    })
    own = startServer({
      config,
      deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
      staticDir: "/nonexistent",
      port: 0,
    })
    ownBase = `http://127.0.0.1:${own.port}`
  })

  afterAll(async () => {
    await own.stop()
    await executor.close()
  })

  test("streams a whole run, and a reconnect gets the rest", async () => {
    const run = await executor.submit({
      agentId: "echo",
      trigger: { kind: "manual" },
      input: "groceries",
    })
    const client = await connect(ownBase, `/api/runs/${run.id}/events`)
    const frames = await client.rest()
    await executor.idle()

    const log = await readEventsAfter(db, run.id, 0)
    expect(seqs(frames)).toEqual(log.map((event) => event.seq))
    expect(frames.at(-1)?.event).toBe("end")
    // The text of each block, from the deltas, equals the stored text.
    const texts = assemble(frames)
    const ends = log.flatMap((event) =>
      event.type === "step.end" && event.kind === "text" ? [event] : [],
    )
    expect(ends.length).toBeGreaterThan(0)
    for (const end of ends) expect(texts.get(end.step)).toBe(end.text)

    const cut = log[Math.floor(log.length / 2)]!.seq
    const again = await connect(ownBase, `/api/runs/${run.id}/events`, {
      "Last-Event-ID": String(cut),
    })
    expect(seqs(await again.rest())).toEqual(
      log.filter((event) => event.seq > cut).map((event) => event.seq),
    )
  })
})
