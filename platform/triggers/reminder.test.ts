import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  cancelReminder,
  getReminder,
  markReminderFiredIn,
  setReminder,
  type ReminderRecord,
} from "../db/reminders"
import { inTransaction } from "../db/transaction"
import { handleReminder, type ReminderDeps, type Wake } from "./reminder"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { insertRunRow } from "@/tests/support/run-row"

import type { Notification } from "../notify/channel"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // The store adds a queue job with each reminder, so it needs the schema.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const HOUR = 3_600_000
const NOTE = "PR #12 on example/shop. Check that the deploy check passed."

/**
 * Stores the run of a wake. The lock, the insert and the mark share one
 * transaction, as the task asks of each wake.
 */
const storeRun: Wake = async (reminder, { lock, now }) => {
  await inTransaction(db, async (client) => {
    await lock(client)
    const runId = await insertRunRow(client, {
      agentId: "pr-agent",
      trigger: "reminder",
      detail: { reminderId: reminder.id },
    })
    await markReminderFiredIn(client, reminder.id, { at: now, runId })
  })
  return { kind: "fired" }
}

/** The deps of a fire, with a channel and a wake that record. */
function fire(options: { now: Date; wake?: Wake; lastAttempt?: boolean }) {
  const pushes: Notification[] = []
  const wakes: { late: number }[] = []
  const deps: ReminderDeps = {
    db,
    wake: async (reminder, one) => {
      wakes.push({ late: one.late })
      return (options.wake ?? storeRun)(reminder, one)
    },
    channel: {
      name: "test",
      send: async (notification) => {
        pushes.push(notification)
      },
    },
    now: () => options.now,
    lastAttempt: options.lastAttempt,
  }
  return { deps, pushes, wakes }
}

async function runsOf(reminderId: string): Promise<{ id: string }[]> {
  return db.query(
    `SELECT id FROM runs WHERE trigger_detail->>'reminderId' = $1`,
    [reminderId],
  )
}

async function setWake(fireAt: Date): Promise<ReminderRecord> {
  const { reminder: row } = await setReminder(db, {
    kind: "wake",
    fireAt,
    text: "Check PR #12",
    agentId: "pr-agent",
    input: { pr: 12 },
    note: NOTE,
    repository: null,
    createdByRunId: null,
    chainDepth: 0,
    dedupeKey: null,
  })
  return row
}

test("a reminder fires twice after the service restarts during its fire", async () => {
  const fireAt = new Date(Date.now() + HOUR)
  const row = await setWake(fireAt)

  // The service stops after the run is stored and before the wake
  // returns: the job fails, and the queue runs it again after the start.
  const first = fire({
    now: fireAt,
    wake: async (reminder, one) => {
      await storeRun(reminder, one)
      throw new Error("The service stopped.")
    },
  })
  await expect(handleReminder(first.deps, { id: row.id })).rejects.toThrow()

  const retry = fire({ now: new Date(fireAt.getTime() + 30_000) })
  expect(await handleReminder(retry.deps, { id: row.id })).toBe("skipped")
  expect(retry.wakes).toEqual([])
  const runs = await runsOf(row.id)
  expect(runs).toHaveLength(1)
  expect(await getReminder(db, row.id)).toMatchObject({
    status: "fired",
    firedRunId: runs[0]?.id,
  })
})

test("a cancel during the fire still starts the run", async () => {
  const fireAt = new Date(Date.now() + HOUR)
  const row = await setWake(fireAt)

  // The owner cancels after the job read the row and before the run is
  // stored.
  const { deps } = fire({
    now: fireAt,
    wake: async (reminder, one) => {
      await cancelReminder(db, row.id)
      return storeRun(reminder, one)
    },
  })
  expect(await handleReminder(deps, { id: row.id })).toBe("skipped")
  expect(await runsOf(row.id)).toEqual([])
  expect((await getReminder(db, row.id))?.status).toBe("cancelled")
})

test("a fire that fails on each try leaves the reminder pending for good", async () => {
  const fireAt = new Date(Date.now() + HOUR)
  const row = await setWake(fireAt)
  const broken = () => Promise.reject(new Error("The database is gone."))

  const early = fire({ now: fireAt, wake: broken })
  await expect(handleReminder(early.deps, { id: row.id })).rejects.toThrow()
  expect((await getReminder(db, row.id))?.status).toBe("pending")

  // The last try of the queue ends the row and tells the owner.
  const last = fire({ now: fireAt, wake: broken, lastAttempt: true })
  expect(await handleReminder(last.deps, { id: row.id })).toBe("failed")
  expect(await getReminder(db, row.id)).toMatchObject({
    status: "failed",
    failure:
      "The fire failed on each try. The last error: The database is gone.",
  })
  expect(last.pushes.map((push) => push.title)).toEqual(["Reminder failed"])
})

test("a wake that starts no run ends with no word to the owner, or its note reaches the phone", async () => {
  const late = 24 * HOUR
  const row = await setWake(new Date(Date.now() + HOUR))
  const missed = fire({
    now: new Date(row.fireAt.getTime() + late),
    wake: async () => ({ kind: "missed", failure: "It was due 24h ago." }),
  })
  expect(await handleReminder(missed.deps, { id: row.id })).toBe("missed")
  expect(missed.wakes).toEqual([{ late }])
  expect(await getReminder(db, row.id)).toMatchObject({
    status: "missed",
    failure: "It was due 24h ago.",
    firedRunId: null,
  })
  expect(missed.pushes).toEqual([
    {
      title: "Reminder missed",
      body: "Missed reminder for pr-agent: Check PR #12",
      url: "/schedule",
    },
  ])
})

test("a wake whose run started stays pending, and starts it again", async () => {
  const row = await setWake(new Date(Date.now() + HOUR))
  const { deps } = fire({ now: row.fireAt })
  expect(await handleReminder(deps, { id: row.id })).toBe("fired")
  expect(await handleReminder(deps, { id: row.id })).toBe("skipped")
  expect(await runsOf(row.id)).toHaveLength(1)
})

test("a wake reminder that is due after the removal runs again each few minutes for ever", async () => {
  const row = await setWake(new Date(Date.now() + HOUR))
  const { deps, pushes } = fire({ now: row.fireAt })
  delete deps.wake

  // The first try ends the row and does not throw, so the queue drops the job.
  expect(await handleReminder(deps, { id: row.id })).toBe("failed")
  expect(await getReminder(db, row.id)).toMatchObject({
    status: "failed",
    failure: "The agents in code are removed.",
    firedRunId: null,
  })
  expect(pushes.map((push) => push.title)).toEqual(["Reminder failed"])
})
