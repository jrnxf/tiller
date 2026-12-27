import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { listMachineSamples, readRunCounts } from "../db/machine"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import {
  readMachine,
  startMachineSampler,
  takeSample,
  type HostReadings,
  type MachineDeps,
} from "./health"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { resetDb } from "@/platform/testing/reset-db"

import type { ApiRelay } from "../http/api-types"

const GIB = 1024 ** 3
const MINUTE = 60_000

function readings(overrides: Partial<HostReadings> = {}): HostReadings {
  return {
    cpus: () => 12,
    loadAverage: () => [1.5, 1.1, 0.9],
    totalMemoryBytes: () => 16 * GIB,
    freeMemoryBytes: async () => 5 * GIB,
    serviceMemoryBytes: () => GIB,
    disk: async () => ({ totalBytes: 500 * GIB, freeBytes: 46 * GIB }),
    uptimeSeconds: () => 3600.7,
    ...overrides,
  }
}

let postgres: TestPostgres
const open: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await Promise.all(open.map((db) => db.close().catch(() => undefined)))
  await postgres?.stop()
})

// A db whose pool is closed, so each query fails at once. It uses the empty
// database of this file: a closed pool never reads it, so it needs no
// CREATE DATABASE of its own. Each CREATE DATABASE waits in a queue that
// all test files of the run share.
async function closedDb(): Promise<Db> {
  const db = createDb(postgres.url)
  await db.close()
  return db
}

async function fresh(): Promise<Db> {
  const db = createDb(postgres.url)
  open.push(db)
  await resetDb(db)
  return db
}

function deps(db: Db, at: string, extra: Partial<MachineDeps> = {}) {
  return {
    db,
    dataDir: "./data",
    liveRunLimit: 4,
    runCounts: () => readRunCounts(extra.db ?? db),
    version: "1.2.3",
    readings: readings(),
    now: () => new Date(at),
    ...extra,
  }
}

describe("readMachine", () => {
  test("reads Postgres, the runs, the queue and the uptime", async () => {
    const db = await fresh()
    const run = await createRun(db, {
      agentId: "a",
      trigger: { kind: "manual" },
      title: "T",
      pool: "api",
    })
    expect(run.state).toBe("queued")

    const body = await readMachine(deps(db, "2026-06-10T12:00:00.000Z"))
    expect(body.postgres.up).toBe(true)
    if (body.postgres.up) {
      expect(body.postgres.sizeBytes).toBeGreaterThan(0)
      expect(body.postgres.connections).toBeGreaterThan(0)
      expect(body.postgres.maxConnections).toBeGreaterThan(0)
      expect(body.postgres.version).toMatch(/^\d+/)
    }
    expect(body.runs.live).toBe(0)
    expect(body.queue.queued).toBe(1)
    expect(body.queue.oldestWaitSeconds).toBeGreaterThanOrEqual(0)
    expect(body.uptime).toEqual({
      startedAt: "2026-06-10T11:00:00.000Z",
      seconds: 3600,
    })
    expect(body.samples).toEqual([])
  })

  test("a disk that cannot be read is null", async () => {
    const db = await fresh()
    const body = await readMachine(
      deps(db, "2026-06-10T12:00:00.000Z", {
        readings: readings({ disk: async () => null }),
      }),
    )
    expect(body.disk).toBeNull()
  })

  test("a database that does not answer gives postgres.up false", async () => {
    const db = await fresh()
    const broken = await closedDb()
    const body = await readMachine(
      deps(db, "2026-06-10T12:00:00.000Z", { db: broken }),
    )
    expect(body.postgres).toEqual({
      up: false,
      version: null,
      sizeBytes: null,
      connections: null,
      maxConnections: null,
    })
    expect(body.samples).toEqual([])
  })

  test("the state of the puller comes with the readings, also when the database is down", async () => {
    // Bug: the Relay card says "Off" while the puller runs. Or the card loses
    // the last error of the puller while the database is down, which is the
    // time when the puller has an error to show.
    const db = await fresh()
    const state: ApiRelay = {
      status: "on",
      lastGoodPullAt: "2026-06-10T11:59:48.000Z",
      lastHour: {
        started: 2,
        repeat: 1,
        ignored: 11,
        rejected: 1,
        busy: 0,
        error: 1,
      },
      lastError: {
        at: "2026-06-10T11:57:00.000Z",
        text: "The message m1 could not be handled: down",
      },
      refusedSince: null,
      pull: { state: "working" },
    }
    const broken = await closedDb()
    const body = await readMachine(
      deps(db, "2026-06-10T12:00:00.000Z", { db: broken, relay: () => state }),
    )
    expect(body.postgres.up).toBe(false)
    expect(body.relay).toEqual(state)

    // A service with no relay settings has no puller.
    const plain = await readMachine(deps(db, "2026-06-10T12:00:00.000Z"))
    expect(plain.relay).toEqual({ status: "off" })
  })
})

describe("samples", () => {
  test("a sample is stored, and one older than 24 hours is deleted", async () => {
    const db = await fresh()
    await takeSample(deps(db, "2026-06-09T09:00:00.000Z"))
    await takeSample(deps(db, "2026-06-10T10:00:00.000Z"))
    await takeSample(
      deps(db, "2026-06-10T10:05:00.000Z", {
        readings: readings({
          loadAverage: () => [2.5, 1, 1],
          disk: async () => null,
        }),
      }),
    )
    const rows = await listMachineSamples(db, new Date(0))
    // The first sample is 25 h older than the second, so the second take
    // deletes it.
    expect(rows.map((row) => row.at.toISOString())).toEqual([
      "2026-06-10T10:00:00.000Z",
      "2026-06-10T10:05:00.000Z",
    ])
    expect(rows[0]).toMatchObject({
      load1: 1.5,
      freeMemoryBytes: 5 * GIB,
      diskFreeBytes: 46 * GIB,
      liveRuns: 0,
      queuedRuns: 0,
    })
    expect(rows[0]?.dbBytes).toBeGreaterThan(0)
    expect(rows[1]).toMatchObject({ load1: 2.5, diskFreeBytes: null })
  })

  test("the samples come back in the response after a new service starts", async () => {
    const db = await fresh()
    const first = startMachineSampler({
      ...deps(db, "2026-06-10T10:00:00.000Z"),
      intervalMs: 60 * MINUTE,
    })
    await first.stop()
    // A restart: a new sampler, a new read, the same table.
    const second = startMachineSampler({
      ...deps(db, "2026-06-10T10:05:00.000Z"),
      intervalMs: 60 * MINUTE,
    })
    await second.stop()
    const body = await readMachine(deps(db, "2026-06-10T10:06:00.000Z"))
    expect(body.samples.map((sample) => sample.at)).toEqual([
      "2026-06-10T10:00:00.000Z",
      "2026-06-10T10:05:00.000Z",
    ])
    expect(body.samples[0]).toMatchObject({ load1: 1.5, liveRuns: 0 })
  })

  test("a failed sample goes to the log and the sampler goes on", async () => {
    const db = await fresh()
    const lines: string[] = []
    const sampler = startMachineSampler({
      ...deps(db, "2026-06-10T10:00:00.000Z", {
        readings: readings({
          freeMemoryBytes: () => Promise.reject(new Error("no memory")),
        }),
      }),
      log: (line) => lines.push(line),
      intervalMs: 20,
    })
    const deadline = Date.now() + 2_000
    while (lines.length < 2 && Date.now() < deadline) await Bun.sleep(5)
    await sampler.stop()
    expect(lines[1]).toBe("Machine sample failed: no memory")
  })
})
