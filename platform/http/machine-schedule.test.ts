import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { takeSample } from "../machine/health"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { defineAgent, manual, schedule, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Registry } from "../registry"
import type {
  ApiError,
  MachineResponse,
  ScheduleControlResponse,
  ScheduleResponse,
  ScheduleRunResponse,
} from "./api-types"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
  LIVE_RUN_LIMIT: "3",
})

const digest: Agent = defineAgent({
  id: "digest",
  description: "A scheduled agent.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [
    manual(),
    schedule({ cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "1h" }),
  ],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Digest",
  prompt: () => "Say hello.",
})
const byHand: Agent = defineAgent({
  id: "by-hand",
  description: "A manual agent.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "By hand",
  prompt: () => "Say hello.",
})
const agents = [digest, byHand]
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
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 3,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: {
      db,
      version: "9.9.9",
      engine: engineRoutes({ config, registry, db, executor }),
    },
    staticDir: "/nonexistent",
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function post(path: string, headers: Record<string, string> = {}) {
  return api(`${base}${path}`, {
    method: "POST",
    headers: { origin: `http://127.0.0.1:${server.port}`, ...headers },
  })
}

describe("GET /api/machine", () => {
  test("gives the readings, the limit, the version and the samples", async () => {
    await takeSample({
      db,
      dataDir: config.dataDir,
      liveRunLimit: 3,
      version: null,
    })
    const response = await api(`${base}/api/machine`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as MachineResponse
    expect(body.cpu.cpus).toBeGreaterThan(0)
    expect(body.memory.totalBytes).toBeGreaterThan(0)
    expect(body.disk?.totalBytes).toBeGreaterThan(0)
    expect(body.postgres.up).toBe(true)
    expect(body.runs).toEqual({ live: 0, limit: 3 })
    expect(body.queue.queued).toBe(0)
    expect(body.version).toBe("9.9.9")
    expect(body.uptime.seconds).toBeGreaterThanOrEqual(0)
    expect(body.samples).toHaveLength(1)
  })
})

describe("the schedule routes", () => {
  test("GET /api/schedule lists the schedule and the agents with none", async () => {
    const response = await api(`${base}/api/schedule`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as ScheduleResponse
    expect(body.unscheduled).toEqual([
      { agentId: "by-hand", triggers: ["manual"] },
    ])
    expect(body.schedules).toHaveLength(1)
    expect(body.schedules[0]).toMatchObject({
      id: "digest-s1",
      agentId: "digest",
      cron: "0 7 * * *",
      catchUp: "1h",
      paused: false,
    })
    expect(body.schedules[0]?.next?.skipped).toBe(false)
    expect(body.missed).toEqual([])
  })

  test("pause, skip and resume change the schedule", async () => {
    const paused = (await (
      await post("/api/schedule/digest-s1/pause")
    ).json()) as ScheduleControlResponse
    expect(paused.schedule.paused).toBe(true)
    expect(paused.schedule.nextRun).toBeNull()

    const skipped = (await (
      await post("/api/schedule/digest-s1/skip")
    ).json()) as ScheduleControlResponse
    expect(skipped.schedule.next?.skipped).toBe(true)

    const resumed = (await (
      await post("/api/schedule/digest-s1/resume")
    ).json()) as ScheduleControlResponse
    expect(resumed.schedule.paused).toBe(false)
    expect(resumed.schedule.nextRun).not.toBeNull()
    expect(resumed.schedule.nextRun?.key).not.toBe(resumed.schedule.next?.key)

    const listed = (await (
      await api(`${base}/api/schedule`)
    ).json()) as ScheduleResponse
    expect(listed.schedules[0]?.next?.skipped).toBe(true)
  })

  test("run now starts a run with the schedule as the trigger", async () => {
    const response = await post("/api/schedule/digest-s1/run")
    expect(response.status).toBe(201)
    const body = (await response.json()) as ScheduleRunResponse
    expect(body.run.agentId).toBe("digest")
    expect(body.run.trigger).toEqual({
      kind: "schedule",
      detail: { runNow: true, schedule: "digest-s1" },
    })
  })

  test("an unknown schedule is 404", async () => {
    for (const action of ["pause", "resume", "skip", "run"]) {
      const response = await post(`/api/schedule/nope-s1/${action}`)
      expect(response.status).toBe(404)
      expect(((await response.json()) as ApiError).error.code).toBe("not_found")
    }
  })

  test("a POST with no Origin or another Origin gets 403", async () => {
    const wrong: Record<string, string>[] = [
      { origin: "https://evil.example.net" },
      {},
    ]
    for (const headers of wrong) {
      // The two that matter most: the one that stops and the one that costs.
      for (const action of ["pause", "run"]) {
        const response = await api(`${base}/api/schedule/digest-s1/${action}`, {
          method: "POST",
          headers,
        })
        expect(response.status).toBe(403)
      }
    }
  })
})
