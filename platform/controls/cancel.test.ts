import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  createRun,
  getRun,
  getRunWithSteps,
  readEventLog,
  readEventsAfter,
} from "../db/runs"
import { moveRun } from "../db/runs"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { CancelError, createCanceller, type Canceller } from "./cancel"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"
import slowTool from "@/tests/fixtures/agents/slow-tool/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { PlatformEvent } from "@jrnxf/tiller/chat/protocol"

import type { ApiError, CancelRunResponse } from "../http/api-types"
import type { Registry } from "../registry"
import type { Agent } from "@/platform/define"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

const agents: Agent[] = [echo, slowTool]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

type Setup = {
  executor: Executor
  canceller: Canceller
  events: PlatformEvent[]
  // The time that each live event notice carries, by seq.
  times: Map<number, number | undefined>
  states: string[]
}

// The fake runner plays echo-read: a tool call, then text. The delays make it long.
function setup(
  options: {
    liveRunLimit?: number
    delayMs?: number
    deltaDelayMs?: number
  } = {},
): Setup {
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: options.liveRunLimit ?? 4,
    log: () => undefined,
    runner: createFakeRunner({
      recordings: { start: "echo-read" },
      delayMs: options.delayMs ?? 300,
      deltaDelayMs: options.deltaDelayMs ?? 100,
    }),
  })
  const events: PlatformEvent[] = []
  const times = new Map<number, number | undefined>()
  const states: string[] = []
  executor.subscribeAll((notice) => {
    if (notice.type === "event") {
      events.push(notice.event)
      if ("seq" in notice.event) {
        times.set(notice.event.seq, notice.at?.getTime())
      }
    } else if (notice.type === "state") {
      states.push(`${notice.run.id}:${notice.run.state}`)
    }
  })
  return {
    executor,
    canceller: createCanceller({ db, executor }),
    events,
    times,
    states,
  }
}

const manual = { kind: "manual" } as const

