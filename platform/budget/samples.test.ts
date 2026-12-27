import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { appendEvents, createRun, getRun, setRunUsage } from "../db/runs"
import { latestWindowSamplesSql, sumCostByAgent } from "../db/usage"
import { engineRoutes } from "../http/engine-routes"
import { usageRoutes } from "../http/routes/usage"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { monthPeriod, planPeriod, readUsage } from "./samples"
import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  definePlaceholder,
  manual,
  type Agent,
  type AgentDefinition,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { resetDb } from "@/platform/testing/reset-db"
import { listRunSamples } from "@/tests/support/samples"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { RateLimitSampleEvent } from "@jrnxf/tiller/chat/protocol"

import type { UsageResponse } from "../http/api-types"
import type { Registry } from "../registry"

const fixtureDir = join(import.meta.dir, "../../tests/fixtures/sdk")
const dayMs = 24 * 60 * 60 * 1000

// The recorded fixture of check C2 (spec 5.10): one rate_limit_event that
// holds the 7-day window only under the untyped unifiedWindows.
const c2Fixture = "text"
const c2ResetsAt = 1796133600

function planAgent(id: string, usdPerWeek: number): Agent {
  return defineAgent({
    ...shared(id),
    pool: "plan",
    budget: { usdPerWeek, atBudget: "ask" },
  })
}

function apiAgent(id: string, usdPerMonth: number): Agent {
  return defineAgent({
    ...shared(id),
    pool: "api",
    budget: { usdPerMonth, atBudget: "queue" },
  })
}

function shared(id: string): Omit<AgentDefinition, "pool" | "budget"> {
  return {
    id,
    description: `The agent ${id}.`,
    model: "claude-haiku-5-5",
    triggers: [manual()],
    tools: [],
    limits: { maxTurns: 3 },
    title: () => id,
    prompt: () => "Say hello.",
  }
}

function registryOf(agents: Agent[]): Registry {
  const placeholder = definePlaceholder({
    id: "later",
    description: "A placeholder.",
    order: 1,
  })
  return {
    list: () => [...agents, placeholder],
    agents: () => agents,
    get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
}

async function loadLines(dir: string, name: string): Promise<unknown[]> {
  const text = await readFile(join(dir, `${name}.jsonl`), "utf8")
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown)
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

async function runOnce(agent: Agent) {
  const executor = createExecutor({
    db,
    registry: registryOf([agent]),
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: c2Fixture }),
  })
  try {
    const run = await executor.submit({
      agentId: agent.id,
      trigger: { kind: "manual" },
    })
    await executor.idle()
    const ended = await getRun(db, run.id)
    if (ended === null) throw new Error("The run is gone.")
    return ended
  } finally {
    await executor.close()
  }
}

describe("usage samples", () => {
  test("a run with the C2 event shape stores a sample of its 7-day window", async () => {
    const run = await runOnce(planAgent("c2-shape", 5))
    expect(run.state).toBe("succeeded")
    const samples = await listRunSamples(db, run.id)
    expect(samples).toEqual([
      {
        runId: run.id,
        seq: expect.any(Number),
        window: "seven_day",
        utilization: 0.43,
        resetsAt: new Date(c2ResetsAt * 1000),
        status: "allowed",
        sampledAt: expect.any(Date),
      },
    ])
  })

  test("each run stores its total_cost_usd, and the column says it is an estimate", async () => {
    const lines = await loadLines(fixtureDir, c2Fixture)
    const result = lines.findLast(
      (message): message is { total_cost_usd: number } =>
        typeof message === "object" &&
        message !== null &&
        (message as { type?: unknown }).type === "result",
    )
    const run = await runOnce(planAgent("run-cost", 5))
    expect(run.costUsd).toBeCloseTo(result?.total_cost_usd ?? -1, 6)

    const rows = await db.query<{ comment: string | null }>(
      `SELECT col_description('runs'::regclass, attnum) AS comment
       FROM pg_attribute
       WHERE attrelid = 'runs'::regclass AND attname = 'cost_usd'`,
    )
    expect(rows[0]?.comment ?? "").toContain("estimate")
  })
})

