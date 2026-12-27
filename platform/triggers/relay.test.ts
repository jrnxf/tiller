// The puller (M2 spec 5.2, 8) against the queue API server of
// tests/support/fake-queue.ts, with the real receive steps on Postgres and the
// fake runner. The queue and the puller share a test clock, so 15 minutes of
// queue time take no wall time. Each test waits for the puller to sleep, which
// is the end of a pull, its messages and its acknowledge call.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHmac, randomUUID } from "node:crypto"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { claimDelivery, deliveryClaimExpiryMs } from "../db/triggers"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  refusedNoticeMs,
  startRelayPuller,
  type RelayDelivery,
  type RelayPuller,
} from "./relay"
import { receiveForAgents } from "./webhook-agents"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import selectAgent from "@/tests/fixtures/agents/select-agent/agent"
import webhookAgent from "@/tests/fixtures/agents/webhook-agent/agent"
import {
  createTestClock,
  startFakeQueue,
  type FakeQueue,
  type TestClock,
} from "@/tests/support/fake-queue"
import { hookedDb } from "@/tests/support/faulty-db"

import type { Notification } from "../notify/channel"
import type { Registry } from "../registry"
import type { Agent } from "@/platform/define"
import type { RelayMessage } from "@/relay/src/index"

const agents: Agent[] = [webhookAgent, selectAgent]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}
const secrets: Record<string, string> = {
  "webhook-agent": "relay-test-secret",
  "select-agent": "relay-select-secret",
}

let postgres: TestPostgres
let db: Db
let executor: Executor

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

/** A message as the relay writes it: signed with the secret of the agent. */
function relayMessage(
  options: {
    agentId?: string
    body?: string
    delivery?: string
    event?: string
    key?: string
    headers?: Record<string, string>
  } = {},
): RelayMessage {
  const agentId = options.agentId ?? "webhook-agent"
  const body = options.body ?? JSON.stringify({ event: "pushed" })
  const signature = createHmac("sha256", options.key ?? secrets[agentId] ?? "")
    .update(body)
    .digest("hex")
  return {
    agentId,
    receivedAt: "2026-11-30T12:00:00.000Z",
    headers: {
      "content-type": "application/json",
      "x-signature-256": `sha256=${signature}`,
      "x-delivery-id": options.delivery ?? randomUUID(),
      ...(options.event === undefined
        ? {}
        : { "x-github-event": options.event }),
      ...options.headers,
    },
    body: Buffer.from(body).toString("base64"),
  }
}

async function runsOf(deliveryId: string): Promise<number> {
  const rows = await db.query<{ n: string }>(
    "SELECT count(*) AS n FROM runs WHERE trigger_detail->>'deliveryId' = $1",
    [deliveryId],
  )
  return Number(rows[0]?.n)
}

type Harness = {
  queue: FakeQueue
  clock: TestClock
  puller: RelayPuller
  log: string[]
  sent: Notification[]
}

const open: Harness[] = []

afterAll(async () => {
  for (const harness of open) await harness.puller.stop()
  for (const queue of new Set(open.map((harness) => harness.queue))) {
    await queue.stop()
  }
})

function realReceive(over: { db?: Db; log?: (line: string) => void } = {}) {
  return (delivery: RelayDelivery) =>
    receiveForAgents(
      {
        registry,
        db: over.db ?? db,
        executor,
        webhookSecrets: secrets,
        log: over.log ?? (() => undefined),
      },
      delivery,
    )
}

function startHarness(
  setup: (queue: FakeQueue) => void,
  over: {
    queue?: FakeQueue
    clock?: TestClock
    receive?: (delivery: RelayDelivery) => ReturnType<typeof receiveForAgents>
    ready?: () => Promise<unknown>
    maxAttempts?: number
  } = {},
): Harness {
  const clock = over.clock ?? createTestClock()
  const queue = over.queue ?? startFakeQueue({ clock })
  setup(queue)
  const log: string[] = []
  const sent: Notification[] = []
  const puller = startRelayPuller({
    relay: queue.relay,
    apiBase: queue.apiBase,
    clock,
    receive: over.receive ?? realReceive({ log: (line) => log.push(line) }),
    ready: over.ready,
    maxAttempts: over.maxAttempts,
    channel: { name: "test", send: async (note) => void sent.push(note) },
    log: (line) => log.push(line),
  })
  const harness = { queue, clock, puller, log, sent }
  open.push(harness)
  return harness
}

