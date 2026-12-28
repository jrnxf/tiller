import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { runReset } from "./reset"
import { writeHeartbeat } from "./triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { insertRunRow } from "@/platform/testing/run-row"

let postgres: TestPostgres

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await postgres.stop()
})

/** A fresh, migrated database for one test. */
async function freshDb(): Promise<{ db: Db; databaseUrl: string }> {
  const databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  return { db: createDb(databaseUrl), databaseUrl }
}

const agentId = "daily-digest"

/** A run that ended, with the counter that gave it its number. */
async function finishedRun(db: Db): Promise<string> {
  await db.query(
    `INSERT INTO agent_run_counters (agent_id, last_number) VALUES ($1, 1)
     ON CONFLICT (agent_id) DO UPDATE SET last_number = agent_run_counters.last_number + 1`,
    [agentId],
  )
  return insertRunRow(db, { agentId, state: "succeeded" })
}

/** A value that the owner set in the store of the agent. */
async function setOwnerValue(db: Db): Promise<void> {
  await db.query(
    "INSERT INTO agent_store (agent_id, key, value) VALUES ($1, 'feeds', '[]')",
    [agentId],
  )
}

async function rowsOf(db: Db, table: string): Promise<number> {
  const [row] = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM ${table}`,
  )
  return row?.count ?? 0
}

describe("the reset command", () => {
  test("without --yes it reports the counts and deletes nothing", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await finishedRun(db)
      const result = await runReset([], { db, databaseUrl })
      expect(result.code).toBe(0)
      expect(result.output).toContain("runs: 1")
      expect(result.output).toContain("--yes")
      expect(await rowsOf(db, "runs")).toBe(1)
    } finally {
      await db.close()
    }
  })

  test("--yes deletes the run history, restarts the numbers and keeps the store", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await finishedRun(db)
      await finishedRun(db)
      await setOwnerValue(db)

      expect((await runReset(["--yes"], { db, databaseUrl })).code).toBe(0)

      expect(await rowsOf(db, "runs")).toBe(0)
      expect(await rowsOf(db, "agent_run_counters")).toBe(0)
      expect(await rowsOf(db, "agent_store")).toBe(1)
    } finally {
      await db.close()
    }
  })

  test("a slot whose run is deleted stays claimed and cannot be claimed again", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      const run = await finishedRun(db)
      await db.query(
        "INSERT INTO schedule_slots (agent_id, slot_key, run_id) VALUES ($1, '2026-11-29T07:00', $2)",
        [agentId, run],
      )

      expect((await runReset(["--yes"], { db, databaseUrl })).code).toBe(0)

      // A version that still has the schedules takes over a claim that is
      // older than 5 minutes and has no run.
      const slots = await db.query(
        "SELECT run_id, claimed_at::text FROM schedule_slots",
      )
      expect(slots).toEqual([{ run_id: null, claimed_at: "infinity" }])
    } finally {
      await db.close()
    }
  })

  // Bug: "the reset fails once a ticket ran", as a claim holds its run.
  test("--yes deletes a ticket claim with its run and leaves no approved list", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      const run = await finishedRun(db)
      await db.query(
        `WITH list AS (
           INSERT INTO ticket_lists (repository, spec_issue, state, answered_at)
           VALUES ('example/app', 1, 'approved', now()) RETURNING id
         ), item AS (
           INSERT INTO ticket_list_items
             (list_id, issue_number, position, node_id, revision, title, body, blocked_by)
           SELECT id, 2, 1, 'I_2', repeat('0', 64), 'A', '', '[]' FROM list
         )
         INSERT INTO ticket_claims (repository, issue_number, list_id, run_id)
         SELECT 'example/app', 2, id, $1 FROM list`,
        [run],
      )
      expect(await rowsOf(db, "ticket_claims")).toBe(1)

      expect((await runReset(["--yes"], { db, databaseUrl })).code).toBe(0)

      expect(await rowsOf(db, "runs")).toBe(0)
      expect(await rowsOf(db, "ticket_lists")).toBe(0)
      expect(await rowsOf(db, "ticket_claims")).toBe(0)
    } finally {
      await db.close()
    }
  })

  test("a live run stops the reset", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await insertRunRow(db, { agentId })
      const result = await runReset(["--yes"], { db, databaseUrl })
      expect(result.code).toBe(1)
      expect(result.output).toContain("queued, running or waiting")
      expect(await rowsOf(db, "runs")).toBe(1)
    } finally {
      await db.close()
    }
  })

  test("--all deletes the store too, and refuses while the service runs", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      await setOwnerValue(db)
      await writeHeartbeat(db, new Date())
      const refused = await runReset(["--all", "--yes"], { db, databaseUrl })
      expect(refused.code).toBe(1)
      expect(await rowsOf(db, "agent_store")).toBe(1)

      await db.query(
        "UPDATE service_heartbeat SET beat_at = now() - interval '1 hour'",
      )
      const result = await runReset(["--all", "--yes"], { db, databaseUrl })
      expect(result.code).toBe(0)
      expect(await rowsOf(db, "agent_store")).toBe(0)
    } finally {
      await db.close()
    }
  })

  test("an unknown flag shows the usage", async () => {
    const { db, databaseUrl } = await freshDb()
    try {
      const result = await runReset(["--force"], { db, databaseUrl })
      expect(result.code).toBe(1)
      expect(result.output).toContain("Usage")
    } finally {
      await db.close()
    }
  })
})