describe("planPeriod", () => {
  const now = new Date("2026-11-28T12:00:00Z")

  test("follows the 7-day window of the plan while its reset is ahead", () => {
    const resetsAt = new Date("2026-12-01T14:00:00Z")
    expect(planPeriod(resetsAt, now)).toEqual({
      start: new Date(resetsAt.getTime() - 7 * dayMs),
      end: resetsAt,
      aligned: true,
    })
  })

  test("takes the last 7 days when no window is known", () => {
    expect(planPeriod(null, now)).toEqual({
      start: new Date(now.getTime() - 7 * dayMs),
      end: now,
      aligned: false,
    })
  })

  test("rolls the window forward by whole weeks when its reset has passed", () => {
    // The plan resets on a 7-day schedule, and no newer sample came. The
    // spend of the old window must not count.
    const resetsAt = new Date("2026-11-27T14:00:00Z")
    const next = new Date(resetsAt.getTime() + 7 * dayMs)
    expect(planPeriod(resetsAt, now)).toEqual({
      start: resetsAt,
      end: next,
      aligned: false,
    })
    const far = new Date(resetsAt.getTime() - 15 * dayMs)
    const period = planPeriod(far, now)
    expect(period.end.getTime() - period.start.getTime()).toBe(7 * dayMs)
    expect(period.start.getTime()).toBeLessThanOrEqual(now.getTime())
    expect(period.end.getTime()).toBeGreaterThan(now.getTime())
    expect((period.end.getTime() - far.getTime()) % (7 * dayMs)).toBe(0)
  })
})

describe("monthPeriod", () => {
  test("goes into the next year after December", () => {
    expect(monthPeriod(new Date("2026-12-31T23:59:59Z"))).toEqual({
      start: new Date("2026-12-01T00:00:00Z"),
      end: new Date("2027-01-01T00:00:00Z"),
    })
  })
})

