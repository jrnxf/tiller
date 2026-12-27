import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import {
  automationJobKey,
  changeAutomation,
  deleteAutomation,
  listAutomations,
  makeAutomation,
  pauseAutomation,
  restoreAutomation,
  resumeAutomation,
  type NewAutomation,
} from "./automations"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { AutomationTrigger } from "@jrnxf/tiller/chat/protocol"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // The queue makes its schema at its first start. The store needs it.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const NEW_YORK = "America/New_York"

function cron(rule: string): AutomationTrigger {
  return {
    kind: "time",
    rule: { type: "cron", cron: rule, timeZone: NEW_YORK },
  }
}

function runOf(trigger: AutomationTrigger): NewAutomation {
  return {
    kind: "run",
    name: "Check the deploy",
    prompt: "Check that the last deploy is healthy.",
    trigger,
    madeBy: { kind: "page" },
    runner: "runner-1",
    place: { folder: "/home/user/shop" },
    provider: "claude",
    model: "sonnet",
    permissionMode: "default",
  }
}

/** The due times of an automation in the queue, as UTC. */
async function jobsOf(id: string): Promise<string[]> {
  const rows = await db.query<{ run_at: Date }>(
    `SELECT run_at FROM graphile_worker.jobs
     WHERE key = $1 AND task_identifier = 'automation'`,
    [automationJobKey(id)],
  )
  return rows.map((row) => row.run_at.toISOString())
}

/** The time in the queue of a rule that is saved at `now`. */
async function firesAt(trigger: AutomationTrigger, now: string) {
  const made = await makeAutomation(db, runOf(trigger), { now: new Date(now) })
  return jobsOf(made.id)
}

test("an automation made at 9 in New York fires at 9 UTC", async () => {
  expect(await firesAt(cron("0 9 * * *"), "2027-01-11T08:00:00Z")).toEqual([
    "2027-01-11T14:00:00.000Z",
  ])
  const once: AutomationTrigger = {
    kind: "time",
    rule: { type: "once", at: "2027-01-12T09:00", timeZone: NEW_YORK },
  }
  expect(await firesAt(once, "2027-01-11T08:00:00Z")).toEqual([
    "2027-01-12T14:00:00.000Z",
  ])
})

test("an automation fires one hour off after a daylight saving change", async () => {
  // The clocks go forward on 14 March 2027, and back on 7 November 2027.
  const nine = cron("0 9 * * *")
  expect(await firesAt(nine, "2027-03-13T15:00:00Z")).toEqual([
    "2027-03-14T13:00:00.000Z",
  ])
  expect(await firesAt(nine, "2027-11-06T15:00:00Z")).toEqual([
    "2027-11-07T14:00:00.000Z",
  ])
  // 1:30 comes two times on 7 November. After the first, the next is a day on.
  expect(await firesAt(cron("30 1 * * *"), "2027-11-07T05:30:00Z")).toEqual([
    "2027-11-08T06:30:00.000Z",
  ])
})

test("an automation is lost when the service stops between the row and its job", async () => {
  // The job write fails after the row is in: the row must not stay alone.
  const before = await listAutomations(db)
  await db.query("ALTER FUNCTION graphile_worker.add_job RENAME TO add_job_off")
  try {
    await expect(makeAutomation(db, runOf(cron("0 9 * * *")))).rejects.toThrow()
    expect(await listAutomations(db)).toEqual(before)
  } finally {
    await db.query(
      "ALTER FUNCTION graphile_worker.add_job_off RENAME TO add_job",
    )
  }
})

test("a paused automation still fires", async () => {
  const { id } = await makeAutomation(db, runOf(cron("0 9 * * *")))
  expect(await pauseAutomation(db, id)).toMatchObject({
    state: "paused",
    nextAt: null,
  })
  expect(await jobsOf(id)).toEqual([])
  // A resume starts at the next due time, not at one of the pause.
  await resumeAutomation(db, id, { now: new Date("2027-01-20T15:00:00Z") })
  expect(await jobsOf(id)).toEqual(["2027-01-21T14:00:00.000Z"])
})

test("a changed schedule fires at its old time", async () => {
  const now = new Date("2027-01-11T08:00:00Z")
  const { id } = await makeAutomation(db, runOf(cron("0 9 * * *")), { now })
  await changeAutomation(db, id, { trigger: cron("0 18 * * *") }, { now })
  expect(await jobsOf(id)).toEqual(["2027-01-11T23:00:00.000Z"])
})

test("a change from a time to an event leaves a job that fires at the old time", async () => {
  const event: AutomationTrigger = {
    kind: "event",
    source: "github",
    event: "check.failed",
    filter: { repository: "octo/shop" },
  }
  const active = { state: "active", nextAt: null }
  const { id } = await makeAutomation(db, runOf(cron("0 9 * * *")))
  expect(await changeAutomation(db, id, { trigger: event })).toMatchObject(
    active,
  )
  expect(await jobsOf(id)).toEqual([])

  // An event has no next time, and that must not pause or end it.
  await pauseAutomation(db, id)
  expect(await resumeAutomation(db, id)).toMatchObject(active)
  await deleteAutomation(db, id)
  expect(await restoreAutomation(db, id)).toMatchObject(active)
  expect(await jobsOf(id)).toEqual([])
  await changeAutomation(db, id, { trigger: cron("0 9 * * *") })
  expect(await jobsOf(id)).toHaveLength(1)
})

test("a rule of every 15 minutes passes the limit of one run an hour", async () => {
  const now = new Date("2027-03-10T15:00:00Z")
  await expect(
    makeAutomation(db, runOf(cron("*/15 * * * *")), { now }),
  ).rejects.toThrow(
    "Every 15 minutes is 96 runs a day. Your limit is one run an hour",
  )
  // Only on the first of the month: once more than 7 days before it, and once
  // on it, before the last due time of the day.
  for (const at of ["2027-03-10T15:00:00Z", "2027-03-01T14:40:00Z"]) {
    await expect(
      makeAutomation(db, runOf(cron("*/15 9 1 * *")), { now: new Date(at) }),
    ).rejects.toThrow("Your limit is one run an hour")
  }
  // The clocks go forward inside the 7 days, and two of its times are 30m
  // apart. It is still one run an hour.
  const { id } = await makeAutomation(db, runOf(cron("30 * * * *")), { now })
  expect(await jobsOf(id)).toEqual(["2027-03-10T15:30:00.000Z"])
})
