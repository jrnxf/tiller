import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { makeAutomation } from "../db/automations"
import { readMailbox } from "../db/mailbox"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { readHeartbeat, writeHeartbeat } from "../db/triggers"
import { startTriggers } from "./queue"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

// Each test starts one or two real queues. That takes about a second on an
// idle machine and more than 5 s, the default, under a heavy load.
const QUEUE_TEST_TIMEOUT_MS = 30_000

let postgres: TestPostgres
const open: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await Promise.all(open.map((db) => db.close().catch(() => undefined)))
  await postgres?.stop()
})

/** A database of its own: the queue runs each job that is due. */
async function freshDatabase(): Promise<{ url: string; db: Db }> {
  const url = await postgres.createDatabase()
  await migrate(url)
  await runMigrations({ connectionString: url })
  const db = createDb(url)
  open.push(db)
  return { url, db }
}

async function waitFor(
  what: string,
  read: () => Promise<boolean>,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await read())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await Bun.sleep(50)
  }
}

const RUNNER = "runner-1"

/** An hourly automation from 90m ago: it has a due time in the past. */
async function addDueAutomation(db: Db): Promise<void> {
  const made = new Date(Date.now() - 90 * 60_000)
  await db.query(
    `INSERT INTO hub_runners (id, name, version, heard_at)
     VALUES ($1, 'Work Mac', 1, $2)`,
    [RUNNER, made],
  )
  await makeAutomation(
    db,
    {
      kind: "run",
      name: "Check the deploy",
      prompt: "Check that the last deploy is healthy.",
      trigger: {
        kind: "time",
        rule: { type: "cron", cron: "0 * * * *", timeZone: "UTC" },
      },
      madeBy: { kind: "page" },
      runner: RUNNER,
      place: { folder: "/home/user/shop" },
      provider: "claude",
      model: "sonnet",
      permissionMode: "default",
    },
    { now: made },
  )
}

const fired = (db: Db) => async () => (await readMailbox(db, RUNNER)).length > 0

// The tasks and a cron line that an older version, with the agents in code and
// the old reminders, left in the database.
const REMOVED_TASKS = [
  "schedule",
  "finding",
  "tickets:propose",
  "tickets:dispatch",
  "outcomes:pull-states",
  "reminder",
]

test(
  "a job of a removed task that still waits in the queue stops every automation",
  async () => {
    const { url, db } = await freshDatabase()
    await db.query(
      `SELECT graphile_worker.add_job(task, '{"agentId":"daily","index":0}'::json)
       FROM unnest($1::text[]) AS task`,
      [REMOVED_TASKS],
    )
    await db.query(
      `INSERT INTO graphile_worker._private_known_crontabs
         (identifier, known_since, last_execution)
       VALUES ('daily-s0', now() - interval '1 day', now() - interval '1 hour')`,
    )
    await addDueAutomation(db)
    const lines: string[] = []
    const triggers = await startTriggers({
      databaseUrl: url,
      db,
      pollIntervalMs: 100,
      log: (line) => lines.push(line),
    })
    try {
      await waitFor("the fire of the automation", fired(db))
    } finally {
      await triggers.stop()
    }
    expect(lines).toEqual([])
    // Each job is as the older version left it, for a rollback.
    const jobs = await db.query(
      `SELECT task_identifier AS task, attempts, last_error, locked_at
       FROM graphile_worker.jobs WHERE task_identifier = ANY($1) ORDER BY id`,
      [REMOVED_TASKS],
    )
    expect(jobs).toEqual(
      REMOVED_TASKS.map((task) => ({
        task,
        attempts: 0,
        last_error: null,
        locked_at: null,
      })),
    )
  },
  QUEUE_TEST_TIMEOUT_MS,
)

test(
  "an automation whose job a killed service held fires 4 hours late",
  async () => {
    const { url, db } = await freshDatabase()
    await addDueAutomation(db)
    // The queue locks a job with the random id of its worker pool, and the
    // lock lasts 4 hours.
    await db.query(
      `UPDATE graphile_worker._private_jobs
       SET locked_by = 'pool-0123456789abcdef01', locked_at = now()`,
    )
    const triggers = await startTriggers({
      databaseUrl: url,
      db,
      pollIntervalMs: 100,
      log: () => undefined,
    })
    try {
      await waitFor("the fire of the unlocked job", fired(db))
    } finally {
      await triggers.stop()
    }
  },
  QUEUE_TEST_TIMEOUT_MS,
)

test(
  "a service that lost its queue lock runs the jobs a second time beside a new one",
  async () => {
    const { url, db } = await freshDatabase()
    const lines: string[] = []
    const triggers = await startTriggers({
      databaseUrl: url,
      db,
      log: (line) => lines.push(line),
    })
    try {
      await db.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = current_database()
           AND application_name = 'tiller-queue-lock'`,
      )
      await waitFor("the stop of the queue", async () => {
        const rows = await db.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database()
             AND application_name = 'tiller-queue'`,
        )
        return rows.length === 0
      })
      expect(lines).toContain(
        "The queue lock connection ended, so the queue stops.",
      )
    } finally {
      await triggers.stop()
    }
  },
  QUEUE_TEST_TIMEOUT_MS,
)

test(
  "two services run on one database",
  async () => {
    const { url, db } = await freshDatabase()
    const options = { databaseUrl: url, db, log: () => undefined }
    const first = await startTriggers(options)
    try {
      await expect(startTriggers(options)).rejects.toThrow(/another service/i)
    } finally {
      await first.stop()
    }
    // The lock is free again after the stop.
    const again = await startTriggers(options)
    await again.stop()
  },
  QUEUE_TEST_TIMEOUT_MS,
)

test(
  "a reset deletes the tables of a service that runs, because its heartbeat is old",
  async () => {
    const { url, db } = await freshDatabase()
    const old = new Date("2026-01-01T00:00:00Z")
    const beat = async () => (await readHeartbeat(db))?.getTime() ?? 0
    const triggers = await startTriggers({
      databaseUrl: url,
      db,
      heartbeatMs: 50,
      log: () => undefined,
    })
    expect(await beat()).toBeGreaterThan(old.getTime())
    await writeHeartbeat(db, old)
    await waitFor(
      "a later heartbeat",
      async () => (await beat()) > old.getTime(),
    )
    await triggers.stop()
    // The stop ends the timer, so no later beat comes.
    const stopped = await beat()
    await Bun.sleep(200)
    expect(await beat()).toBe(stopped)
  },
  QUEUE_TEST_TIMEOUT_MS,
)
