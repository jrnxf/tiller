import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { getReminder, reminderJobKey } from "../db/reminders"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { runRemindersCommand } from "./cli"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import echo from "@/tests/fixtures/agents/echo/agent"

import type { ReminderResponse } from "../http/api-types"
import type { Registry } from "../registry"

const registry: Registry = {
  list: () => [echo],
  agents: () => [echo],
  get: (id) => (id === echo.id ? echo : undefined),
  getAgent: (id) => (id === echo.id ? echo : undefined),
  source: () => undefined,
}

// A made-up token, in the shape that the config takes.
const runsToken = "0123456789abcdef".repeat(4)
let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
const zone = process.env.TZ

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // The store adds a queue job with each reminder, so it needs the schema.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "echo-read" }) }),
  })
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
    RUNS_API_TOKEN: runsToken,
  })
  server = startServer({
    config,
    deps: {
      db,
      channel: { name: "test", send: async () => undefined },
      engine: engineRoutes({ config, registry, db, executor }),
    },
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

async function run(...args: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = await runRemindersCommand(args, {
    url: `http://127.0.0.1:${server.port}`,
    // Each call carries the token, so a call to a route that does not take
    // it fails here (sign-in spec 5.13).
    token: runsToken,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  })
  return { code, out: out.join("\n"), err: err.join("\n") }
}

/**
 * The year of the next 15 January at least a day away: winter, so New York
 * is UTC-5 then, and less than 366 days from now.
 */
function nextJanuary15(): number {
  const year = new Date().getUTCFullYear()
  const soon = Date.now() + 24 * 60 * 60_000
  return Date.UTC(year, 0, 15, 15) > soon ? year : year + 1
}

function restoreZone() {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
}

test("the CLI sets a reminder at the wrong hour", async () => {
  // The owner is in New York and types the time on their own clock.
  process.env.TZ = "America/New_York"
  try {
    await setInNewYork()
  } finally {
    restoreZone()
  }
})

async function setInNewYork() {
  const year = nextJanuary15()
  const added = await run(
    "add",
    "--at",
    `${year}-01-15T09:00`,
    "--text",
    "Check the deploy",
    "--json",
  )
  expect(added.err).toBe("")
  expect(added.code).toBe(0)
  const { reminder } = JSON.parse(added.out) as ReminderResponse
  const row = await getReminder(db, reminder.id)
  expect(row?.status).toBe("pending")
  expect(row?.fireAt.toISOString()).toBe(`${year}-01-15T14:00:00.000Z`)
  // The queue fires it at the same moment.
  const [job] = await db.query<{ run_at: Date }>(
    "SELECT run_at FROM graphile_worker.jobs WHERE key = $1",
    [reminderJobKey(reminder.id)],
  )
  expect(job?.run_at.toISOString()).toBe(`${year}-01-15T14:00:00.000Z`)

  // A move takes the local clock too, and a time with an offset keeps it.
  const moved = await run("move", reminder.id, "--at", `${year}-01-15T10:30`)
  expect(moved.code).toBe(0)
  expect((await getReminder(db, reminder.id))?.fireAt.toISOString()).toBe(
    `${year}-01-15T15:30:00.000Z`,
  )
  const offset = await run(
    "move",
    reminder.id,
    "--at",
    `${year}-01-15T10:30:00+01:00`,
  )
  expect(offset.code).toBe(0)
  expect((await getReminder(db, reminder.id))?.fireAt.toISOString()).toBe(
    `${year}-01-15T09:30:00.000Z`,
  )

  // A duration counts from the clock of the service, so the nearest time
  // that the service takes passes.
  expect(await run("add", "--at", "1m", "--text", "Soon")).toMatchObject({
    code: 0,
    err: "",
  })

  // A reminder that ended cannot move.
  expect((await run("cancel", reminder.id)).code).toBe(0)
  const late = await run("move", reminder.id, "--at", "2d")
  expect(late).toMatchObject({
    code: 1,
    err: expect.stringContaining("is not pending"),
  })
}
