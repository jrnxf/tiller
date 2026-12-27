import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { setReminder } from "../db/reminders"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { engineRoutes } from "./engine-routes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { RemindersResponse } from "./api-types"
import type { Registry } from "@/platform/registry"

const runsToken = "fedcba9876543210".repeat(4)
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
  RUNS_API_TOKEN: runsToken,
})

const registry: Registry = {
  list: () => [],
  agents: () => [],
  get: () => undefined,
  getAgent: () => undefined,
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // The store adds a queue job with each reminder, so it needs the schema.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
  api = fetchAs(await signIn(db))
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: { db, engine: engineRoutes({ config, registry, db, executor }) },
    staticDir: "/nonexistent",
    port: 0,
    hostname: "127.0.0.1",
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

async function list(headers: Record<string, string>) {
  const response = await api(`http://127.0.0.1:${server.port}/api/reminders`, {
    headers,
  })
  expect(response.status).toBe(200)
  return (await response.json()) as RemindersResponse
}

// The bug: a runs-token peer reads the note of a reminder. The spec gives
// the note to run B's first message and to the owner's screen alone.
test("a runs-token peer reads the note of a reminder", async () => {
  await setReminder(db, {
    kind: "wake",
    fireAt: new Date(Date.now() + 60 * 60_000),
    text: "Check PR #12",
    agentId: "pr-agent",
    input: { pr: 12 },
    note: "The deploy check failed at step 3.",
    repository: null,
    createdByRunId: null,
    chainDepth: 0,
    dedupeKey: null,
  })

  const peer = await list({ authorization: `Bearer ${runsToken}` })
  expect(peer.reminders).toHaveLength(1)
  expect(peer.reminders[0]?.text).toBe("Check PR #12")
  expect(peer.reminders[0]).not.toHaveProperty("note")
  expect(peer.reminders[0]).not.toHaveProperty("input")

  const owner = await list({})
  expect(owner.reminders[0]?.note).toBe("The deploy check failed at step 3.")
  expect(owner.reminders[0]?.input).toEqual({ pr: 12 })
})
