import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeWorkerUtils } from "graphile-worker"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, listRuns, type RunRecord } from "../db/runs"
import { listMissedSlots } from "../db/triggers"
import { handleSlot, recordMissedSlots, type SubmitSlot } from "./schedule"
import { defineAgent, manual, schedule, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { Registry } from "../registry"

function makeAgent(options: {
  id: string
  cron: string
  timeZone?: string
  catchUp?: string
}): Agent {
  return defineAgent({
    id: options.id,
    description: "A schedule agent for the trigger tests.",
    model: "haiku",
    pool: "api",
    triggers: [
      manual(),
      schedule({
        cron: options.cron,
        timeZone: options.timeZone ?? "UTC",
        catchUp: options.catchUp ?? "10m",
      }),
    ],
    tools: [],
    budget: { usdPerMonth: 1, atBudget: "queue" },
    limits: { maxTurns: 2 },
    title: () => "Scheduled",
    prompt: () => "Do the work.",
  })
}

function makeRegistry(agents: Agent[]): Registry {
  return {
    list: () => agents,
    agents: () => agents,
    get: (id) => agents.find((agent) => agent.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
  }
}

let postgres: TestPostgres
const open: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await Promise.all(open.map((db) => db.close().catch(() => undefined)))
  await postgres?.stop()
})

async function freshDatabase(): Promise<{ url: string; db: Db }> {
  const url = await postgres.createDatabase()
  await migrate(url)
  const db = createDb(url)
  open.push(db)
  return { url, db }
}

// The submit of the tests stores a queued run and nothing else.
function storingSubmit(db: Db): SubmitSlot {
  return (input) =>
    createRun(db, {
      agentId: input.agentId,
      trigger: input.trigger,
      title: "Scheduled",
      pool: "api",
    })
}

async function runsOf(db: Db, agentId: string): Promise<RunRecord[]> {
  return (await listRuns(db, agentId)).runs
}

// A clock a few seconds after an ISO time: the job runs just after its slot.
function soonAfter(iso: string): () => Date {
  return () => new Date(Date.parse(iso) + 5_000)
}

