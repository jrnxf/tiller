import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createFakeRunner } from "../runtime/fake-runner"
import { createExecutor, type Executor } from "./executor"
import { buildFeed, parseFeedFilter } from "./feed"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type {
  ApiFeedEntry,
  ApiMissedSlots,
  ApiRun,
  RunListResponse,
} from "../http/api-types"
import type { Registry } from "../registry"
import type { Agent } from "@/platform/define"

let nextNumber = 100

function run(
  state: ApiRun["state"],
  label: string | null = null,
  createdAt = "2026-06-10T10:00:00.000Z",
): ApiRun {
  const number = nextNumber++
  return {
    id: `id-${number}`,
    agentId: "digest",
    number,
    state,
    trigger: { kind: "schedule", detail: null },
    retryOf: null,
    continues: null,
    chain: `id-${number}`,
    input: null,
    title: `Run ${number}`,
    pool: "plan",
    model: null,
    effort: null,
    maxUsd: null,
    resultSentence: state === "succeeded" ? "Done" : null,
    label,
    resultLevel: null,
    resultUrl: null,
    pullRequest: null,
    handoff: null,
    handoffFrom: null,
    modelPick: null,
    workspace: null,
    attachments: [],
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    failureCause: null,
    hold: null,
    costUsd: 0,
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    createdAt,
    startedAt: null,
    endedAt: null,
  }
}

function missed(to: string, slotCount = 2): ApiMissedSlots {
  return {
    id: `missed-${to}`,
    agentId: "digest",
    cause: "down",
    from: "2026-06-09T10:00:00.000Z",
    to,
    slotCount,
    firstSlot: "2026-06-09T07:00[Europe/Berlin]",
    lastSlot: "2026-06-10T07:00[Europe/Berlin]",
  }
}

// Newest first, as the route lists them.
function at(minute: number) {
  return `2026-06-10T10:${String(minute).padStart(2, "0")}:00.000Z`
}

const kinds = (entries: ApiFeedEntry[]) => entries.map((e) => e.kind)

describe("buildFeed missed slots and queued runs", () => {
  test("a missed entry carries its reason and sits by time", () => {
    const runs = [
      run("succeeded", null, at(30)),
      run("succeeded", null, at(10)),
    ]
    const gap = missed(at(20))
    const { entries } = buildFeed({ runs, missed: [gap], filter: "all" })
    expect(kinds(entries)).toEqual(["run", "missed", "run"])
    const entry = entries[1]
    expect(entry?.kind === "missed" && entry.reason).toBe(
      "The service was down. 2 slots fell outside the catch-up window.",
    )
    expect(entry?.kind === "missed" && entry.reason).not.toMatch(/\d{4}-\d\d/)
    // One slot is said in the singular.
    const single = buildFeed({
      runs: [],
      missed: [missed(at(30), 1)],
      filter: "all",
    }).entries[0]
    expect(single?.kind === "missed" && single.reason).toContain("1 slot fell")
  })

  test("a queued run is an entry with a reason", () => {
    const queued = run("queued", null, at(30))
    const { entries } = buildFeed({ runs: [queued], missed: [], filter: "all" })
    expect(entries).toHaveLength(1)
    const entry = entries[0]
    expect(entry?.kind).toBe("queued")
    expect(entry?.kind === "queued" ? entry.reason.length : 0).toBeGreaterThan(
      0,
    )
    expect(entry?.kind === "queued" && entry.run).toBe(queued)
  })
})

