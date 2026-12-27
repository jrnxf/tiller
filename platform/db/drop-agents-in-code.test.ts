// Migration 0100 deletes data on the host, and nothing brings it back
// (docs/specs/remove-agents-in-code/issues/17-drop-the-tables.md).

import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"
import { runner } from "node-pg-migrate"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createDb, type Db } from "./pool"
import { claimDelivery } from "./triggers"
import { startService } from "@/platform/main"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { freePort, until } from "@/tests/support/service-process"
import { signIn } from "@/tests/support/sign-in"

const DROP = "0100_drop_agents_in_code"
const THREAD = "00000000-0000-4000-8000-0000000000c1"

// The tables that stay (spec section 2.2).
const STAY = [
  "access_credentials",
  "access_pairings",
  "automation_events",
  "automation_runs",
  "automation_settings",
  "automations",
  "hub_files",
  "hub_identity",
  "hub_runners",
  "machine_samples",
  "mailbox_commands",
  "push_settings",
  "push_subscriptions",
  "repository_marks",
  "runner_github",
  "runner_github_repositories",
  "service_heartbeat",
  "thread_copies",
  "thread_copy_purged",
  "thread_entries",
  "thread_files",
  "thread_push_claims",
  "thread_seen",
  "webhook_deliveries",
]

const folder = mkdtempSync(join(tmpdir(), "tiller-drop-"))
const open: Db[] = []
let postgres: TestPostgres

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await Promise.all(open.map((db) => db.close().catch(() => undefined)))
  await postgres?.stop()
  rmSync(folder, { recursive: true, force: true })
})

function connect(url: string): Db {
  const db = createDb(url)
  open.push(db)
  return db
}

/** Applies the migrations up to `last`. */
async function migrateTo(url: string, last: string): Promise<void> {
  const dir = join(import.meta.dir, "migrations")
  const names = [...new Bun.Glob("*.sql").scanSync(dir)].toSorted()
  await runner({
    databaseUrl: url,
    dir,
    migrationsTable: "pgmigrations",
    direction: "up",
    count: names.indexOf(`${last}.sql`) + 1,
    singleTransaction: true,
    log: () => undefined,
  })
}

/** The database of a host just before the drop, with rows of both products. */
async function oldDatabase(): Promise<{ url: string; db: Db }> {
  const url = await postgres.createDatabase()
  await migrateTo(url, "0099_push_settings")
  await runMigrations({ connectionString: url })
  const db = connect(url)
  await db.query(
    await Bun.file(
      join(import.meta.dir, "../../tests/fixtures/before-the-drop.sql"),
    ).text(),
  )
  return { url, db }
}

async function countRows(db: Db): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const table of STAY) {
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table}`,
    )
    counts[table] = row?.n ?? 0
  }
  return counts
}

const jobs = (db: Db) =>
  db.query<{ task_identifier: string }>(
    "SELECT * FROM graphile_worker.jobs ORDER BY id",
  )

test("the drop takes a table of the hub or a job of an automation with it, or leaves a job of an agent in code", async () => {
  const { url, db } = await oldDatabase()
  const rows = await countRows(db)
  // A table with no row would prove nothing.
  expect(Object.values(rows)).not.toContain(0)
  const kept = (await jobs(db)).filter((job) =>
    job.task_identifier.startsWith("automation"),
  )
  expect(kept).toHaveLength(4)

  await migrateTo(url, DROP)

  const tables = await db.query<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> 'pgmigrations'
     ORDER BY tablename`,
  )
  expect(tables.map((table) => table.name)).toEqual(STAY)
  expect(await countRows(db)).toEqual(rows)
  expect(await jobs(db)).toEqual(kept)
  expect(
    await db.query("SELECT 1 FROM graphile_worker._private_known_crontabs"),
  ).toEqual([])
})

test("an old webhook delivery that comes again counts as new after the drop", async () => {
  const { url, db } = await oldDatabase()
  await migrateTo(url, DROP)
  expect((await claimDelivery(db, "shop", "linked")).claimed).toBe(false)
  expect((await claimDelivery(db, "shop", "unlinked")).claimed).toBe(false)
  // This one started nothing, so it may start now.
  expect((await claimDelivery(db, "shop", "crashed")).claimed).toBe(true)
})

const pgTool = (name: string) =>
  process.env.PG_BIN ? join(process.env.PG_BIN, name) : name
const hasDump = spawnSync(pgTool("pg_dump"), ["--version"]).status === 0
if (!hasDump) console.warn("No pg_dump here, so the restore test is skipped.")

function pg(name: string, args: string[]): void {
  const result = spawnSync(pgTool(name), args, { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`${name}: ${result.stderr}`)
}

test.skipIf(!hasDump)(
  "a backup from before the drop cannot come back",
  async () => {
    const old = await oldDatabase()
    const file = join(folder, "tiller.dump")
    pg("pg_dump", ["--format=custom", `--dbname=${old.url}`, `--file=${file}`])
    const url = await postgres.createDatabase()
    pg("pg_restore", ["--no-owner", "--exit-on-error", `--dbname=${url}`, file])

    const port = await freePort()
    const service = await startService({
      env: {
        DATABASE_URL: url,
        DATA_DIR: join(folder, "data"),
        PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
        LISTEN_HOST: "127.0.0.1",
        LISTEN_PORT: String(port),
      },
      log: () => undefined,
    })
    try {
      const db = connect(url)
      const { authorization } = await signIn(db)
      const response = await fetch(`${service.url}/v1/threads`, {
        headers: {
          authorization,
          [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
        },
      })
      const body = (await response.json()) as { threads: { id: string }[] }
      expect(body.threads.map((thread) => thread.id)).toContain(THREAD)
      // The automation of the dump fires: its command waits for the runner.
      await until("command of the automation", async () => {
        const rows = await db.query(
          "SELECT 1 FROM mailbox_commands WHERE command->>'type' = 'thread.create'",
        )
        return rows.length > 0 ? true : null
      })
    } finally {
      await service.stop()
    }
  },
  60_000,
)
