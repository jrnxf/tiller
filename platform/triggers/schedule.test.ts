import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeWorkerUtils } from "graphile-worker"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, listRuns, type RunRecord } from "../db/runs"
import {
  listMissedSlots,
  pendingJobPayloads,
  readHeartbeat,
  writeHeartbeat,
} from "../db/triggers"
import { engineTasks } from "./engine-tasks"
import { startTriggers } from "./queue"
import {
  handleSlot,
  recordMissedSlots,
  SCHEDULE_TASK,
  type SubmitSlot,
} from "./schedule"
import { defineAgent, manual, schedule, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { Registry } from "../registry"

const MINUTE = 60_000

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

async function waitFor<T>(
  what: string,
  read: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function runsOf(db: Db, agentId: string): Promise<RunRecord[]> {
  return (await listRuns(db, agentId)).runs
}

// A clock a few seconds after an ISO time: the job runs just after its slot.
function soonAfter(iso: string): () => Date {
  return () => new Date(Date.parse(iso) + 5_000)
}

function minuteOf(instant: number): number {
  return Math.floor(instant / MINUTE) * MINUTE
}

// An hourly UTC schedule that fires at one minute of the hour. The catch-up
// window must be shorter than the period, so "every minute" is not valid.
function hourlyAt(minute: number, id: string, catchUp: string): Agent {
  return makeAgent({ id, cron: `${minute} * * * *`, catchUp })
}

// A daily UTC schedule whose slot was `minutesAgo` minutes before now.
function dailyAt(minutesAgo: number, id: string, catchUp: string): Agent {
  const slot = new Date(minuteOf(Date.now()) - minutesAgo * MINUTE)
  return makeAgent({
    id,
    cron: `${slot.getUTCMinutes()} ${slot.getUTCHours()} * * *`,
    catchUp,
  })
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

// Each test starts one to three real queues. That takes about a second on an
// idle machine and more than 5 s, the default, under a heavy load.
const QUEUE_TEST_TIMEOUT_MS = 30_000

describe("startTriggers on a real queue", () => {
  test("a cron fire starts a run, and stop leaves no connection or timer", async () => {
    const { url, db } = await freshDatabase()
    // The next minute that starts 5 seconds or more from now: the queue
    // fires it, and the start of the queue is done by then.
    const target = minuteOf(Date.now() + 5_000) + MINUTE
    const registry = makeRegistry([
      hourlyAt(new Date(target).getUTCMinutes(), "every-minute", "5m"),
    ])
    const triggers = await startTriggers({
      databaseUrl: url,
      db,
      engine: engineTasks({
        db,
        registry,
        executor: { submit: storingSubmit(db) },
      }),
      heartbeatMs: 1_000,
    })
    try {
      const startedAt = Date.now()
      const run = await waitFor(
        "the cron run",
        async () => (await runsOf(db, "every-minute"))[0],
        75_000,
      )
      expect(run.createdAt.getTime()).toBeGreaterThanOrEqual(target)
      expect(run.createdAt.getTime() - startedAt).toBeLessThan(70_000)
      expect(run.trigger.kind).toBe("schedule")
      expect(run.trigger.detail).toMatchObject({ late: false })
    } finally {
      await triggers.stop()
    }
    const connections = await db.query<{ count: string }>(
      "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND application_name LIKE 'agents-queue%'",
    )
    expect(Number(connections[0]?.count)).toBe(0)
    // A second stop is safe.
    await triggers.stop()
  }, 95_000)

  test(
    "a lost queue lock stops the queue, so a new start that frees its jobs cannot run them a second time",
    async () => {
      const { url, db } = await freshDatabase()
      const lines: string[] = []
      const triggers = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({
          db,
          registry: makeRegistry([]),
          executor: { submit: storingSubmit(db) },
        }),
        log: (line) => lines.push(line),
      })
      try {
        await db.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE datname = current_database()
             AND application_name = 'agents-queue-lock'`,
        )
        await waitFor(
          "the stop of the queue",
          async () => {
            const [row] = await db.query<{ count: string }>(
              "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'agents-queue'",
            )
            return Number(row?.count) === 0 ? true : undefined
          },
          20_000,
        )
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
    "a stop inside the window runs the slot at the start, marked late",
    async () => {
      const { url, db } = await freshDatabase()
      const registry = makeRegistry([dailyAt(3, "inside", "10m")])
      const submit = storingSubmit(db)

      // The first start makes the queue know the schedule.
      const first = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await first.stop()
      // The service was down since 4 minutes ago. The slot is 3 minutes ago.
      const down = new Date(Date.now() - 4 * MINUTE)
      await db.query(
        `UPDATE graphile_worker._private_known_crontabs
       SET known_since = $1, last_execution = $1`,
        [down],
      )
      await writeHeartbeat(db, down)

      const startedAt = Date.now()
      const second = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      try {
        const run = await waitFor(
          "the late run",
          async () => (await runsOf(db, "inside"))[0],
          20_000,
        )
        expect(run.createdAt.getTime() - startedAt).toBeLessThanOrEqual(60_000)
        expect(run.trigger.detail).toMatchObject({ late: true })
        expect(second.missed).toEqual([])
        expect(await runsOf(db, "inside")).toHaveLength(1)
      } finally {
        await second.stop()
      }
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "the hook of the start runs after the lock and before the first slot submits",
    async () => {
      const { url, db } = await freshDatabase()
      const registry = makeRegistry([dailyAt(3, "ordered", "10m")])
      const order: string[] = []
      const store = storingSubmit(db)
      const submit: typeof store = async (input) => {
        order.push("submit")
        return store(input)
      }

      const first = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await first.stop()
      const down = new Date(Date.now() - 4 * MINUTE)
      await db.query(
        `UPDATE graphile_worker._private_known_crontabs
       SET known_since = $1, last_execution = $1`,
        [down],
      )
      await writeHeartbeat(db, down)

      const second = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
        beforeSlots: async () => {
          // The slot of the outage is due, and the queue has not started.
          await new Promise((resolve) => setTimeout(resolve, 200))
          order.push("recover")
        },
      })
      try {
        await waitFor(
          "the late run",
          async () => (await runsOf(db, "ordered"))[0],
          20_000,
        )
        expect(order).toEqual(["recover", "submit"])
      } finally {
        await second.stop()
      }
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "a stop past the window starts no run and stores a missed entry",
    async () => {
      const { url, db } = await freshDatabase()
      const registry = makeRegistry([dailyAt(30, "past", "10m")])
      const submit = storingSubmit(db)

      const first = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await first.stop()
      const down = new Date(Date.now() - 60 * MINUTE)
      await db.query(
        `UPDATE graphile_worker._private_known_crontabs
       SET known_since = $1, last_execution = $1`,
        [down],
      )
      await writeHeartbeat(db, down)

      const second = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      try {
        expect(second.missed).toHaveLength(1)
        const [entry] = await listMissedSlots(db, "past")
        expect(entry).toMatchObject({ agentId: "past", slotCount: 1 })
        expect(entry?.from.getTime()).toBe(down.getTime())
        expect(entry?.to.getTime()).toBeGreaterThan(Date.now() - 20_000)
        // The backfill ends before the start returns. Wait until the queue has
        // no schedule job left, then there can be no run.
        await waitFor(
          "an empty queue",
          async () =>
            (await pendingJobPayloads(db, SCHEDULE_TASK)).length === 0,
          20_000,
        )
        expect(await runsOf(db, "past")).toHaveLength(0)
      } finally {
        await second.stop()
      }

      // The next start finds a fresh heartbeat and stores no second entry.
      const third = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await third.stop()
      expect(await listMissedSlots(db, "past")).toHaveLength(1)
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "the start releases the lock of a dead worker, so its job runs",
    async () => {
      const { url, db } = await freshDatabase()
      const slot = new Date(minuteOf(Date.now()))
      const registry = makeRegistry([
        hourlyAt(slot.getUTCMinutes(), "locked", "5m"),
      ])
      const submit = storingSubmit(db)
      const first = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await first.stop()
      // The queue locks a job with the random id of its worker pool.
      const deadWorker = "pool-0123456789abcdef01"

      // A job that a killed worker held: locked, and the lock lasts 4 hours.
      const ts = slot.toISOString()
      await db.query(
        `SELECT graphile_worker.add_job('schedule', $1::json, null, now(), 5)`,
        [
          JSON.stringify({
            agentId: "locked",
            index: 1,
            _cron: { ts, backfilled: false },
          }),
        ],
      )
      await db.query(
        `UPDATE graphile_worker._private_jobs
       SET locked_by = $1, locked_at = now()
       WHERE task_id = (SELECT id FROM graphile_worker._private_tasks WHERE identifier = 'schedule')`,
        [deadWorker],
      )

      const second = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      try {
        const run = await waitFor(
          "the run of the unlocked job",
          async () => (await runsOf(db, "locked"))[0],
          20_000,
        )
        expect(run.trigger.kind).toBe("schedule")
      } finally {
        await second.stop()
      }
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "a job of a dead worker for a slot past the window gives one missed entry, and no run",
    async () => {
      const { url, db } = await freshDatabase()
      const slot = new Date(minuteOf(Date.now()) - 30 * MINUTE)
      const registry = makeRegistry([dailyAt(30, "twice-seen", "10m")])
      const submit = storingSubmit(db)
      const first = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await first.stop()
      // The queue locks a job with the random id of its worker pool.
      const deadWorker = "pool-0123456789abcdef01"
      // The service was down since an hour ago. The job of the slot of 30
      // minutes ago was locked by the worker that died.
      const down = new Date(Date.now() - 60 * MINUTE)
      await db.query(
        `UPDATE graphile_worker._private_known_crontabs
       SET known_since = $1, last_execution = $1`,
        [down],
      )
      await writeHeartbeat(db, down)
      await db.query(
        `SELECT graphile_worker.add_job('schedule', $1::json, null, now(), 4)`,
        [
          JSON.stringify({
            agentId: "twice-seen",
            index: 1,
            _cron: { ts: slot.toISOString(), backfilled: false },
          }),
        ],
      )
      await db.query(
        `UPDATE graphile_worker._private_jobs
       SET locked_by = $1, locked_at = now(), attempts = 1`,
        [deadWorker],
      )

      const second = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      try {
        await waitFor(
          "the job to finish",
          async () => {
            const jobs = await db.query(
              `SELECT 1 FROM graphile_worker._private_jobs
             WHERE payload->>'agentId' = 'twice-seen'`,
            )
            return jobs.length === 0
          },
          20_000,
        )
        // The scan skipped the slot, because its job was still in the queue.
        expect(second.missed).toEqual([])
        const entries = await listMissedSlots(db, "twice-seen")
        expect(entries.reduce((sum, entry) => sum + entry.slotCount, 0)).toBe(1)
        expect(await runsOf(db, "twice-seen")).toHaveLength(0)
      } finally {
        await second.stop()
      }
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "a start that fails keeps the old heartbeat, also after the stop",
    async () => {
      const { url, db } = await freshDatabase()
      const down = new Date(Date.now() - 2 * 3_600_000)
      await writeHeartbeat(db, down)
      // A schedule that the queue cannot parse makes the start fail after the
      // dead workers are released.
      const broken = makeAgent({ id: "broken", cron: "0 7 * * *" })
      const registry = makeRegistry([
        {
          ...broken,
          triggers: broken.triggers.map((trigger) =>
            trigger.kind === "schedule"
              ? { ...trigger, cron: "not a cron" }
              : trigger,
          ),
        },
      ])
      await expect(
        startTriggers({
          databaseUrl: url,
          db,
          engine: engineTasks({
            db,
            registry,
            executor: { submit: storingSubmit(db) },
          }),
        }),
      ).rejects.toThrow()
      expect((await readHeartbeat(db))?.getTime()).toBe(down.getTime())
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "a second service on the same database is refused",
    async () => {
      const { url, db } = await freshDatabase()
      const registry = makeRegistry([])
      const submit = storingSubmit(db)
      const first = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      try {
        await expect(
          startTriggers({
            databaseUrl: url,
            db,
            engine: engineTasks({ db, registry, executor: { submit } }),
          }),
        ).rejects.toThrow(/another service/i)
      } finally {
        await first.stop()
      }
      // The lock is free again after the stop.
      const again = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({ db, registry, executor: { submit } }),
      })
      await again.stop()
    },
    QUEUE_TEST_TIMEOUT_MS,
  )

  test(
    "the heartbeat is written at start, on a timer and at stop",
    async () => {
      const { url, db } = await freshDatabase()
      const submit = storingSubmit(db)
      const triggers = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({
          db,
          registry: makeRegistry([]),
          executor: { submit },
        }),
        heartbeatMs: 50,
      })
      const first = await readHeartbeat(db)
      expect(first).not.toBeNull()
      await waitFor(
        "a later heartbeat",
        async () => {
          const beat = await readHeartbeat(db)
          return beat !== null && first !== null && beat > first
        },
        3_000,
      )
      await triggers.stop()
      // The stop ends the timer, so no later beat comes.
      const stopped = await readHeartbeat(db)
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(await readHeartbeat(db)).toEqual(stopped)

      // With the timer far off, only the stop can replace an old beat.
      const slow = await startTriggers({
        databaseUrl: url,
        db,
        engine: engineTasks({
          db,
          registry: makeRegistry([]),
          executor: { submit },
        }),
      })
      const old = new Date("2026-01-01T00:00:00Z")
      await writeHeartbeat(db, old)
      await slow.stop()
      expect((await readHeartbeat(db))?.getTime()).toBeGreaterThan(
        old.getTime(),
      )
    },
    QUEUE_TEST_TIMEOUT_MS,
  )
})
