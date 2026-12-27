// The plan window from a real rate_limit_event (spec 5.10, risk R5). One
// real Haiku run with no tools goes through the executor, the event log and
// GET /api/usage, as in the service. It costs a fraction of a cent of plan
// quota, so only `bun run test:live` runs it.
//
// It fails if the event holds no utilization value, in the typed field or in
// `unifiedWindows` (check C2). The SDK may move the value to another field
// in a later version, and this test is the guard for that.
//
// The credential: CLAUDE_CODE_OAUTH_TOKEN, or with none the stored login of
// the machine, as in the other live tests. An API key gives no plan window,
// so this test never uses one.

import {
  query,
  type Options,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk"
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { removeClaudeProject } from "./support"
import { loadConfig } from "@/platform/config"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { defineAgent, manual } from "@/platform/define"
import { engineRoutes } from "@/platform/http/engine-routes"
import { startServer, type HttpServer } from "@/platform/http/server"
import { createExecutor, type Executor } from "@/platform/runs/executor"
import { configDirVariable } from "@/platform/runtime/env"
import { createSdkRunner } from "@/platform/runtime/sdk-runner"
import { PostgresSessionStore } from "@/platform/runtime/session-store"
import { startPostgres, type TestPostgres } from "@/platform/testing/postgres"
import { listRunSamples } from "@/tests/support/samples"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { UsageResponse } from "@/platform/http/api-types"
import type { Registry } from "@/platform/registry"

const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
const apiVariable = "ANTHROPIC_API_KEY"
const agentId = "live-usage"

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-usage-")))
let postgres: TestPostgres | undefined
let db: Db | undefined
let executor: Executor | undefined
let server: HttpServer | undefined

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, agentId)
})

const agent = defineAgent({
  id: agentId,
  description: "The live usage test",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 1 },
  title: () => "Live usage",
  prompt: () => "Reply with the single word: ok",
})

const registry: Registry = {
  list: () => [agent],
  agents: () => [agent],
  get: (id) => (id === agent.id ? agent : undefined),
  getAgent: (id) => (id === agent.id ? agent : undefined),
  source: () => undefined,
}

function withoutCredential(options: Options | undefined): Options | undefined {
  if (options?.env === undefined) return options
  const env = { ...options.env }
  delete env[planVariable]
  delete env[apiVariable]
  delete env[configDirVariable]
  return { ...options, env }
}

// Which field of the raw event held the value, for the output line.
function valueSource(info: Record<string, unknown>): string {
  if (typeof info.utilization === "number") return "utilization"
  const windows = info.unifiedWindows
  if (typeof windows === "object" && windows !== null) {
    const named = Object.entries(windows).filter(
      ([, window]) =>
        typeof window === "object" &&
        window !== null &&
        typeof (window as { utilization?: unknown }).utilization === "number",
    )
    if (named.length > 0) {
      return `unifiedWindows.${named.map(([name]) => name).join(",")}`
    }
  }
  return "none"
}

test("a real rate_limit_event gives a plan window with a utilization value", async () => {
  const planToken = process.env[planVariable]
  const storedLogin = planToken === undefined || planToken === ""
  if (storedLogin) {
    console.log(`No ${planVariable} is set: the run used the stored login.`)
  }

  const rawEvents: Record<string, unknown>[] = []
  const tapped: typeof query = (params) => {
    const run = query({
      ...params,
      options: storedLogin ? withoutCredential(params.options) : params.options,
    })
    const iterate = run[Symbol.asyncIterator].bind(run)
    run[Symbol.asyncIterator] = async function* () {
      for await (const message of { [Symbol.asyncIterator]: iterate }) {
        record(message)
        yield message
      }
    }
    return run
  }
  const record = (message: SDKMessage) => {
    if (message.type === "rate_limit_event") {
      rawEvents.push({ ...message.rate_limit_info })
    }
  }

  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "http://127.0.0.1:3000",
  })
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 1,
    log: (line) => console.log(line),
    runner: createSdkRunner({
      sessionStore: new PostgresSessionStore(db),
      dataDir,
      credentials: {
        planToken: storedLogin ? "placeholder-for-the-stored-login" : planToken,
      },
      sourceEnv: process.env,
      query: tapped,
    }),
  })
  server = startServer({
    config,
    deps: { db },
    routes: engineRoutes({ config, registry, db, executor }),
    staticDir: "/nonexistent",
    port: 0,
  })

  const run = await executor.submit({
    agentId,
    trigger: { kind: "manual" },
  })
  await executor.idle()

  const samples = await listRunSamples(db, run.id)
  const api = fetchAs(await signIn(db))
  const response = await api(`http://127.0.0.1:${server.port}/api/usage`)
  const usage = (await response.json()) as UsageResponse
  const budget = usage.budgets.find((entry) => entry.agentId === agentId)
  console.log(
    JSON.stringify({
      events: rawEvents.length,
      valueIn: rawEvents.map(valueSource),
      samples: samples.map((s) => [s.window, s.utilization, s.status]),
      windows: usage.plan.windows.map((w) => [w.name, w.utilization, w.status]),
      spentUsd: budget?.spentUsd,
      periodFollowsPlan: budget?.periodFollowsPlan,
    }),
  )

  expect(rawEvents.length).toBeGreaterThan(0)
  expect(rawEvents.map(valueSource)).not.toContain("none")
  expect(samples.some((s) => typeof s.utilization === "number")).toBe(true)

  expect(response.status).toBe(200)
  const valued = usage.plan.windows.filter(
    (window) => typeof window.utilization === "number",
  )
  expect(valued.length).toBeGreaterThan(0)
  for (const window of valued) {
    expect(window.utilization).toBeGreaterThanOrEqual(0)
    expect(window.utilization).toBeLessThanOrEqual(1)
  }
  expect(budget?.costIsEstimate).toBe(true)
  expect(budget?.spentUsd).toBeGreaterThan(0)
}, 180_000)
