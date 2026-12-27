import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { z } from "zod"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  defineTool,
  definePlaceholder,
  manual,
  webhook,
  type Agent,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Registry } from "../registry"
import type {
  AgentOutcomesResponse,
  ApiError,
  RunDetailResponse,
  AllRunsResponse,
  RunListResponse,
  RunResponse,
} from "./api-types"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

const noInput = defineAgent({
  id: "no-input",
  description: "A manual agent that takes no input.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "No input",
  prompt: () => "Say hello.",
})
const hookOnly = defineAgent({
  id: "hook-only",
  description: "An agent that only a webhook starts.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [webhook()],
  tools: [
    defineTool({
      name: "demo.read_note",
      description: "Read.",
      effect: "read",
      input: z.object({ name: z.string() }),
      handler: async () => "x",
    }),
  ],
  limits: { maxTurns: 3 },
  title: () => "Hook",
  prompt: () => "Hook.",
})
const placeholder = definePlaceholder({
  id: "later",
  description: "A placeholder.",
  order: 1,
})

const agents: Agent[] = [echo, noInput, hookOnly]
const registry: Registry = {
  list: () => [...agents, placeholder],
  agents: () => agents,
  get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer
let base: string

function boot() {
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: createFakeRunner({
      recordings: (agent) =>
        agent.id === "echo" ? { start: "echo-read" } : { start: "text" },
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
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  boot()
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function post(path: string, body?: unknown, raw?: string) {
  return api(`${base}${path}`, {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${server.port}`,
      "content-type": "application/json",
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
}

async function errorOf(response: Response): Promise<ApiError["error"]> {
  return ((await response.json()) as ApiError).error
}

describe("POST /api/runs", () => {
  test("starts a manual run and returns the run record", async () => {
    const response = await post("/api/runs", {
      agentId: "echo",
      input: "  groceries ",
    })
    expect(response.status).toBe(201)
    const { run } = (await response.json()) as RunResponse
    expect(run).toMatchObject({
      agentId: "echo",
      number: 1,
      state: "queued",
      trigger: { kind: "manual", detail: null },
      input: "groceries",
      title: "Echo groceries",
      pool: "api",
      resultSentence: null,
      failedStep: null,
    })
    expect(run.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(run).not.toHaveProperty("mapperState")
    await executor.idle()

    const read = await api(`${base}/api/runs/${run.id}`)
    const detail = (await read.json()) as RunDetailResponse
    expect(detail.run.state).toBe("succeeded")
    expect(detail.run.resultSentence).toBeTruthy()
    expect(detail.run.costUsd).toBeGreaterThan(0)
    expect(detail.steps.map((step) => step.step)).toEqual(
      detail.steps.map((_, index) => index + 1),
    )
    expect(detail.steps.find((step) => step.kind === "tool")).toMatchObject({
      toolName: "demo.read_note",
      status: "done",
    })
    // An agent with a manual trigger and no input starts with a null input.
    const bare = await post("/api/runs", { agentId: "no-input" })
    expect(bare.status).toBe(201)
    const { run: bareRun } = (await bare.json()) as RunResponse
    expect(bareRun.input).toBeNull()
    await executor.idle()
  })

  test("answers 404 for an unknown agent", async () => {
    const one = await post("/api/runs", { agentId: "nope" })
    expect(one.status).toBe(404)
    expect((await errorOf(one)).code).toBe("not_found")
    const empty = await api(`${base}/api/agents/later/runs`)
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual({
      runs: [],
      nextCursor: null,
      missed: [],
      feed: [],
      counts: {
        all: 0,
        queued: 0,
        running: 0,
        waiting: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        missed: 0,
      },
    })
    const missing = await api(`${base}/api/agents/nope/runs`)
    expect(missing.status).toBe(404)
  })

  test("answers 409 for a placeholder", async () => {
    const response = await post("/api/runs", { agentId: "later" })
    expect(response.status).toBe(409)
    const error = await errorOf(response)
    expect(error.code).toBe("conflict")
    expect(error.message).toContain("placeholder")
  })

  test("answers 400 for input that does not fit the trigger", async () => {
    const cases: [string, unknown][] = [
      ["/api/runs", { agentId: "echo" }],
      ["/api/runs", { agentId: "echo", input: "   " }],
      ["/api/runs", { agentId: "echo", input: 5 }],
      ["/api/runs", { agentId: "echo", input: "x".repeat(10_001) }],
      ["/api/runs", { agentId: "echo", input: "a", extra: true }],
      ["/api/runs", { agentId: "no-input", input: "unwanted" }],
      ["/api/runs", { agentId: "hook-only" }],
      ["/api/runs", {}],
      ["/api/runs", { agentId: 7 }],
    ]
    for (const [path, body] of cases) {
      const response = await post(path, body)
      expect([path, body, response.status]).toEqual([path, body, 400])
      expect((await errorOf(response)).code).toBe("bad_request")
    }
    const broken = await post("/api/runs", undefined, "{not json")
    expect(broken.status).toBe(400)
    const array = await post("/api/runs", undefined, "[1]")
    expect(array.status).toBe(400)
  })
})

describe("the body limit", () => {
  test("answers 413 for a body over the limit, with and without a length", async () => {
    const big = JSON.stringify({ agentId: "echo", input: "x".repeat(70_000) })
    const withLength = await post("/api/runs", undefined, big)
    expect(withLength.status).toBe(413)
    // A stream has no Content-Length, so the reader must count the bytes.
    const stream = await api(`${base}/api/runs`, {
      method: "POST",
      headers: {
        origin: `http://127.0.0.1:${server.port}`,
        "content-type": "application/json",
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big))
          controller.close()
        },
      }),
      duplex: "half",
    } as RequestInit)
    expect(stream.status).toBe(413)
  })
})