/** Wakes the puller until `done` holds. The puller sleeps between turns. */
async function wakeUntil(
  harness: Harness,
  done: () => boolean | Promise<boolean>,
  turns = 200,
): Promise<void> {
  for (let turn = 0; turn < turns; turn++) {
    await harness.clock.sleeping()
    if (await done()) return
    harness.clock.wake()
  }
  throw new Error(`The puller did not reach the state in ${turns} turns.`)
}

describe("the puller", () => {
  test("each outcome gets its action: a busy delivery comes again after the claim expiry, the others are acknowledged", async () => {
    // Bug: a busy delivery is acknowledged and its event is lost, or a
    // rejected message is left in the queue and comes again for ever.
    // Bug: GitHub shows a delivery as sent, and no log line on the host says
    // what became of it (M2 spec, risk W2).
    const marker = "a-field-that-no-log-may-hold"
    const started = relayMessage()
    const ignored = relayMessage({
      agentId: "select-agent",
      event: "push",
      body: JSON.stringify({ action: "completed" }),
    })
    const wrongKey = relayMessage({
      key: "a-wrong-secret",
      body: JSON.stringify({ event: marker }),
    })
    const busyId = `held-${randomUUID()}`
    await claimDelivery(db, "webhook-agent", busyId)
    const ids: Record<string, string[]> = {}
    const harness = startHarness((queue) => {
      ids.started = queue.sendRelay(started)
      ids.repeat = queue.sendRelay(started)
      ids.ignored = queue.sendRelay(ignored)
      ids.rejected = [
        ...queue.sendRelay(wrongKey),
        queue.sendRaw("not a relay message"),
        // `new Headers()` throws on a value with a line break.
        ...queue.sendRelay(
          relayMessage({ headers: { "x-github-event": "a\nb" } }),
        ),
      ]
      ids.busy = queue.sendRelay(relayMessage({ delivery: busyId }))
    })

    await harness.clock.sleeping()

    const messages = harness.queue.messages()
    const acked = (id: string) => messages.find((m) => m.id === id)?.acked
    for (const id of [
      ...ids.started!,
      ...ids.repeat!,
      ...ids.ignored!,
      ...ids.rejected!,
    ]) {
      expect(acked(id)).toBe(true)
    }
    expect(acked(ids.busy![0]!)).toBe(false)
    expect(harness.queue.retries.map((retry) => retry.id)).toEqual([
      ids.busy![0]!,
    ])
    expect(harness.queue.retries[0]?.delaySeconds).toBeGreaterThan(
      deliveryClaimExpiryMs / 1000,
    )
    expect(await runsOf(started.headers["x-delivery-id"]!)).toBe(1)
    // One log line for each rejected message, with its reason and no body.
    const rejectedLines = harness.log.filter((line) =>
      line.includes("was rejected"),
    )
    expect(rejectedLines).toHaveLength(3)
    expect(rejectedLines.some((line) => line.includes("unauthorized"))).toBe(
      true,
    )
    // One line for each delivery that reached the receive steps: the agent,
    // the delivery id and the outcome.
    const lines = (...parts: string[]) =>
      harness.log.filter((line) => parts.every((part) => line.includes(part)))
    const idOf = (message: typeof started) => message.headers["x-delivery-id"]!
    expect(lines("webhook-agent", idOf(started), "started")).toHaveLength(1)
    expect(lines("webhook-agent", idOf(started), "repeat")).toHaveLength(1)
    expect(lines("select-agent", idOf(ignored), "ignored")).toHaveLength(1)
    expect(lines("webhook-agent", idOf(wrongKey), "rejected")).toHaveLength(1)
    expect(lines("webhook-agent", busyId, "busy")).toHaveLength(1)
    // No body and no signature.
    expect(harness.log.join("\n")).not.toContain(marker)
    expect(harness.log.join("\n")).not.toContain("sha256=")
    const state = harness.puller.state()
    expect(state.status === "on" && state.lastHour).toEqual({
      started: 1,
      repeat: 1,
      ignored: 1,
      rejected: 3,
      busy: 1,
      error: 0,
    })
  })

  test("a message body as base64 and as plain JSON text both start a run", async () => {
    // Bug: the queue API gives the body in the other form of its docs, and
    // the puller rejects every event.
    const asBase64 = relayMessage()
    const asText = relayMessage()
    const harness = startHarness((queue) => {
      queue.sendRelay(asBase64, { form: "base64" })
      queue.sendRelay(asText, { form: "text" })
    })

    await harness.clock.sleeping()

    expect(await runsOf(asBase64.headers["x-delivery-id"]!)).toBe(1)
    expect(await runsOf(asText.headers["x-delivery-id"]!)).toBe(1)
    expect(harness.queue.messages().every((m) => m.acked)).toBe(true)
  })

  test("a message that comes again after a lost acknowledge starts no second run", async () => {
    // Bug: the queue gives a message two times (criterion 54), and the
    // second copy starts a second run.
    const message = relayMessage()
    const harness = startHarness((queue) => {
      queue.sendRelay(message)
      queue.refuseAcks(500)
    })
    await harness.clock.sleeping()
    harness.queue.refuseAcks(null)

    await wakeUntil(harness, () => harness.queue.messages()[0]?.acked === true)

    expect(harness.queue.messages()[0]?.attempts).toBe(2)
    expect(await runsOf(message.headers["x-delivery-id"]!)).toBe(1)
  })

  test("a delivery with a stuck claim starts its run when it comes again", async () => {
    // Bug: a crash after the claim leaves a claim with no run. The busy
    // retries come before the claim ends, use up the attempts, and the queue
    // deletes the delivery.
    const message = relayMessage()
    const deliveryId = message.headers["x-delivery-id"]!
    const clock = createTestClock()
    await claimDelivery(db, "webhook-agent", deliveryId)
    const claimedAt = clock.now()
    const receive = realReceive()
    const harness = startHarness((queue) => queue.sendRelay(message), {
      clock,
      receive: async (delivery) => {
        // The database keeps its own time. The claim gets the age that it has
        // on the clock of the queue.
        await db.query(
          `UPDATE webhook_deliveries
           SET claimed_at = now() - make_interval(secs => $2)
           WHERE delivery_id = $1 AND run_id IS NULL`,
          [deliveryId, (clock.now() - claimedAt) / 1000],
        )
        return receive(delivery)
      },
    })

    await wakeUntil(harness, () => {
      const [view] = harness.queue.messages()
      return view!.acked || view!.dropped
    })

    expect(harness.queue.messages()[0]).toMatchObject({
      acked: true,
      dropped: false,
      attempts: 2,
    })
    expect(await runsOf(deliveryId)).toBe(1)
  })

  test("a stop in the middle of a batch ends the batch and leaves the rest in the queue", async () => {
    // Bug: a stop of the service loses a message, or starts its run two
    // times at the next start (criterion 56).
    const messages = Array.from({ length: 12 }, () => relayMessage())
    const clock = createTestClock()
    const queue = startFakeQueue({ clock })
    for (const message of messages) queue.sendRelay(message)
    let calls = 0
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    let reached = () => {}
    const atSecond = new Promise<void>((resolve) => (reached = resolve))
    const receive = realReceive()
    const first = startHarness(() => {}, {
      queue,
      clock,
      receive: async (delivery) => {
        calls += 1
        if (calls === 2) {
          reached()
          await gate
        }
        return receive(delivery)
      },
    })

    await atSecond
    const stopped = first.puller.stop()
    release()
    await stopped

    // The batch of 10 ended and was acknowledged. The other 2 wait.
    expect(queue.pulls).toHaveLength(1)
    const view = queue.messages()
    expect(view.filter((m) => m.acked)).toHaveLength(10)
    expect(view.filter((m) => m.attempts === 0)).toHaveLength(2)

    // The next start takes the rest.
    const second = startHarness(() => {}, { queue, clock })
    await second.clock.sleeping()
    expect(queue.messages().every((m) => m.acked)).toBe(true)
    for (const message of messages) {
      expect(await runsOf(message.headers["x-delivery-id"]!)).toBe(1)
    }
  })

  test("a database that is down for 10 minutes loses no message and uses 3 attempts or fewer", async () => {
    // Bug: the puller pulls on through an outage, each pull uses an attempt,
    // and the queue deletes the message (criterion 57).
    let down = true
    const flaky = hookedDb(db, () => {
      if (down) throw new Error("connect ECONNREFUSED 192.0.2.10:5432")
    })
    const messages = Array.from({ length: 3 }, () => relayMessage())
    const harness = startHarness(
      (queue) => {
        for (const message of messages) queue.sendRelay(message)
      },
      {
        receive: realReceive({ db: flaky }),
        ready: () => flaky.query("SELECT 1"),
      },
    )
    const start = harness.clock.now()

    await wakeUntil(harness, () => harness.clock.now() - start >= 10 * 60_000)
    const during = harness.puller.state()
    expect(during.status === "on" && during.lastHour.error).toBe(3)
    down = false
    await wakeUntil(harness, () =>
      harness.queue.messages().every((m) => m.acked),
    )

    for (const message of harness.queue.messages()) {
      expect(message.dropped).toBe(false)
      expect(message.attempts).toBeLessThanOrEqual(3)
    }
    for (const message of messages) {
      expect(await runsOf(message.headers["x-delivery-id"]!)).toBe(1)
    }
  })

  test("messages that always throw do not hold back the other deliveries while the service is ready", async () => {
    // Bug: an error that is no outage doubles the back-off at each batch, and
    // one bad message holds back all other deliveries for minutes.
    const good = relayMessage()
    const receive = realReceive()
    const harness = startHarness(
      (queue) => {
        for (let index = 0; index < 30; index++) {
          queue.sendRelay(relayMessage({ delivery: `poison-${randomUUID()}` }))
        }
        queue.sendRelay(good)
      },
      {
        receive: async (delivery) => {
          if (delivery.headers.get("x-delivery-id")?.startsWith("poison-")) {
            throw new Error("This message cannot be handled.")
          }
          return receive(delivery)
        },
        ready: () => Promise.resolve(),
      },
    )
    const start = harness.clock.now()

    await wakeUntil(
      harness,
      () => harness.queue.messages().at(-1)?.acked === true,
    )

    // Three batches of bad messages, with the first delay after each one.
    expect(harness.clock.now() - start).toBeLessThanOrEqual(30_000)
    expect(await runsOf(good.headers["x-delivery-id"]!)).toBe(1)
  })

  test.each([
    { maxAttempts: undefined, last: 3 },
    { maxAttempts: 5, last: 5 },
  ])(
    "a message that cannot be handled sends one notification on attempt $last",
    async ({ maxAttempts, last }) => {
      // Bug: the queue deletes a message that always throws, and nobody learns
      // that the event is lost.
      const marker = "a-body-value-that-no-notification-may-hold"
      const clock = createTestClock()
      const queue = startFakeQueue({ clock, maxRetries: last + 1 })
      let id = ""
      const harness = startHarness(
        () => {
          id = queue.sendRelay(
            relayMessage({ body: JSON.stringify({ event: marker }) }),
          )[0]!
        },
        {
          clock,
          queue,
          maxAttempts,
          receive: () => Promise.reject(new Error(`Could not read ${marker}`)),
          ready: () => Promise.resolve(),
        },
      )
      const attempts = () => harness.queue.messages()[0]!.attempts

      await wakeUntil(harness, () => {
        if (attempts() < last) expect(harness.sent).toHaveLength(0)
        return attempts() === last
      })
      expect(harness.sent).toHaveLength(1)
      // A queue that gives the message one more time sends no second one.
      await wakeUntil(harness, () => harness.queue.messages()[0]!.dropped)

      expect(harness.sent).toHaveLength(1)
      const note = `${harness.sent[0]?.title} ${harness.sent[0]?.body}`
      expect(note).toContain("webhook-agent")
      expect(note).toContain(id)
      expect(note).not.toContain(marker)
      expect(
        harness.log.some((line) => line.includes(harness.sent[0]!.title)),
      ).toBe(true)
    },
  )

  test("a message that is busy on its last attempt sends one notification", async () => {
    // Bug: a claim that a failed attempt left makes the last attempt busy, the
    // queue deletes the message, and nobody learns that the event is lost.
    const clock = createTestClock()
    const queue = startFakeQueue({ clock, maxRetries: 4 })
    let id = ""
    const harness = startHarness(
      () => {
        id = queue.sendRelay(relayMessage())[0]!
      },
      {
        clock,
        queue,
        receive: () => Promise.resolve({ kind: "busy" }),
        ready: () => Promise.resolve(),
      },
    )
    const attempts = () => harness.queue.messages()[0]!.attempts

    await wakeUntil(harness, () => {
      if (attempts() < 3) expect(harness.sent).toHaveLength(0)
      return attempts() === 3
    })
    expect(harness.sent).toHaveLength(1)
    await wakeUntil(harness, () => harness.queue.messages()[0]!.dropped)

    expect(harness.sent).toHaveLength(1)
    expect(`${harness.sent[0]?.title} ${harness.sent[0]?.body}`).toContain(id)
  })

  test("a pull refused for 15 minutes sends one notification, and one more when it works again", async () => {
    // Bug: a token that ended stops the puller with no sound (the silent
    // puller risk, criterion 58).
    const harness = startHarness((queue) => queue.refusePulls(403))
    const start = harness.clock.now()
    let noticeAt: number | null = null

    await wakeUntil(harness, () => {
      if (noticeAt === null && harness.sent.length > 0) {
        noticeAt = harness.clock.now()
      }
      return harness.clock.now() - start >= 2 * refusedNoticeMs
    })

    expect(harness.sent).toHaveLength(1)
    expect(noticeAt! - start).toBeGreaterThanOrEqual(refusedNoticeMs)
    expect(harness.sent[0]?.body).toContain("CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN")
    const refused = harness.puller.state()
    expect(refused.status === "on" && refused.lastError?.text).toContain("403")
    // The host test (2026-12-04): the pull got 401 for hours and the console
    // did not say so. The card reads this state.
    expect(refused.status === "on" && refused.pull).toEqual({
      state: "failing",
      since: new Date(start).toISOString(),
      httpStatus: 403,
    })

    harness.queue.refusePulls(null)
    await wakeUntil(harness, () => harness.sent.length === 2)
    const works = harness.puller.state()
    expect(works.status === "on" && works.lastGoodPullAt).toBe(
      new Date(harness.clock.now()).toISOString(),
    )
    expect(works.status === "on" && works.pull).toEqual({ state: "working" })

    // The token is in no notification, no log line and no state.
    const token = harness.queue.relay.queueToken
    const seen = JSON.stringify([harness.sent, harness.log, works])
    expect(seen).not.toContain(token)
  })

  test("an acknowledge refused for 15 minutes sends a notice about the acknowledge, and the good pulls still show", async () => {
    // Bug: the pull works and the acknowledge fails. The time of the last good
    // pull stays old, and a "pull refused" notice blames the token.
    const harness = startHarness((queue) => {
      queue.sendRelay(relayMessage())
      queue.refuseAcks(500)
    })
    const start = harness.clock.now()

    // A new message comes in each turn, so empty pulls and pulls with messages
    // both happen.
    let turn = 0
    await wakeUntil(harness, () => {
      if (harness.clock.now() - start >= 2 * refusedNoticeMs) return true
      if (turn++ % 2 === 0) harness.queue.sendRelay(relayMessage())
      return false
    })

    expect(harness.sent).toHaveLength(1)
    expect(harness.sent[0]?.body).toContain("The queue refused the acknowledge")
    expect(harness.sent[0]?.body).not.toContain(
      "CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN",
    )
    const refused = harness.puller.state()
    if (refused.status !== "on") throw new Error(refused.status)
    expect(refused.lastError?.text).toContain(
      "The queue refused the acknowledge",
    )
    expect(refused.lastGoodPullAt).toBe(
      new Date(harness.clock.now()).toISOString(),
    )
    expect(refused.refusedSince).not.toBeNull()
    expect(refused.pull).toEqual({ state: "working" })

    harness.queue.refuseAcks(null)
    await wakeUntil(harness, () => {
      if (harness.sent.length === 2) return true
      harness.queue.sendRelay(relayMessage())
      return false
    })
    expect(harness.sent[1]?.body).toContain("acknowledge")
    const works = harness.puller.state()
    expect(works.status === "on" && works.refusedSince).toBeNull()
  })

  test("10 rejected messages in a row send one notification, and one more when a message is taken again", async () => {
    // Bug: the webhook secret changed on one side only, and every event is
    // rejected with no sound (the secret copies risk).
    const wrong = () => relayMessage({ key: "an-old-secret" })
    const harness = startHarness((queue) => {
      for (let index = 0; index < 9; index++) queue.sendRelay(wrong())
    })
    await harness.clock.sleeping()
    expect(harness.sent).toHaveLength(0)

    harness.queue.sendRelay(wrong())
    await wakeUntil(harness, () => harness.sent.length === 1)
    expect(harness.sent[0]?.body).toContain("WEBHOOK_SECRET_")

    harness.queue.sendRelay(wrong())
    harness.queue.sendRelay(relayMessage())
    await wakeUntil(harness, () => harness.sent.length === 2)
    await harness.clock.sleeping()
    expect(harness.sent).toHaveLength(2)
  })
})