async function waitFor(
  check: () => boolean,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function storedEvents(runId: string) {
  return readEventsAfter(db, runId, 0)
}

describe("cancel of a live run", () => {
  test("ends during text within 5 s, keeps the partial text and adds the end marker", async () => {
    const { executor, canceller, events, states } = setup({ delayMs: 20 })
    const run = await executor.submit({
      agentId: "echo",
      trigger: manual,
      input: "plan",
    })
    // Text deltas of the last block start only after the tool steps.
    await waitFor(
      () =>
        events.some((event) => event.type === "text.delta" && "text" in event),
      "a text delta",
    )
    const started = performance.now()
    const cancelled = await canceller.cancel(run.id)
    const tookMs = performance.now() - started
    console.log(`cancel during text took ${tookMs.toFixed(0)} ms`)

    expect(tookMs).toBeLessThan(5_000)
    expect(cancelled.state).toBe("cancelled")
    expect(cancelled.endedAt).not.toBeNull()
    const read = await getRunWithSteps(db, run.id)
    expect(read?.run.failureMessage).toBeNull()
    expect(read?.steps.every((step) => step.status !== "running")).toBe(true)
    const stored = await storedEvents(run.id)
    const stopped = stored.find(
      (event) => event.type === "step.end" && event.status === "stopped",
    )
    expect(stopped?.type === "step.end" ? (stopped.text ?? "") : "").not.toBe(
      "",
    )
    const markers = stored.filter((event) => event.type === "run.cancel")
    expect(markers).toHaveLength(1)
    expect(stored.at(-1)).toMatchObject({ type: "run.cancel", from: "running" })
    // A listener sees the marker, and then the end state.
    expect(
      events.findLast((event) => event.type === "run.cancel"),
    ).toBeDefined()
    expect(states.at(-1)).toBe(`${run.id}:cancelled`)
    // The seq goes on without a gap.
    expect(stored.map((event) => event.seq)).toEqual(
      stored.map((_, index) => index + 1),
    )
    await executor.close()
  })

  test("ends during a tool call, and the tool step is stopped", async () => {
    const { executor, canceller, events } = setup({ delayMs: 400 })
    const run = await executor.submit({ agentId: "slow-tool", trigger: manual })
    await waitFor(
      () =>
        events.some(
          (event) => event.type === "step.start" && event.kind === "tool",
        ) && !events.some((event) => event.type === "tool.result"),
      "an open tool call",
    )
    const started = performance.now()
    const cancelled = await canceller.cancel(run.id)
    const tookMs = performance.now() - started
    console.log(`cancel during a tool call took ${tookMs.toFixed(0)} ms`)

    expect(tookMs).toBeLessThan(5_000)
    expect(cancelled.state).toBe("cancelled")
    const read = await getRunWithSteps(db, run.id)
    expect(read?.steps.map((step) => [step.kind, step.status])).toEqual([
      ["tool", "stopped"],
    ])
    expect((await storedEvents(run.id)).at(-1)).toMatchObject({
      type: "run.cancel",
      from: "running",
      step: 1,
    })
    await executor.close()
  })

  test("two cancels at once give the same answer and one marker", async () => {
    const { executor, canceller } = setup()
    const run = await executor.submit({ agentId: "slow-tool", trigger: manual })
    await waitFor(() => executor.slots().live === 1, "a live run")
    const [first, second] = await Promise.all([
      canceller.cancel(run.id),
      canceller.cancel(run.id),
    ])
    expect(first).toBe(second)
    expect(first.state).toBe("cancelled")
    const markers = (await storedEvents(run.id)).filter(
      (event) => event.type === "run.cancel",
    )
    expect(markers).toHaveLength(1)
    await executor.close()
  })

  test("a cancel in the moment a slot takes the run still ends it", async () => {
    const { executor, canceller } = setup()
    const run = await executor.submit({ agentId: "slow-tool", trigger: manual })
    // No wait: the pump has taken the run, and the claim may still be open.
    const cancelled = await canceller.cancel(run.id)
    expect(cancelled.state).toBe("cancelled")
    expect(
      (await storedEvents(run.id)).filter(
        (event) => event.type === "run.cancel",
      ),
    ).toHaveLength(1)
    await executor.close()
  })

  // Bug: an approval answer that asks for a resume while the stream still
  // runs puts the run back in the queue at the end of the stream, and the
  // cancel that stopped the stream answers 409 "already ended".
  test("a resume asked for during the stream does not turn the cancel into a conflict", async () => {
    // One slot, and a second run in the queue: the slot that the cancel
    // frees goes to it, so the resume stays in the queue.
    const { executor, canceller } = setup({ liveRunLimit: 1 })
    const run = await executor.submit({ agentId: "slow-tool", trigger: manual })
    await waitFor(() => executor.slots().live === 1, "a live run")
    const next = await executor.submit({ agentId: "echo", trigger: manual })
    executor.resume(run.id)

    const cancelled = await canceller.cancel(run.id)

    expect(cancelled.state).toBe("cancelled")
    // The resume left the queue: the run does not start again.
    expect(executor.slots()).toEqual({ live: 1, queued: 0 })
    await canceller.cancel(next.id)
    await executor.idle()
    expect((await getRun(db, run.id))?.state).toBe("cancelled")
    await executor.close()
  })
})

describe("cancel of a queued run", () => {
  test("takes the run out of the queue, and it never starts", async () => {
    const { executor, canceller } = setup({ liveRunLimit: 1 })
    const first = await executor.submit({
      agentId: "slow-tool",
      trigger: manual,
    })
    const second = await executor.submit({
      agentId: "slow-tool",
      trigger: manual,
    })
    await waitFor(() => executor.slots().live === 1, "a live run")
    expect(executor.slots().queued).toBe(1)

    const cancelled = await canceller.cancel(second.id)
    expect(cancelled.state).toBe("cancelled")
    expect(cancelled.startedAt).toBeNull()
    expect(executor.slots().queued).toBe(0)
    expect(await storedEvents(second.id)).toEqual([
      { type: "run.cancel", from: "queued", step: null, seq: 1 },
    ])

    await canceller.cancel(first.id)
    await executor.idle()
    expect((await getRun(db, second.id))?.state).toBe("cancelled")
    expect(await storedEvents(second.id)).toHaveLength(1)
    await executor.close()
  })
})

describe("cancel of a waiting run", () => {
  test("needs no process: the state changes and the marker comes", async () => {
    const { executor, canceller, states } = setup()
    // A waiting run has no process, so the test puts it in the state.
    const run = await createRun(db, {
      agentId: "slow-tool",
      trigger: manual,
      title: "Waiting",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    await moveRun(db, run.id, "waiting")
    expect(executor.slots()).toEqual({ live: 0, queued: 0 })

    const cancelled = await canceller.cancel(run.id)
    expect(cancelled.state).toBe("cancelled")
    expect(cancelled.endedAt).not.toBeNull()
    expect(await storedEvents(run.id)).toEqual([
      { type: "run.cancel", from: "waiting", step: null, seq: 1 },
    ])
    expect(states).toContain(`${run.id}:cancelled`)
    await executor.close()
  })

  // Bug: the last step time of a cancelled run read one value live and
  // another after a reload. The notice of an event that the service writes
  // must carry the time of its row, as a replay does.
  test("the live notice of the marker has the time that the log took it", async () => {
    const { executor, canceller, times } = setup()
    const run = await createRun(db, {
      agentId: "slow-tool",
      trigger: manual,
      title: "Waiting",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    await moveRun(db, run.id, "waiting")

    await canceller.cancel(run.id)
    const [marker] = await readEventLog(db, run.id)
    expect(times.get(1)).toBe(marker!.at.getTime())
    await executor.close()
  })

  test("a resume that claims the run first is not overridden by a cancel from waiting", async () => {
    const { executor } = setup()
    const run = await createRun(db, {
      agentId: "slow-tool",
      trigger: manual,
      title: "Racing",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    await moveRun(db, run.id, "waiting")
    // The resume claims the run after the cancel read `waiting` and before
    // the cancel writes: the test plays the claim in that gap.
    let claimed = false
    const racing: Executor = {
      ...executor,
      async settleCancelled(runId, from) {
        if (!claimed) {
          claimed = true
          await moveRun(db, runId, "running")
        }
        return executor.settleCancelled(runId, from)
      },
    }
    const cancelled = await createCanceller({
      db,
      executor: racing,
    }).cancel(run.id)
    expect(cancelled.state).toBe("cancelled")
    // The run was running at the write, so the marker must say so.
    expect((await storedEvents(run.id)).at(-1)).toMatchObject({
      type: "run.cancel",
      from: "running",
    })
    await executor.close()
  })

  test("a run left in running with no process ends the same way", async () => {
    const { executor, canceller } = setup()
    const run = await createRun(db, {
      agentId: "slow-tool",
      trigger: manual,
      title: "Left",
      pool: "api",
    })
    await moveRun(db, run.id, "running")
    const cancelled = await canceller.cancel(run.id)
    expect(cancelled.state).toBe("cancelled")
    expect((await storedEvents(run.id)).at(-1)).toMatchObject({
      type: "run.cancel",
      from: "running",
    })
    await executor.close()
  })
})

describe("cancel of runs that cannot be cancelled", () => {
  test("a run that ended or was cancelled is a conflict, and nothing changes", async () => {
    const { executor, canceller } = setup({ delayMs: 0, deltaDelayMs: 0 })
    const run = await executor.submit({ agentId: "slow-tool", trigger: manual })
    await executor.idle()
    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    const before = await storedEvents(run.id)
    const error = await canceller.cancel(run.id).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CancelError)
    expect((error as CancelError).reason).toBe("already_ended")
    expect(await storedEvents(run.id)).toEqual(before)

    await executor.close()

    // A run that was cancelled cannot be cancelled again, and keeps one marker.
    const slow = setup()
    const second = await slow.executor.submit({
      agentId: "slow-tool",
      trigger: manual,
    })
    await slow.canceller.cancel(second.id)
    const again = await slow.canceller
      .cancel(second.id)
      .catch((e: unknown) => e)
    expect((again as CancelError).reason).toBe("already_ended")
    expect(
      (await storedEvents(second.id)).filter(
        (event) => event.type === "run.cancel",
      ),
    ).toHaveLength(1)
    await slow.executor.close()
  })
})

describe("POST /api/runs/:id/cancel", () => {
  let executor: Executor
  let server: HttpServer
  let base: string

  beforeAll(async () => {
    executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: createFakeRunner({
        recordings: { start: "notes-plan" },
        delayMs: 300,
        deltaDelayMs: 100,
      }),
    })
    server = startServer({
      config,
      deps: { db },
      routes: engineRoutes({ config, registry, db, executor }),
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
    api = fetchAs(await signIn(db))
  })

  afterAll(async () => {
    await executor.close()
    await server.stop()
  })

  const post = (path: string) =>
    api(`${base}${path}`, {
      method: "POST",
      headers: { host: new URL(origin).host, origin },
    })

  test("cancels a live run, and the run stream ends with cancelled", async () => {
    const run = await executor.submit({ agentId: "echo", trigger: manual })
    const stream = await api(`${base}/api/runs/${run.id}/events`, {
      headers: { host: new URL(origin).host },
    })
    const reader = stream.body?.getReader()
    if (!reader) throw new Error("No stream body.")
    const decoder = new TextDecoder()
    let text = ""
    const read = (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        text += decoder.decode(value)
      }
    })()

    await waitFor(() => text.includes("event: step.start"), "the stream start")
    const response = await post(`/api/runs/${run.id}/cancel`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as CancelRunResponse
    expect(body.run.state).toBe("cancelled")
    await read
    expect(text).toContain("event: run.cancel")
    expect(text).toContain('"type":"end","state":"cancelled"')
    expect(text.indexOf("event: run.cancel")).toBeLessThan(
      text.indexOf("event: end"),
    )
  })

  test("answers 409 for an ended run and 404 for an unknown one", async () => {
    const run = await executor.submit({ agentId: "echo", trigger: manual })
    expect((await post(`/api/runs/${run.id}/cancel`)).status).toBe(200)
    const again = await post(`/api/runs/${run.id}/cancel`)
    expect(again.status).toBe(409)
    expect(((await again.json()) as ApiError).error.code).toBe("conflict")
    expect(
      (await post("/api/runs/00000000-0000-4000-8000-000000000000/cancel"))
        .status,
    ).toBe(404)
    expect((await post("/api/runs/not-an-id/cancel")).status).toBe(404)
  })
})