describe("handleSlot", () => {
  test("a matching slot starts one run with the slot in its detail", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "daily",
      cron: "0 7 * * *",
      timeZone: "Europe/Berlin",
    })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      now: soonAfter("2026-06-10T05:00:00.000Z"),
    }

    const outcome = await handleSlot(deps, {
      agentId: "daily",
      index: 1,
      _cron: { ts: "2026-06-10T05:00:00.000Z", backfilled: false },
    })
    expect(outcome).toBe("started")
    const [run] = await runsOf(db, "daily")
    expect(run?.trigger.kind).toBe("schedule")
    expect(run?.trigger.detail).toEqual({
      slot: "2026-06-10T07:00[Europe/Berlin]",
      slotAt: "2026-06-10T05:00:00.000Z",
      late: false,
    })
  })

  test("a minute that is no slot starts nothing", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "daily",
      cron: "0 7 * * *",
      timeZone: "Europe/Berlin",
    })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      now: soonAfter("2026-06-10T06:00:00.000Z"),
    }
    // 06:00 UTC is 08:00 in Berlin in June.
    const outcome = await handleSlot(deps, {
      agentId: "daily",
      index: 1,
      _cron: { ts: "2026-06-10T06:00:00.000Z", backfilled: false },
    })
    expect(outcome).toBe("no-match")
    expect(await runsOf(db, "daily")).toHaveLength(0)
  })

  test("a backfill and a live fire of one slot start one run", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({ id: "daily", cron: "0 7 * * *", timeZone: "UTC" })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      now: soonAfter("2026-06-10T07:00:00.000Z"),
    }
    const payload = (backfilled: boolean) => ({
      agentId: "daily",
      index: 1,
      _cron: { ts: "2026-06-10T07:00:00.000Z", backfilled },
    })
    const outcomes = await Promise.all([
      handleSlot(deps, payload(true)),
      handleSlot(deps, payload(false)),
    ])
    expect(outcomes.toSorted()).toEqual(["duplicate", "started"])
    expect(await runsOf(db, "daily")).toHaveLength(1)
  })

  test("the repeated local time of the autumn change starts one run", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "autumn",
      cron: "30 2 * * *",
      timeZone: "Europe/Berlin",
    })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
    }
    // 02:30 happens twice on 2026-10-25: at 00:30Z (CEST) and at 01:30Z (CET).
    const first = await handleSlot(
      { ...deps, now: soonAfter("2026-10-25T00:30:00.000Z") },
      {
        agentId: "autumn",
        index: 1,
        _cron: { ts: "2026-10-25T00:30:00.000Z", backfilled: false },
      },
    )
    const second = await handleSlot(
      { ...deps, now: soonAfter("2026-10-25T01:30:00.000Z") },
      {
        agentId: "autumn",
        index: 1,
        _cron: { ts: "2026-10-25T01:30:00.000Z", backfilled: false },
      },
    )
    expect([first, second]).toEqual(["started", "duplicate"])
    expect(await runsOf(db, "autumn")).toHaveLength(1)
  })

  test("the second pass starts the slot when the first pass was missed", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "autumn",
      cron: "30 2 * * *",
      timeZone: "Europe/Berlin",
    })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      now: soonAfter("2026-10-25T01:30:00.000Z"),
    }
    const outcome = await handleSlot(deps, {
      agentId: "autumn",
      index: 1,
      _cron: { ts: "2026-10-25T01:30:00.000Z", backfilled: false },
    })
    expect(outcome).toBe("started")
  })

  test("a skipped spring slot starts once and is marked late", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "spring",
      cron: "30 2 * * *",
      timeZone: "Europe/Berlin",
    })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      now: soonAfter("2026-03-29T01:00:00.000Z"),
    }
    // 02:30 does not exist on 2026-03-29. The slot runs at 01:00Z (03:00).
    const outcome = await handleSlot(deps, {
      agentId: "spring",
      index: 1,
      _cron: { ts: "2026-03-29T01:00:00.000Z", backfilled: false },
    })
    expect(outcome).toBe("started")
    const [run] = await runsOf(db, "spring")
    expect(run?.trigger.detail).toMatchObject({
      slot: "2026-03-29T02:30[Europe/Berlin]",
      late: true,
    })
  })

  test("a failed submit gives the slot back, so the retry starts the run", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({ id: "daily", cron: "0 7 * * *", timeZone: "UTC" })
    const registry = makeRegistry([agent])
    const payload = {
      agentId: "daily",
      index: 1,
      _cron: { ts: "2026-06-10T07:00:00.000Z", backfilled: false },
    }
    await expect(
      handleSlot(
        {
          db,
          registry,
          submit: () => Promise.reject(new Error("The executor is closed.")),
          now: soonAfter("2026-06-10T07:00:00.000Z"),
        },
        payload,
      ),
    ).rejects.toThrow("The executor is closed.")
    expect(await runsOf(db, "daily")).toHaveLength(0)
    const outcome = await handleSlot(
      {
        db,
        registry,
        submit: storingSubmit(db),
        now: soonAfter("2026-06-10T07:00:00.000Z"),
      },
      payload,
    )
    expect(outcome).toBe("started")
  })

  test("a job older than the catch-up window starts nothing and stores a missed entry", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "stale",
      cron: "0 7 * * *",
      timeZone: "UTC",
      catchUp: "10m",
    })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      // A job that a crashed worker held, or a retry after a long backoff.
      now: () => new Date("2026-06-10T07:30:00.000Z"),
    }
    const payload = {
      agentId: "stale",
      index: 1,
      _cron: { ts: "2026-06-10T07:00:00.000Z", backfilled: false },
    }
    expect(await handleSlot(deps, payload)).toBe("missed")
    expect(await runsOf(db, "stale")).toHaveLength(0)
    const entries = await listMissedSlots(db, "stale")
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      slotCount: 1,
      firstSlot: "2026-06-10T07:00[UTC]",
      lastSlot: "2026-06-10T07:00[UTC]",
    })
    // A second delivery of the job stores no second entry and starts no run.
    expect(await handleSlot(deps, payload)).toBe("duplicate")
    // The claim of a missed slot has no takeover time.
    const [claim] = await db.query<{ taken: boolean }>(
      "SELECT claimed_at = 'infinity' AS taken FROM schedule_slots",
    )
    expect(claim?.taken).toBe(true)
    expect(await listMissedSlots(db, "stale")).toHaveLength(1)
    expect(await runsOf(db, "stale")).toHaveLength(0)
  })

  test("a job inside the window that runs more than a minute after its slot is late", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({
      id: "slow",
      cron: "0 7 * * *",
      timeZone: "UTC",
      catchUp: "10m",
    })
    const registry = makeRegistry([agent])
    const submit = storingSubmit(db)
    await handleSlot(
      { db, registry, submit, now: () => new Date("2026-06-10T07:02:00.000Z") },
      {
        agentId: "slow",
        index: 1,
        _cron: { ts: "2026-06-10T07:00:00.000Z", backfilled: false },
      },
    )
    await handleSlot(
      { db, registry, submit, now: () => new Date("2026-06-11T07:00:30.000Z") },
      {
        agentId: "slow",
        index: 1,
        _cron: { ts: "2026-06-11T07:00:00.000Z", backfilled: false },
      },
    )
    const details = (await runsOf(db, "slow"))
      .toSorted((a, b) => a.number - b.number)
      .map((run) => run.trigger.detail)
    expect(details[0]).toMatchObject({ late: true })
    expect(details[1]).toMatchObject({ late: false })
  })

  test("a failed write of the run id keeps the claim, and no second run starts after the takeover time", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({ id: "kept", cron: "0 7 * * *", timeZone: "UTC" })
    const registry = makeRegistry([agent])
    const payload = {
      agentId: "kept",
      index: 1,
      _cron: { ts: "2026-06-10T07:00:00.000Z", backfilled: false },
    }
    const now = soonAfter("2026-06-10T07:00:00.000Z")
    // The run exists, but its id is not in the claim (the write failed).
    await handleSlot({ db, registry, submit: storingSubmit(db), now }, payload)
    await db.query("UPDATE schedule_slots SET run_id = NULL")
    await db.query(
      "UPDATE schedule_slots SET claimed_at = now() - interval '1 hour'",
    )
    const outcome = await handleSlot(
      { db, registry, submit: storingSubmit(db), now },
      payload,
    )
    expect(outcome).toBe("duplicate")
    expect(await runsOf(db, "kept")).toHaveLength(1)
  })

  test("an agent that is gone or has no such schedule starts nothing", async () => {
    const { db } = await freshDatabase()
    const agent = makeAgent({ id: "daily", cron: "0 7 * * *", timeZone: "UTC" })
    const deps = {
      db,
      registry: makeRegistry([agent]),
      submit: storingSubmit(db),
      now: soonAfter("2026-06-10T07:00:00.000Z"),
    }
    const at = { ts: "2026-06-10T07:00:00.000Z", backfilled: false }
    expect(
      await handleSlot(deps, { agentId: "gone", index: 1, _cron: at }),
    ).toBe("unknown")
    expect(
      await handleSlot(deps, { agentId: "daily", index: 0, _cron: at }),
    ).toBe("unknown")
  })
})

