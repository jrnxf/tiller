// The model of a run from the start route to the model proxy (interactive
// session spec 5.6).

import { afterAll, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { listRuns } from "../db/runs"
import { createFakeModelProxy } from "../model-proxy/fake"
import { createExecutor, type Executor } from "../runs/executor"
import { bundledCliVersion } from "../runtime/child-detail"
import { createFakeRunner } from "../runtime/fake-runner"
import { createFakeSandbox } from "../sandbox"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { defineAgent, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fakeMirrors } from "@/tests/support/mirrors"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Registry } from "../registry"
import type { ApiError, RunResponse } from "./api-types"

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
})

const coder = defineAgent({
  id: "model-coder",
  description: "An agent with a workspace and two models.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 3, maxMinutes: 20, maxUsd: 2 },
  // The test has no egress proxy.
  workspace: {
    repository: "example/harbor",
    models: ["sonnet"],
    maxNetwork: "none",
  },
  title: () => "Code",
  prompt: () => "Work.",
})

const agents: Agent[] = [coder]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const proxy = createFakeModelProxy()
let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer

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
    sandbox: createFakeSandbox({ claudeVersion: bundledCliVersion() }),
    mirrors: fakeMirrors().mirrors,
    modelProxy: proxy,
    runner: createFakeRunner({
      recordings: () => ({ start: "text" }),
      fixtureDir: join(import.meta.dir, "../../tests/fixtures/sdk"),
      delayMs: 0,
    }),
  })
  server = startServer({
    config,
    deps: { db },
    routes: engineRoutes({ config, registry, db, executor }),
    staticDir: "/nonexistent",
    port: 0,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function start(body: unknown) {
  return api(`http://127.0.0.1:${server.port}/api/runs`, {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${server.port}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  })
}

// The bug: "a run spends on a model that the owner did not allow".
test("the start route refuses a model that the agent does not allow, and the proxy of an allowed one lists it first", async () => {
  const refused = await start({
    agentId: coder.id,
    model: "claude-opus-5-5",
  })
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as ApiError).error.code).toBe("bad_request")
  expect((await listRuns(db, coder.id)).runs).toEqual([])

  const response = await start({
    agentId: coder.id,
    model: "claude-sonnet-5-5",
    effort: "high",
  })
  expect(response.status).toBe(201)
  const { run } = (await response.json()) as RunResponse
  expect(run).toMatchObject({ model: "claude-sonnet-5-5", effort: "high" })
  await executor.idle()
  expect(proxy.runs.get(run.id)?.models[0]).toBe("claude-sonnet-5-5")
})

// The bug: "an edit of the model of an agent fails its queued and waiting
// runs". A run that picked no model must store none, so each stream takes
// the model that its agent has then.
test("a run that names no model stores none and runs on the model of its agent", async () => {
  const response = await start({ agentId: coder.id })
  expect(response.status).toBe(201)
  const { run } = (await response.json()) as RunResponse
  expect(run.model).toBeNull()
  await executor.idle()
  expect(proxy.runs.get(run.id)?.models[0]).toBe("claude-haiku-5-5")
})