describe("buildFeed counts and filters", () => {
  const runs = [
    run("queued", null, at(59)),
    run("failed", null, at(58)),
    run("succeeded", "x", at(50)),
    run("succeeded", "x", at(40)),
    run("succeeded", "x", at(30)),
    run("cancelled", null, at(20)),
  ]
  const gap = [missed(at(10))]

  test("counts each run once over the whole feed", () => {
    const { counts } = buildFeed({ runs, missed: gap, filter: "failed" })
    expect(counts).toEqual({
      all: 6,
      queued: 1,
      running: 0,
      waiting: 0,
      succeeded: 3,
      failed: 1,
      cancelled: 1,
      missed: 1,
    })
  })

  test.each([
    ["failed", ["run"]],
    ["succeeded", ["run", "run", "run"]],
    ["queued", ["queued"]],
    ["missed", ["missed"]],
    ["all", ["queued", "run", "run", "run", "run", "run", "missed"]],
  ] as const)("the %s filter keeps its entries", (filter, expected) => {
    const entries = buildFeed({ runs, missed: gap, filter }).entries
    expect(kinds(entries)).toEqual([...expected])
  })

  test("a counts override replaces the counts, not the entries", () => {
    const override = {
      all: 99,
      queued: 0,
      running: 0,
      waiting: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      missed: 0,
    }
    const result = buildFeed({
      runs,
      missed: gap,
      filter: "all",
      counts: override,
    })
    expect(result.counts).toEqual(override)
    expect(result.entries).toHaveLength(7)
  })
})

describe("parseFeedFilter", () => {
  test("accepts the filters and the empty value", () => {
    expect(parseFeedFilter(null)).toBe("all")
    expect(parseFeedFilter("failed")).toBe("failed")
    expect(parseFeedFilter("missed")).toBe("missed")
    expect(parseFeedFilter("nope")).toBeNull()
  })
})

describe("GET /api/agents/:id/runs feed", () => {
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  const agents: Agent[] = [echo]
  const registry: Registry = {
    list: () => agents,
    agents: () => agents,
    get: (id) => agents.find((entry) => entry.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
  let postgres: TestPostgres
  let db: Db
  // Each request goes as a signed-in browser (sign-in spec 5.9).
  let api: ReturnType<typeof fetchAs>
  let executor: Executor
  let server: HttpServer
  let base = ""

  beforeAll(async () => {
    postgres = await startPostgres()
    await migrate(postgres.url)
    db = createDb(postgres.url)
    api = fetchAs(await signIn(db))
    executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
    })
    server = startServer({
      config,
      deps: { db },
      routes: engineRoutes({ config, registry, db, executor }),
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
  }, POSTGRES_START_TIMEOUT_MS)

  afterAll(async () => {
    await server?.stop()
    await executor?.close()
    await db?.close()
    await postgres?.stop()
  })

  test("returns the feed, the counts and the filter", async () => {
    for (let index = 0; index < 2; index++) {
      const response = await api(`${base}/api/runs`, {
        method: "POST",
        headers: {
          origin: `http://127.0.0.1:${server.port}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ agentId: "echo", input: `n${index}` }),
      })
      expect(response.status).toBe(201)
    }
    await executor.idle()
    await db.query(
      `INSERT INTO missed_slots
         (agent_id, from_at, to_at, slot_count, first_slot, last_slot)
       VALUES ('echo', '2026-06-10T10:00:00Z', '2026-06-13T05:30:00Z', 2,
               '2026-06-11T07:00[Europe/Berlin]', '2026-06-12T07:00[Europe/Berlin]')`,
    )
    const all = (await (
      await api(`${base}/api/agents/echo/runs`)
    ).json()) as RunListResponse
    expect(all.counts.all).toBe(2)
    expect(all.counts.missed).toBe(1)
    expect(all.feed.map((entry) => entry.kind)).toContain("missed")

    const only = (await (
      await api(`${base}/api/agents/echo/runs?filter=missed`)
    ).json()) as RunListResponse
    expect(only.feed.map((entry) => entry.kind)).toEqual(["missed"])
    expect(only.counts).toEqual(all.counts)
    expect(only.runs).toHaveLength(2)

    const bad = await api(`${base}/api/agents/echo/runs?filter=nope`)
    expect(bad.status).toBe(400)
  })
})
