import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  receiveDelivery,
  signBody,
  startOnce,
  type SignedDelivery,
} from "./webhook"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { hookedDb } from "@/tests/support/faulty-db"
import {
  createHookRuns,
  findHookRun,
  insertHookRun,
  receiveHooks,
} from "@/tests/support/hook-receiver"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await createHookRuns(db)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

async function runsOf(name: string): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM hook_runs WHERE name = $1",
    [name],
  )
  return row?.n ?? 0
}

/** The start of a receiver that takes a delivery of the route `name`. */
function once(
  name: string,
  over: {
    db?: Db
    start?: () => Promise<{ id: string }>
    log?: (line: string) => void
  } = {},
) {
  return startOnce({
    db: over.db ?? db,
    name,
    deliveryId: "d-1",
    start: over.start ?? (() => insertHookRun(db, name, "d-1")),
    find: () => findHookRun(db, name, "d-1"),
    log: over.log ?? (() => undefined),
  })
}

// The bug: a delivery that nobody signed reaches the receiver.
test("a delivery with a bad signature reaches the receiver", async () => {
  const taken: SignedDelivery[] = []
  const receivedAt = new Date("2026-01-02T03:04:05Z")
  const body = new TextEncoder().encode(JSON.stringify({ count: 2 }))
  const send = (agentId: string, key: string) =>
    receiveDelivery(
      {
        webhookSecrets: {
          shop: "shop-secret",
          plain: "plain-secret",
          closed: "closed-secret",
        },
        receiverOf: (name) =>
          name === "closed"
            ? undefined
            : {
                signatureHeader: "x-signature-256",
                deliveryIdHeader: "x-delivery-id",
                // A route can have no header for the name of the event.
                ...(name === "shop" ? { eventHeader: "x-event" } : {}),
                receive: async (delivery) => {
                  taken.push(delivery)
                  return { kind: "ignored" }
                },
              },
        log: () => undefined,
      },
      {
        agentId,
        headers: new Headers({
          "x-signature-256": signBody(key, body),
          "x-delivery-id": "d-1",
          "x-event": "pushed",
        }),
        body,
        receivedAt,
      },
    )

  const unauthorized = { kind: "rejected", reason: "unauthorized" }
  expect(await send("shop", "wrong-secret")).toMatchObject(unauthorized)
  // A route with no secret, and a route with no receiver.
  expect(await send("open", "shop-secret")).toMatchObject(unauthorized)
  expect(await send("closed", "closed-secret")).toMatchObject(unauthorized)
  expect(taken).toEqual([])

  expect(await send("shop", "shop-secret")).toEqual({ kind: "ignored" })
  expect(taken).toEqual([
    { deliveryId: "d-1", event: "pushed", body: { count: 2 }, receivedAt },
  ])
  expect(await send("plain", "plain-secret")).toEqual({ kind: "ignored" })
  expect(taken[1]?.event).toBeNull()
})

test("a delivery that the sender repeats starts a second run", async () => {
  const outcomes = await Promise.all([once("repeated"), once("repeated")])
  // The one that lost sees a claim with no run yet, or the run.
  const kinds = outcomes.map((outcome) => outcome.kind)
  expect(kinds.filter((kind) => kind === "started")).toHaveLength(1)

  const first = outcomes.find((outcome) => outcome.kind === "started")
  const repeat = await once("repeated")
  expect(repeat).toMatchObject({ kind: "repeat", run: { id: first?.run.id } })
  expect(await runsOf("repeated")).toBe(1)

  // The same id at another route is a new delivery.
  expect((await once("other")).kind).toBe("started")
})

test("a delivery whose start failed is lost when the sender tries again", async () => {
  const stopping = () => Promise.reject(new Error("The service is stopping."))
  await expect(once("retried", { start: stopping })).rejects.toThrow("stopping")
  expect((await once("retried")).kind).toBe("started")
  expect(await runsOf("retried")).toBe(1)
})

test("a delivery whose run id was not stored starts a second run", async () => {
  const failing = hookedDb(db, (text) => {
    if (/^update "webhook_deliveries"/i.test(text)) {
      throw new Error("The database dropped the write.")
    }
  })
  const logged: string[] = []
  const first = await once("unwritten", {
    db: failing,
    log: (line) => logged.push(line),
  })
  expect(first.kind).toBe("started")
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain("delivery id was not stored")

  // The claim is old and has no run id, so the next request takes it over.
  await db.query(
    "UPDATE webhook_deliveries SET claimed_at = now() - interval '1 hour' WHERE agent_id = 'unwritten'",
  )
  const second = await once("unwritten")
  expect(second.kind).toBe("repeat")
  if (first.kind === "started" && second.kind === "repeat") {
    expect(second.run.id).toBe(first.run.id)
  }
  expect(await runsOf("unwritten")).toBe(1)
})

test("a signed delivery with no id or no JSON starts a run, and its id writes a line of its own to the log", async () => {
  const logged: string[] = []
  const send = (text: string, deliveryId: string | null) => {
    const body = new TextEncoder().encode(text)
    const headers = new Headers({
      "x-signature-256": signBody("broken-secret", body),
    })
    if (deliveryId !== null) headers.set("x-delivery-id", deliveryId)
    return receiveHooks(
      {
        db,
        webhookSecrets: { broken: "broken-secret" },
        log: (line) => logged.push(line),
      },
      { agentId: "broken", headers, body, receivedAt: new Date() },
    )
  }
  expect(await send("{}", null)).toMatchObject({
    kind: "rejected",
    reason: "bad_delivery_id",
  })
  expect(await send("{", "d-2, outcome started. Delivery: agent x")).toEqual({
    kind: "rejected",
    reason: "bad_json",
    message: "The body is not valid JSON.",
  })
  expect(await runsOf("broken")).toBe(0)
  expect(logged).toEqual([
    "Delivery: agent broken, id (not shown), outcome rejected.",
    "Delivery: agent broken, id (not shown), outcome rejected.",
  ])
})
