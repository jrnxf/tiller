// The bug: the sweeper removes the image of an older profile that a kept
// workspace still names, so its resume must build the image again first.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { approveLimits } from "../testing/profile"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { listProfileHashesInUse } from "./profile-images"
import { createRun } from "./runs"
import { insertWorkspace, keepWorkspace } from "./workspaces"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

test("a kept workspace keeps the image of its older profile in use", async () => {
  const older = await approveLimits(db, "example/app", { memoryMb: 4096 })
  const { id: runId } = await createRun(db, {
    agentId: "coder",
    trigger: { kind: "manual" },
    title: "Work",
    pool: "plan",
  })
  await insertWorkspace(db, {
    runId,
    volume: "tiller-ws-kept",
    branch: "agents/kept",
    repository: "example/app",
    profileHash: older,
  })
  await keepWorkspace(db, runId, new Date(Date.now() + 86_400_000))
  const current = await approveLimits(db, "example/app", { memoryMb: 6144 })

  const inUse = await listProfileHashesInUse(db)
  expect(inUse.toSorted()).toEqual([older, current].toSorted())
})