describe("readUsage", () => {
  // The tables are empty at the start, so the sums see only the runs of this block.
  let own: Db
  const now = new Date("2026-11-28T12:00:00Z")
  const resetsAt = new Date("2026-12-01T14:00:00Z")
  const weekStart = new Date(resetsAt.getTime() - 7 * dayMs)

  beforeAll(async () => {
    own = createDb(postgres.url)
    await resetDb(own)
  })

  afterAll(async () => {
    await own.close()
  })

  async function pastRun(
    agentId: string,
    pool: "plan" | "api",
    costUsd: number,
    createdAt: Date,
  ): Promise<string> {
    const run = await createRun(own, {
      agentId,
      trigger: { kind: "manual" },
      title: agentId,
      pool,
    })
    await setRunUsage(own, run.id, {
      costUsd,
      tokens: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        thinkingTokens: 0,
      },
    })
    // The run ended when it was created, for the period of its cost.
    await own.query(
      "UPDATE runs SET created_at = $2, ended_at = $2 WHERE id = $1",
      [run.id, createdAt],
    )
    return run.id
  }

  async function sample(
    runId: string,
    seq: number,
    body: Omit<RateLimitSampleEvent, "type">,
    at: Date,
  ): Promise<void> {
    await appendEvents(own, runId, [
      { type: "rate_limit.sample", ...body, seq },
    ])
    await own.query(
      "UPDATE run_events SET created_at = $3 WHERE run_id = $1 AND seq = $2",
      [runId, seq, at],
    )
  }

  const digest = planAgent("digest", 4)
  const triage = apiAgent("triage", 10)
  const registry = registryOf([digest, triage])
  const settings = {
    planCeiling: 0.9,
    agentPlanUsdPerWeek: 20,
    apiCreditMonthlyUsd: 100,
  }

  test("with no sample, the plan has no window and the sums still work", async () => {
    const usage = await readUsage(own, registry, settings, now)
    expect(usage.plan).toEqual({
      windows: [],
      ceiling: 0.9,
      agentShare: {
        spentUsd: 0,
        capUsd: 20,
        costIsEstimate: true,
        periodStart: new Date(
          now.getTime() - 7 * 24 * 3600 * 1000,
        ).toISOString(),
        periodEnd: now.toISOString(),
        periodFollowsPlan: false,
      },
      source: "rate_limit_event",
    })
    expect(usage.api).toEqual({
      monthlyCreditUsd: 100,
      spentUsd: 0,
      costIsEstimate: true,
      periodStart: "2026-11-01T00:00:00.000Z",
      periodEnd: "2026-12-01T00:00:00.000Z",
    })
    expect(usage.budgets.map((b) => [b.agentId, b.spentUsd])).toEqual([
      ["digest", 0],
      ["triage", 0],
    ])
  })

  test("gives the latest sample of each window, the month of API credits and each budget", async () => {
    // Plan pool: two runs in the window, one before it, one of another pool.
    const first = await pastRun(
      "digest",
      "plan",
      0.25,
      new Date("2026-11-25T08:00:00Z"),
    )
    const second = await pastRun(
      "digest",
      "plan",
      0.5,
      new Date("2026-11-28T09:00:00Z"),
    )
    await pastRun("digest", "plan", 9, new Date(weekStart.getTime() - 1000))
    await pastRun("digest", "api", 7, new Date("2026-11-27T09:00:00Z"))
    // API pool: two runs this month, one in the month before. A run of an
    // agent that is gone still counts for the credits of the month.
    await pastRun("triage", "api", 1.5, new Date("2026-11-02T08:00:00Z"))
    await pastRun("triage", "api", 2, new Date("2026-11-20T08:00:00Z"))
    await pastRun("triage", "api", 40, new Date("2026-10-31T23:00:00Z"))
    await pastRun("gone", "api", 0.75, new Date("2026-11-10T08:00:00Z"))

    const resets = resetsAt.getTime() / 1000
    await sample(
      first,
      1,
      {
        window: "seven_day",
        utilization: 0.41,
        resetsAt: resets,
        status: "allowed",
      },
      new Date("2026-11-25T08:00:05Z"),
    )
    await sample(
      second,
      1,
      {
        window: "seven_day",
        utilization: 0.43,
        resetsAt: resets,
        status: "allowed",
      },
      new Date("2026-11-28T09:00:05Z"),
    )
    // An event that names no window gives no plan window.
    await sample(
      second,
      2,
      { window: null, utilization: null, resetsAt: null, status: "allowed" },
      new Date("2026-11-28T09:00:06Z"),
    )

    const usage = await readUsage(own, registry, settings, now)
    expect(usage.plan.windows).toEqual([
      {
        name: "seven_day",
        utilization: 0.43,
        status: "allowed",
        resetsAt: resetsAt.toISOString(),
        sampledAt: "2026-11-28T09:00:05.000Z",
        expired: false,
      },
    ])
    expect(usage.api.spentUsd).toBeCloseTo(1.5 + 2 + 0.75 + 7, 6)
    // The plan runs of all agents in the window: the run before it and the
    // API-pool run do not count.
    expect(usage.plan.agentShare).toEqual({
      spentUsd: 0.75,
      capUsd: 20,
      costIsEstimate: true,
      periodStart: weekStart.toISOString(),
      periodEnd: resetsAt.toISOString(),
      periodFollowsPlan: true,
    })
    expect(usage.budgets).toEqual([
      {
        agentId: "digest",
        pool: "plan",
        period: "week",
        limitUsd: 4,
        atBudget: "ask",
        spentUsd: 0.75,
        costIsEstimate: true,
        periodStart: weekStart.toISOString(),
        periodEnd: resetsAt.toISOString(),
        periodFollowsPlan: true,
      },
      {
        agentId: "triage",
        pool: "api",
        period: "month",
        limitUsd: 10,
        atBudget: "queue",
        spentUsd: 3.5,
        costIsEstimate: true,
        periodStart: "2026-11-01T00:00:00.000Z",
        periodEnd: "2026-12-01T00:00:00.000Z",
        periodFollowsPlan: false,
      },
    ])
  })

  test("marks a window whose reset has passed as expired", async () => {
    const later = new Date(resetsAt.getTime() + 1000)
    const usage = await readUsage(own, registry, settings, later)
    expect(usage.plan.windows.map((w) => [w.name, w.expired])).toEqual([
      ["seven_day", true],
    ])
    expect(usage.budgets[0]?.periodFollowsPlan).toBe(false)
  })

  test("gives a null agent cap when the config sets none", async () => {
    const usage = await readUsage(
      own,
      registry,
      { ...settings, agentPlanUsdPerWeek: undefined },
      now,
    )
    expect(usage.plan.agentShare.capUsd).toBeNull()
    expect(usage.api.monthlyCreditUsd).toBe(100)
  })
})

