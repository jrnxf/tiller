import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { runReset } from "./reset"
import { writeHeartbeat } from "./triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

let postgres: TestPostgres
let databaseUrl: string
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  databaseUrl = postgres.url
  await migrate(databaseUrl)
  db = createDb(databaseUrl)
  await db.query(
    `INSERT INTO access_credentials (kind, digest, name, client)
     VALUES ('device', repeat('0', 64), 'Phone', 'browser')`,
  )
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const devices = async () =>
  (await db.query("SELECT 1 FROM access_credentials")).length

test("a reset without --all and --yes, or with an unknown flag, deletes the paired devices", async () => {
  const shown = await runReset([], { db, databaseUrl })
  expect(shown.code).toBe(0)
  expect(shown.output).toContain("paired devices and runners: 1")
  // `--yes` alone deleted only the run history of an older version.
  for (const args of [["--yes"], ["--all", "--yes", "--force"]]) {
    expect((await runReset(args, { db, databaseUrl })).code).toBe(1)
  }
  expect((await runReset(["--all"], { db, databaseUrl })).code).toBe(0)
  expect(await devices()).toBe(1)
})

test("--all --yes deletes the tables under a service that runs, or leaves rows when none runs", async () => {
  await writeHeartbeat(db, new Date())
  const refused = await runReset(["--all", "--yes"], { db, databaseUrl })
  expect(refused.code).toBe(1)
  expect(await devices()).toBe(1)

  await writeHeartbeat(db, new Date(Date.now() - 3_600_000))
  const result = await runReset(["--all", "--yes"], { db, databaseUrl })
  expect(result.code).toBe(0)
  expect(await devices()).toBe(0)
})