describe("a service that shuts down", () => {
  test("answers 503 for a new run", async () => {
    const closing = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: createFakeRunner({ recordings: { start: "text" } }),
    })
    const other = startServer({
      config,
      deps: {
        db,
      },
      routes: engineRoutes({ config, registry, db, executor: closing }),
      staticDir: "/nonexistent",
      port: 0,
    })
    await closing.close()
    const response = await api(`http://127.0.0.1:${other.port}/api/runs`, {
      method: "POST",
      headers: {
        origin: `http://127.0.0.1:${other.port}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ agentId: "echo", input: "x" }),
    })
    await other.stop()
    expect(response.status).toBe(503)
    expect((await errorOf(response)).code).toBe("unavailable")
  })
})

describe("GET /api/runs/:id", () => {
  test("answers 404 for an unknown run and for a bad id", async () => {
    const missing = await api(
      `${base}/api/runs/00000000-0000-4000-8000-000000000099`,
    )
    expect(missing.status).toBe(404)
    const bad = await api(`${base}/api/runs/not-an-id`)
    expect(bad.status).toBe(404)
    expect((await errorOf(bad)).code).toBe("not_found")
  })
})

describe("GET /api/agents/:id/runs", () => {
  test("lists the runs newest first with a cursor", async () => {
    for (let index = 0; index < 5; index++) {
      const response = await post("/api/runs", {
        agentId: "echo",
        input: `note ${index}`,
      })
      expect(response.status).toBe(201)
    }
    await executor.idle()

    const first = await api(`${base}/api/agents/echo/runs?limit=3`)
    const page = (await first.json()) as RunListResponse
    const numbers = page.runs.map((run) => run.number)
    expect(numbers).toEqual([...numbers].toSorted((a, b) => b - a))
    expect(page.runs).toHaveLength(3)
    expect(page.nextCursor).toBe(numbers.at(-1) ?? null)

    const second = await api(
      `${base}/api/agents/echo/runs?limit=100&before=${page.nextCursor}`,
    )
    const rest = (await second.json()) as RunListResponse
    expect(rest.runs.every((run) => run.number < (page.nextCursor ?? 0))).toBe(
      true,
    )
    expect(rest.nextCursor).toBeNull()
    expect(page.runs.length + rest.runs.length).toBe(6)

    for (const agentId of [
      "no-input",
      "echo",
      "no-input",
      "echo",
      "no-input",
    ]) {
      const started = await post("/api/runs", {
        agentId,
        ...(agentId === "echo" ? { input: "tea" } : {}),
      })
      expect(started.status).toBe(201)
    }
    await executor.idle()

    const all = (await (
      await api(`${base}/api/runs?limit=200`)
    ).json()) as AllRunsResponse
    expect(new Set(all.runs.map((run) => run.agentId))).toEqual(
      new Set(["echo", "no-input"]),
    )
    const times = all.runs.map((run) => Date.parse(run.createdAt))
    expect(times).toEqual([...times].toSorted((a, b) => b - a))
    // The counts cover all runs of all agents. The feed holds them too.
    expect(all.counts.all).toBe(all.runs.length)
    expect(all.nextCursor).toBeNull()
    expect(all.feed.length).toBeGreaterThan(0)

    // Pages of three cover each run once, also when runs share a millisecond.
    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const url: string = `${base}/api/runs?limit=3${cursor ? `&before=${cursor}` : ""}`
      const page = (await (await api(url)).json()) as AllRunsResponse
      expect(page.runs.length).toBeLessThanOrEqual(3)
      seen.push(...page.runs.map((run) => run.id))
      cursor = page.nextCursor
      pages++
    } while (cursor !== null && pages < 50)
    expect(seen).toEqual(all.runs.map((run) => run.id))
  })

  test("lists the missed slots of the agent on the first page only", async () => {
    await db.query(
      `INSERT INTO missed_slots
         (agent_id, from_at, to_at, slot_count, first_slot, last_slot)
       VALUES ('echo', '2026-06-10T10:00:00Z', '2026-06-13T05:30:00Z', 2,
               '2026-06-11T07:00[Europe/Berlin]', '2026-06-12T07:00[Europe/Berlin]')`,
    )
    const first = (await (
      await api(`${base}/api/agents/echo/runs`)
    ).json()) as RunListResponse
    expect(first.missed).toHaveLength(1)
    expect(first.missed[0]).toMatchObject({
      agentId: "echo",
      from: "2026-06-10T10:00:00.000Z",
      to: "2026-06-13T05:30:00.000Z",
      slotCount: 2,
      firstSlot: "2026-06-11T07:00[Europe/Berlin]",
      lastSlot: "2026-06-12T07:00[Europe/Berlin]",
    })
    const later = (await (
      await api(`${base}/api/agents/echo/runs?before=1`)
    ).json()) as RunListResponse
    expect(later.missed).toEqual([])
    {
      const first = (await (
        await api(`${base}/api/runs`)
      ).json()) as AllRunsResponse
      expect(first.missed.map((entry) => entry.agentId)).toEqual(["echo"])
      expect(first.counts.missed).toBe(1)
      const other = (await (
        await api(`${base}/api/runs?agent=no-input`)
      ).json()) as AllRunsResponse
      expect(other.missed).toEqual([])
      const withCursor = (await (
        await api(
          `${base}/api/runs?limit=1&before=${first.runs[0] ? `${Date.parse(first.runs[0].createdAt)}_${first.runs[0].id}` : ""}`,
        )
      ).json()) as AllRunsResponse
      expect(withCursor.missed).toEqual([])
      await db.query("DELETE FROM missed_slots")
    }
    await db.query("DELETE FROM missed_slots")
  })

  test("answers 400 for a bad limit or cursor", async () => {
    for (const query of [
      "limit=0",
      "limit=201",
      "limit=abc",
      "before=0",
      "before=abc",
    ]) {
      const response = await api(`${base}/api/agents/echo/runs?${query}`)
      expect([query, response.status]).toEqual([query, 400])
    }
  })
})

describe("GET /api/runs", () => {
  test("cuts the runs and the counts to an agent, a trigger and a state", async () => {
    const mine = (await (
      await api(`${base}/api/runs?agent=no-input&limit=200`)
    ).json()) as AllRunsResponse
    expect(mine.runs.length).toBeGreaterThan(0)
    expect(mine.runs.every((run) => run.agentId === "no-input")).toBe(true)
    expect(mine.counts.all).toBe(mine.runs.length)

    const hooks = (await (
      await api(`${base}/api/runs?trigger=webhook`)
    ).json()) as AllRunsResponse
    expect(hooks.runs).toEqual([])
    expect(hooks.counts.all).toBe(0)

    const failed = (await (
      await api(`${base}/api/runs?filter=failed`)
    ).json()) as AllRunsResponse
    expect(failed.feed).toEqual([])
    expect(failed.runs.length).toBeGreaterThan(0)
  })

  test("answers 404 for an unknown agent and 400 for a bad query", async () => {
    expect((await api(`${base}/api/runs?agent=nope`)).status).toBe(404)
    for (const query of [
      "limit=0",
      "limit=201",
      "before=abc",
      "before=1_2",
      "trigger=email",
      "filter=sad",
    ]) {
      const response = await api(`${base}/api/runs?${query}`)
      expect([query, response.status]).toEqual([query, 400])
    }
  })
})

describe("after a restart", () => {
  test("a new executor and server return the same records", async () => {
    const response = await post("/api/runs", { agentId: "echo", input: "old" })
    const { run } = (await response.json()) as RunResponse
    await executor.idle()
    const before = (await (
      await api(`${base}/api/runs/${run.id}`)
    ).json()) as RunDetailResponse
    const listBefore = (await (
      await api(`${base}/api/agents/echo/runs?limit=200`)
    ).json()) as RunListResponse

    await server.stop()
    await executor.close()
    boot()

    const after = (await (
      await api(`${base}/api/runs/${run.id}`)
    ).json()) as RunDetailResponse
    expect(after).toEqual(before)
    expect(after.steps.length).toBeGreaterThan(0)
    const listAfter = (await (
      await api(`${base}/api/agents/echo/runs?limit=200`)
    ).json()) as RunListResponse
    expect(listAfter).toEqual(listBefore)
  })
})

// A preset must not trim older history or silently override explicit dates.
test("all outcomes include a 400-day-old run and reject mixed date ranges", async () => {
  const agentId = "historical"
  const { id } = await createRun(db, {
    agentId,
    trigger: { kind: "manual" },
    title: "Work",
    pool: "plan",
  })
  await db.query(
    "UPDATE runs SET state = 'succeeded', created_at = now() - interval '400 days', ended_at = now() - interval '400 days' WHERE id = $1",
    [id],
  )
  const read = (query: string) =>
    api(`${base}/api/agents/${agentId}/outcomes?${query}`)
  const all = await read("window=all")
  expect(all.status).toBe(200)
  expect(
    ((await all.json()) as AgentOutcomesResponse).outcomes.runs,
  ).toMatchObject({ total: 1, succeeded: 1 })
  for (const query of [
    "window=all&from=2025-01-01",
    "window=all&to=2026-01-01",
    "from=2025-01-01&to=2026-01-03",
  ]) {
    expect((await read(query)).status).toBe(400)
  }
  expect((await read("from=2025-01-01&to=2026-01-02")).status).toBe(200)
})
