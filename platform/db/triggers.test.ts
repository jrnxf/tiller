import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { claimDelivery, releaseDelivery, setDeliveryRun } from "./triggers"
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

/** Makes each claim older than its expiry. */
const age = () =>
  db.query(
    "UPDATE webhook_deliveries SET claimed_at = now() - interval '1 hour'",
  )

describe("the claim of a webhook delivery", () => {
  test("a release with the token of an older claim keeps the new claim", async () => {
    const agent = unique("hook-agent")
    const first = await claimDelivery(db, agent, "d1")
    if (!first.claimed) throw new Error("The first claim must succeed.")
    await age()
    const second = await claimDelivery(db, agent, "d1")
    if (!second.claimed) throw new Error("The takeover must succeed.")
    expect(second.token).not.toBe(first.token)

    await releaseDelivery(db, agent, "d1", first.token)
    expect(await claimDelivery(db, agent, "d1")).toEqual({ claimed: false })
    await releaseDelivery(db, agent, "d1", second.token)
    expect((await claimDelivery(db, agent, "d1")).claimed).toBe(true)
  })

  test("a delivery that has its run is claimed again when it is old", async () => {
    const agent = unique("hook-agent")
    await claimDelivery(db, agent, "d1")
    await setDeliveryRun(db, agent, "d1", randomUUID())
    await age()
    expect(await claimDelivery(db, agent, "d1")).toEqual({ claimed: false })
  })
})
