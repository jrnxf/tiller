// The start and the stop of the service (spec 5.5).

import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { serviceOf, startService, stopBoundMs } from "@/platform/main"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import {
  freePort,
  spawnService,
  until,
} from "@/platform/testing/service-process"
import { signIn } from "@/platform/testing/sign-in"

import type { Subprocess } from "bun"

const root = realpathSync(mkdtempSync(join(tmpdir(), "main-test-")))
const support = join(import.meta.dir, "testing")

let postgres: TestPostgres
let db: Db
let databaseUrl: string
const children: Subprocess[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  db = createDb(databaseUrl)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await child.exited
    }
  }
  await db?.close()
  await postgres?.stop()
  rmSync(root, { recursive: true, force: true })
})

/** The env of a service of its own, on a database of its own. */
async function freshEnv(name: string) {
  const port = await freePort()
  return {
    DATABASE_URL: await postgres.createDatabase(),
    DATA_DIR: join(root, name, "data"),
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    LISTEN_HOST: "127.0.0.1",
    LISTEN_PORT: String(port),
  }
}

// Bug: the stop of a deploy hangs until systemd kills the service, or it ends
// with a code that systemd counts as a failure.
test("SIGTERM does not end the service", async () => {
  const service = await spawnService(join(support, "stop-service.ts"), {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    ...(await freshEnv("signal")),
  })
  children.push(service.process)
  expect((await fetch(`${service.url}/v1/info`)).status).toBe(200)
  const signalled = Date.now()
  service.process.kill("SIGTERM")
  expect(await service.process.exited).toBe(0)
  expect(Date.now() - signalled).toBeLessThan(stopBoundMs)
}, 30_000)

test("a stop whose queue fails still stops the server and the pool", async () => {
  // A real pool on the test database. The other parts record their stop.
  const ownDb = createDb(databaseUrl)
  await ownDb.query("SELECT 1")
  let serverStopped = false
  const service = serviceOf({
    db: ownDb,
    triggers: {
      stop: async () => {
        throw new Error("The queue did not stop.")
      },
    },
    server: {
      url: "http://127.0.0.1:1",
      stop: async () => void (serverStopped = true),
    } as unknown as Parameters<typeof serviceOf>[0]["server"],
  })

  await expect(service.stop()).rejects.toThrow("The queue did not stop.")

  expect(serverStopped).toBe(true)
  // The pool is closed: a new query is refused.
  await expect(ownDb.query("SELECT 1")).rejects.toThrow()
})

// Bug: a run of an agent in code that was live at the update starts again, or
// the service changes the rows that a rollback and the backup need.
test("a run that was live at the update starts again on a service with no agents", async () => {
  const env = await freshEnv("live-run")
  await migrate(env.DATABASE_URL)
  const ownDb = createDb(env.DATABASE_URL)
  try {
    await ownDb.query(
      `INSERT INTO runs (id, chain, agent_id, number, title, state, trigger_kind, pool)
       SELECT id, id, 'daily', 1, 'Daily', 'running', 'manual', 'plan'
       FROM (SELECT gen_random_uuid() AS id) AS run`,
    )
    const rows = () => ownDb.query("SELECT * FROM runs")
    const before = await rows()
    expect(before).toHaveLength(1)
    const service = await startService({ env, log: () => undefined })
    try {
      const { authorization } = await signIn(ownDb)
      const response = await fetch(`${service.url}/api/runs`, {
        headers: { authorization },
      })
      expect(response.status).toBe(404)
    } finally {
      await service.stop()
    }
    expect(await rows()).toEqual(before)
  } finally {
    await ownDb.close()
  }
}, 30_000)

// Bug: an update stops the service of an owner that still has an agents
// folder, or the agents stop with no word in the log.
test("tiller does not start on a host with an agents folder that it cannot load", async () => {
  const agents = join(root, "agents")
  mkdirSync(join(agents, "daily"), { recursive: true })
  writeFileSync(join(agents, "daily/agent.ts"), 'throw new Error("loaded")\n')
  const lines: string[] = []
  const service = await startService({
    env: {
      ...(await freshEnv("agents-folder")),
      TILLER_AGENTS: agents,
      CLOUDFLARE_ACCOUNT_ID: "example-account",
      CLOUDFLARE_RELAY_QUEUE_ID: "example-queue",
      CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN: "example-token",
    },
    log: (line) => lines.push(line),
  })
  await service.stop()
  expect(lines).toEqual([
    `This version runs no agents in code, so it does not read the agents folder ${agents}.`,
    "The relay settings are set, and no part reads the relay yet.",
  ])
}, 30_000)

// Bug: a stop of the service hangs, or leaves a connection to the database
// open. So does a start that fails, here a second service on one database.
test("a service stops and closes its connections", async () => {
  const env = await freshEnv("stop")
  const service = await startService({ env, log: () => undefined })
  await expect(startService({ env, log: () => undefined })).rejects.toThrow(
    "Another service instance holds the queue lock",
  )
  await service.stop()
  const name = new URL(env.DATABASE_URL).pathname.slice(1)
  // Postgres drops a closed connection from its list a moment later.
  await until("the end of the connections", async () => {
    const open = await db.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = $1",
      [name],
    )
    return open.length === 0 ? true : null
  })
}, 30_000)

// Bug: the owner lowers the limit of the runs a day, and a fire of the
// service still uses the old one.
test("a fire ignores the limit that the owner lowered", async () => {
  const env = await freshEnv("limits")
  const service = await startService({ env, log: () => undefined })
  const ownDb = createDb(env.DATABASE_URL)
  try {
    const device = await signIn(ownDb)
    const send = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${service.url}/v1/automations${path}`, {
        method,
        headers: {
          authorization: device.authorization,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      expect(response.ok).toBe(true)
      return response.json()
    }
    // A cap counts the runs of one local day, so it is midday in this zone.
    const ahead = 12 - new Date().getUTCHours()
    const timeZone = `Etc/GMT${ahead < 0 ? "+" : "-"}${Math.abs(ahead)}`
    const { id } = (await send("POST", "", {
      kind: "run",
      name: "Check the deploy",
      prompt: "Check the deploy.",
      trigger: {
        kind: "time",
        // It never comes during the test.
        rule: { type: "once", at: "2036-01-01T09:00", timeZone },
      },
      madeBy: { kind: "page" },
      runner: "mac-a",
      provider: "claude",
      model: "",
    })) as { id: string }
    await ownDb.query(
      `INSERT INTO automation_runs (automation_id, due_at, started_at, outcome, by, command)
       VALUES ($1, now(), now(), 'ran', 'owner', gen_random_uuid())`,
      [id],
    )
    await send("PATCH", "/settings", { limits: { runsPerDay: 1 } })
    await send("POST", `/${id}/run`)
    const history = async () =>
      ((await send("GET", `/${id}/runs`)) as { runs: unknown[] }).runs
    const newest = await until("fire", async () => {
      const runs = await history()
      return runs.length === 2 ? runs[0] : null
    })
    expect(newest).toMatchObject({
      outcome: "skipped",
      reason: "daily_cap",
    })
  } finally {
    await service.stop()
    await ownDb.close()
  }
}, 30_000)
