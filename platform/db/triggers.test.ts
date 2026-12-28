import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { claimDelivery, releaseDelivery, setDeliveryRun } from "./triggers"
import { insertHookRun } from "@/platform/testing/hook-receiver"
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

let counter = 0
const unique = (name: string) => `${name}-${++counter}`

const takeOver = () =>
  db.query(
    "UPDATE webhook_deliveries SET claimed_at = now() - interval '1 hour' WHERE run_id IS NULL",
  )

describe("the claim of a webhook delivery", () => {
  test("a release with the token of an older claim keeps the new claim", async () => {
    const agent = unique("hook-agent")
    const first = await claimDelivery(db, agent, "d1")
    if (!first.claimed) throw new Error("The first claim must succeed.")
    await takeOver()
    const second = await claimDelivery(db, agent, "d1")
    if (!second.claimed) throw new Error("The takeover must succeed.")
    expect(second.token).not.toBe(first.token)

    await releaseDelivery(db, agent, "d1", first.token)
    expect(await claimDelivery(db, agent, "d1")).toEqual({
      claimed: false,
      runId: null,
    })
    await releaseDelivery(db, agent, "d1", second.token)
    expect((await claimDelivery(db, agent, "d1")).claimed).toBe(true)
  })

  test("a delivery whose run exists is not taken over and gives its run", async () => {
    const agent = unique("hook-agent")
    await claimDelivery(db, agent, "d1")
    const run = await insertHookRun(db, agent, "d1")
    // The write of the run id failed, so the claim has no run id.
    await takeOver()
    expect(await claimDelivery(db, agent, "d1")).toEqual({
      claimed: false,
      runId: run.id,
    })
  })

  test("the run of a claim cannot be deleted", async () => {
    const agent = unique("hook-agent")
    await claimDelivery(db, agent, "d1")
    const run = await insertHookRun(db, agent, "d1")
    await setDeliveryRun(db, agent, "d1", run.id)
    await expect(
      db.query("DELETE FROM runs WHERE id = $1", [run.id]),
    ).rejects.toMatchObject({ code: "23503" })
    expect(await claimDelivery(db, agent, "d1")).toEqual({
      claimed: false,
      runId: run.id,
    })
  })
})