describe("recordMissedSlots", () => {
  const agent = makeAgent({
    id: "morning",
    cron: "0 7 * * *",
    timeZone: "Europe/Berlin",
    catchUp: "1h",
  })

  test("stores one entry with the range for the slots past the window", async () => {
    const { db } = await freshDatabase()
    const lastBeat = new Date("2026-06-10T10:00:00Z")
    const now = new Date("2026-06-13T05:30:00Z")
    const entries = await recordMissedSlots(
      { db, registry: makeRegistry([agent]) },
      { lastBeat, now },
    )
    // The slot of 06-13 (05:00Z) is inside the window of 1 h: the queue runs it.
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      agentId: "morning",
      from: lastBeat,
      to: now,
      slotCount: 2,
      firstSlot: "2026-06-11T07:00[Europe/Berlin]",
      lastSlot: "2026-06-12T07:00[Europe/Berlin]",
    })
    const stored = await listMissedSlots(db, "morning")
    expect(stored).toHaveLength(1)
    expect(stored[0]?.slotCount).toBe(2)
  })

  test("a slot that has a run is not missed", async () => {
    const { db } = await freshDatabase()
    const registry = makeRegistry([agent])
    await handleSlot(
      { db, registry, submit: storingSubmit(db) },
      {
        agentId: "morning",
        index: 1,
        _cron: { ts: "2026-06-11T05:00:00.000Z", backfilled: false },
      },
    )
    const entries = await recordMissedSlots(
      { db, registry },
      {
        lastBeat: new Date("2026-06-10T10:00:00Z"),
        now: new Date("2026-06-13T05:30:00Z"),
      },
    )
    expect(entries[0]).toMatchObject({
      slotCount: 1,
      firstSlot: "2026-06-12T07:00[Europe/Berlin]",
    })
  })

  test("a slot with a live job in the queue is not missed, and a dead job is", async () => {
    const { url, db } = await freshDatabase()
    const utils = await makeWorkerUtils({ connectionString: url })
    try {
      const registry = makeRegistry([agent])
      const addJob = (ts: string) =>
        utils.addJob(
          "schedule",
          { agentId: "morning", index: 1, _cron: { ts, backfilled: false } },
          { maxAttempts: 4 },
        )
      // 06-11 waits in the queue. 06-12 failed for good (attempts used up).
      await addJob("2026-06-11T05:00:00.000Z")
      await addJob("2026-06-12T05:00:00.000Z")
      await db.query(
        `UPDATE graphile_worker._private_jobs
         SET attempts = max_attempts, last_error = 'failed'
         WHERE payload->'_cron'->>'ts' = '2026-06-12T05:00:00.000Z'`,
      )
      const entries = await recordMissedSlots(
        { db, registry },
        {
          lastBeat: new Date("2026-06-10T10:00:00Z"),
          now: new Date("2026-06-13T05:30:00Z"),
        },
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({
        slotCount: 1,
        firstSlot: "2026-06-12T07:00[Europe/Berlin]",
      })
    } finally {
      await utils.release()
    }
  })

  test("a stop that skipped no slot, or only slots inside the window, stores nothing", async () => {
    const { db } = await freshDatabase()
    const registry = makeRegistry([agent])
    const none = await recordMissedSlots(
      { db, registry },
      {
        lastBeat: new Date("2026-06-10T10:00:00Z"),
        now: new Date("2026-06-10T10:05:00Z"),
      },
    )
    const inside = await recordMissedSlots(
      { db, registry },
      {
        lastBeat: new Date("2026-06-13T04:50:00Z"),
        now: new Date("2026-06-13T05:30:00Z"),
      },
    )
    expect([none, inside]).toEqual([[], []])
    expect(await listMissedSlots(db, "morning")).toEqual([])
  })

  test("a slot of the heartbeat minute is not missed", async () => {
    const { db } = await freshDatabase()
    const entries = await recordMissedSlots(
      { db, registry: makeRegistry([agent]) },
      {
        lastBeat: new Date("2026-06-11T05:00:00Z"),
        now: new Date("2026-06-11T09:00:00Z"),
      },
    )
    expect(entries).toEqual([])
  })

  test("two schedules of one agent give one entry", async () => {
    const { db } = await freshDatabase()
    const twice = defineAgent({
      id: "twice",
      description: "Two schedules.",
      model: "haiku",
      pool: "api",
      triggers: [
        schedule({ cron: "0 7 * * *", timeZone: "UTC", catchUp: "1h" }),
        schedule({ cron: "0 9 * * *", timeZone: "UTC", catchUp: "1h" }),
      ],
      tools: [],
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 2 },
      title: () => "x",
      prompt: () => "x",
    })
    const entries = await recordMissedSlots(
      { db, registry: makeRegistry([twice]) },
      {
        lastBeat: new Date("2026-06-10T06:00:00Z"),
        now: new Date("2026-06-10T12:00:00Z"),
      },
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      slotCount: 2,
      firstSlot: "2026-06-10T07:00[UTC]",
      lastSlot: "2026-06-10T09:00[UTC]",
    })
  })
})