describe("readUsage with live streams", () => {
  let own: Db
  const now = new Date("2026-11-28T12:00:00Z")

  beforeAll(async () => {
    own = createDb(postgres.url)
    await resetDb(own)
  })

  afterAll(async () => {
    await own.close()
  })

  async function pastRun(agentId: string, pool: "plan" | "api", usd: number) {
    const run = await createRun(own, {
      agentId,
      trigger: { kind: "manual" },
      title: agentId,
      pool,
    })
    await setRunUsage(own, run.id, {
      costUsd: usd,
      tokens: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        thinkingTokens: 0,
      },
    })
    await own.query(
      "UPDATE runs SET created_at = $2, ended_at = $2 WHERE id = $1",
      [run.id, new Date(now.getTime() - dayMs)],
    )
  }

  const registry = registryOf([planAgent("digest", 4), apiAgent("triage", 10)])
  const settings = {
    planCeiling: 0.9,
    agentPlanUsdPerWeek: 20,
    apiCreditMonthlyUsd: 100,
  }

  test("adds the spend of the live streams, as the enforcer counts it", async () => {
    await pastRun("digest", "plan", 1)
    await pastRun("triage", "api", 2)
    const live = {
      agent: (id: string) =>
        id === "digest" ? 0.5 : id === "triage" ? 0.25 : 0,
      pool: (pool: string) => (pool === "plan" ? 0.5 : 0.25),
    }
    const usage = await readUsage(own, registry, settings, now, live)
    const spent = (id: string) =>
      usage.budgets.find((budget) => budget.agentId === id)?.spentUsd
    expect(spent("digest")).toBeCloseTo(1.5, 6)
    expect(spent("triage")).toBeCloseTo(2.25, 6)
    expect(usage.plan.agentShare.spentUsd).toBeCloseTo(1.5, 6)
    expect(usage.api.spentUsd).toBeCloseTo(2.25, 6)
    // Without the live streams, only the stored runs count.
    const stored = await readUsage(own, registry, settings, now)
    expect(stored.api.spentUsd).toBeCloseTo(2, 6)
  })
})

