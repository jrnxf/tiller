import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { createRun } from "./runs"
import {
  claimDelivery,
  claimSlot,
  releaseDelivery,
  releaseSlot,
  setDeliveryRun,
  setSlotRun,
} from "./triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { insertHookRun } from "@/tests/support/hook-receiver"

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

function newRun(
  agentId: string,
  trigger: { kind: "schedule" | "webhook"; detail: Record<string, string> },
) {
  return createRun(db, { agentId, trigger, title: "T", pool: "api" })
}

const takeOver = (table: "schedule_slots" | "webhook_deliveries") =>
  db.query(
    `UPDATE ${table} SET claimed_at = now() - interval '1 hour' WHERE run_id IS NULL`,
  )

describe("the claim of a schedule slot", () => {
  test("a release with the token of an older claim keeps the new claim", async () => {
    const agent = unique("slot-agent")
    const oldToken = await claimSlot(db, agent, "2026-06-10T07:00[UTC]")
    expect(oldToken).not.toBeNull()
    // The claim is old and has no run, so the next job takes it over.
    await db.query(
      "UPDATE schedule_slots SET claimed_at = now() - interval '1 hour' WHERE agent_id = $1",
      [agent],
    )
    const newToken = await claimSlot(db, agent, "2026-06-10T07:00[UTC]")
    expect(newToken).not.toBeNull()
    expect(newToken).not.toBe(oldToken)

    await releaseSlot(db, agent, "2026-06-10T07:00[UTC]", oldToken ?? "")
    // The claim of the new owner is still there, so a third job is refused.
    expect(await claimSlot(db, agent, "2026-06-10T07:00[UTC]")).toBeNull()

    await releaseSlot(db, agent, "2026-06-10T07:00[UTC]", newToken ?? "")
    expect(await claimSlot(db, agent, "2026-06-10T07:00[UTC]")).not.toBeNull()
  })

  test("a release does not delete a claim that has a run", async () => {
    const agent = unique("slot-agent")
    const token = await claimSlot(db, agent, "k")
    const run = await newRun(agent, { kind: "schedule", detail: { slot: "k" } })
    await setSlotRun(db, agent, "k", run.id)
    await releaseSlot(db, agent, "k", token ?? "")
    const rows = await db.query(
      "SELECT 1 FROM schedule_slots WHERE agent_id = $1",
      [agent],
    )
    expect(rows).toHaveLength(1)
  })

  test("a slot whose run exists is not taken over, also without the run id", async () => {
    const agent = unique("slot-agent")
    await claimSlot(db, agent, "k")
    await newRun(agent, { kind: "schedule", detail: { slot: "k" } })
    await takeOver("schedule_slots")
    expect(await claimSlot(db, agent, "k")).toBeNull()
  })

  test("the run of a claim cannot be deleted", async () => {
    const agent = unique("slot-agent")
    await claimSlot(db, agent, "k")
    const run = await newRun(agent, { kind: "schedule", detail: { slot: "k" } })
    await setSlotRun(db, agent, "k", run.id)
    await expect(
      db.query("DELETE FROM runs WHERE id = $1", [run.id]),
    ).rejects.toMatchObject({ code: "23503" })
    expect(await claimSlot(db, agent, "k")).toBeNull()
  })
})

describe("the claim of a webhook delivery", () => {
  test("a release with the token of an older claim keeps the new claim", async () => {
    const agent = unique("hook-agent")
    const first = await claimDelivery(db, agent, "d1")
    if (!first.claimed) throw new Error("The first claim must succeed.")
    await takeOver("webhook_deliveries")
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
    await takeOver("webhook_deliveries")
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