describe("the period of the spend", () => {
  let own: Db
  const now = new Date("2026-11-28T12:00:00Z")
  const weekly = planAgent("weekly", 4)
  const triage = apiAgent("triage", 10)
  const registry = registryOf([weekly, triage])
  const settings = {
    planCeiling: 0.9,
    agentPlanUsdPerWeek: 20,
    apiCreditMonthlyUsd: 100,
  }
  const noTokens = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    thinkingTokens: 0,
  }

  beforeAll(async () => {
    own = createDb(postgres.url)
    await resetDb(own)
  })

  afterAll(async () => {
    await own.close()
  })

  async function seed(
    agentId: string,
    pool: "plan" | "api",
    costUsd: number,
    when: { createdAt: Date; endedAt: Date | null },
  ): Promise<string> {
    const run = await createRun(own, {
      agentId,
      trigger: { kind: "manual" },
      title: agentId,
      pool,
    })
    await setRunUsage(own, run.id, { costUsd, tokens: noTokens })
    await own.query(
      "UPDATE runs SET created_at = $2, ended_at = $3 WHERE id = $1",
      [run.id, when.createdAt, when.endedAt],
    )
    return run.id
  }

  test("a run counts in the period where it ended, not where it began", async () => {
    const start = new Date("2026-11-27T00:00:00Z")
    const before = new Date("2026-11-26T23:00:00Z")
    await seed("digest", "plan", 3, {
      createdAt: before,
      endedAt: new Date("2026-11-27T01:00:00Z"),
    })
    await seed("digest", "plan", 100, {
      createdAt: new Date("2026-11-26T20:00:00Z"),
      endedAt: before,
    })
    const spent = await sumCostByAgent(own, { pool: "plan", since: start })
    expect(spent.get("digest")).toBeCloseTo(3, 6)
  })

  test("a run that ended after the clock of the service, and a run that has not ended, still count", async () => {
    // Postgres keeps microseconds and a JS date keeps milliseconds, so a run
    // can end after the moment the service reads as now. The sum has no end.
    await seed("late", "plan", 4, {
      createdAt: new Date("2026-11-27T10:00:00Z"),
      endedAt: new Date(Date.now() + 60_000),
    })
    // A run that has not ended counts in the current period.
    await seed("live", "plan", 2, {
      createdAt: new Date("2026-11-20T00:00:00Z"),
      endedAt: null,
    })
    const spent = await sumCostByAgent(own, {
      pool: "plan",
      since: new Date("2026-11-27T00:00:00Z"),
    })
    expect(spent.get("late")).toBeCloseTo(4, 6)
    expect(spent.get("live")).toBeCloseTo(2, 6)
  })

  test("after the reset time passes with no newer sample, the old window spend does not count", async () => {
    // The window reset 2 days ago. Its last spend was 9 days ago to 2 days
    // ago, and a run of the new window cost 1.
    const resetsAt = new Date(now.getTime() - 2 * dayMs)
    const old = await seed("weekly", "plan", 50, {
      createdAt: new Date(now.getTime() - 3 * dayMs),
      endedAt: new Date(now.getTime() - 3 * dayMs),
    })
    await seed("weekly", "plan", 1, {
      createdAt: new Date(now.getTime() - dayMs),
      endedAt: new Date(now.getTime() - dayMs),
    })
    await appendEvents(own, old, [
      {
        type: "rate_limit.sample",
        seq: 1,
        window: "seven_day",
        utilization: 0.4,
        resetsAt: resetsAt.getTime() / 1000,
        status: "allowed",
      },
    ])
    const usage = await readUsage(own, registry, settings, now)
    const week = usage.budgets.find((b) => b.agentId === "weekly")
    expect(week?.periodStart).toBe(resetsAt.toISOString())
    expect(week?.spentUsd).toBeCloseTo(1, 6)
  })

  test("the Usage screen reads the plan samples only, as the enforcer does", async () => {
    const sampled = async (
      agentId: string,
      pool: "plan" | "api",
      utilization: number,
    ) => {
      const run = await seed(agentId, pool, 0, {
        createdAt: now,
        endedAt: now,
      })
      await appendEvents(own, run, [
        {
          type: "rate_limit.sample",
          seq: 1,
          window: "seven_day",
          utilization,
          resetsAt: (now.getTime() + 3 * dayMs) / 1000,
          status: "allowed",
        },
      ])
    }
    // A newer sample from an API-pool run must not move the plan window.
    await sampled("weekly", "plan", 0.4)
    await sampled("triage", "api", 0.99)
    const usage = await readUsage(own, registry, settings, now)
    expect(usage.plan.windows.map((w) => w.utilization)).toEqual([0.4])
  })
})

describe("the query of the newest samples", () => {
  test("reads the samples through the window index", async () => {
    // The plan does not depend on the rows, and the test forbids a scan, so
    // it needs no reset. A TRUNCATE takes a lock on each table and waits for
    // the disk on a loaded machine. The test cluster runs with `jit=off`, so a
    // plan with a disabled node (it costs more than 1e10) is not compiled by
    // LLVM (see platform/testing/postgres.ts).
    const client = await db.pool.connect()
    try {
      // A small table prefers a scan, so the test forbids it.
      await client.query("BEGIN")
      await client.query("SET LOCAL enable_seqscan = off")
      const { rows } = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN ${latestWindowSamplesSql}`,
        ["plan"],
      )
      const plan = rows.map((row) => row["QUERY PLAN"]).join("\n")
      expect(plan).toContain("run_events_usage_window_idx")
      // The old index of 0009 is gone.
      expect(plan).not.toContain("run_events_usage_sample_idx")
      expect(plan).not.toContain("Seq Scan on run_events")
    } finally {
      await client.query("ROLLBACK")
      client.release()
    }
  })
})

describe("GET /api/usage", () => {
  const origin = "https://tiller.example.com"
  let own: Db
  let executor: Executor
  let server: HttpServer

  beforeAll(async () => {
    own = createDb(postgres.url)
    await resetDb(own)
    api = fetchAs(await signIn(own))
    const agent = planAgent("usage-route", 5)
    const registry = registryOf([agent])
    executor = createExecutor({
      db: own,
      registry,
      liveRunLimit: 1,
      log: () => undefined,
      runner: createFakeRunner({ recordings: c2Fixture }),
    })
    const config = loadConfig({
      DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
      PUBLIC_ORIGIN: origin,
      PLAN_CEILING: "0.6",
      API_CREDIT_MONTHLY_USD: "50",
    })
    server = startServer({
      config,
      deps: {
        db: own,
        engine: engineRoutes({ config, registry, db: own, executor }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    await executor.submit({ agentId: agent.id, trigger: { kind: "manual" } })
    await executor.idle()
  })

  afterAll(async () => {
    await server.stop()
    await executor.close()
    await own.close()
  })

  test("counts both pools by plan day, including empty days and excluding the next week", async () => {
    // The sample of the fixture resets at 14:00 UTC. Midnight must not split day one.
    const end = c2ResetsAt * 1000
    const start = end - 7 * dayMs
    await own.query("UPDATE runs SET created_at = $1", [new Date(start)])
    for (const offset of [-1, dayMs - 1, dayMs, 3 * dayMs, 7 * dayMs]) {
      const { id } = await createRun(own, {
        agentId: "daily",
        trigger: { kind: "manual" },
        title: "Work",
        pool: "api",
      })
      await own.query("UPDATE runs SET created_at = $2 WHERE id = $1", [
        id,
        new Date(start + offset),
      ])
    }
    const [route] = usageRoutes({
      db: own,
      registry: registryOf([]),
      now: () => new Date(end - dayMs),
      settings: {
        planCeiling: 0.9,
        apiCreditMonthlyUsd: 50,
        agentPlanUsdPerWeek: 20,
      },
    })
    const response = await route.handler()
    expect(((await response.json()) as UsageResponse).runsPerDay).toEqual([
      2, 1, 0, 1, 0, 0, 0,
    ])
  })

  test("returns the plan window of the run, the API credits and the budget", async () => {
    const response = await api(`http://127.0.0.1:${server.port}/api/usage`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as UsageResponse
    expect(body.plan.ceiling).toBe(0.6)
    expect(body.plan.windows.map((w) => [w.name, w.utilization])).toEqual([
      ["seven_day", 0.43],
    ])
    expect(body.api.monthlyCreditUsd).toBe(50)
    expect(body.budgets).toEqual([
      expect.objectContaining({
        agentId: "usage-route",
        pool: "plan",
        limitUsd: 5,
        costIsEstimate: true,
      }),
    ])
  })
})
