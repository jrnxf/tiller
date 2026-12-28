// A queue API server on the test machine: the pull and acknowledge calls of
// the Cloudflare Queues HTTP pull consumer, with the facts of the docs that
// the puller relies on (M2 spec 2.2, short polling and lease):
//
// - A pull is short polling: it answers at once, with no message when none is
//   visible. `batch_size` defaults to 5, `visibility_timeout_ms` to 30 s.
// - A pulled message is leased until the visibility timeout. A message that is
//   not acknowledged by then comes again, with `attempts` one higher.
// - An acknowledge call takes `acks` and `retries`. A retry can carry
//   `delay_seconds`. An old lease is still accepted (the docs: "Queues aims to
//   be permissive when it comes to lease IDs").
// - A message whose `attempts` reached `max_retries` (default 3) is not given
//   again: the queue deletes it. The test reads that as `dropped`.
// - At least once delivery: `send` with `copies` puts the same body in the
//   queue more than one time, as a message that comes two times.
//
// https://developers.cloudflare.com/queues/configuration/pull-consumers/
// https://developers.cloudflare.com/api/resources/queues/subresources/messages/methods/pull/
// https://developers.cloudflare.com/api/resources/queues/subresources/messages/methods/ack/
//
// Time is the time of a `TestClock`, shared with the puller, so a test runs
// minutes of queue time with no wait.

import { randomUUID } from "node:crypto"

import type { RelayClock } from "@/platform/triggers/relay"
import type { RelayMessage } from "@/relay/src/index"

/** A clock that moves only when the test moves it. */
export type TestClock = RelayClock & {
  /** Resolves when the code under test sleeps. */
  sleeping(): Promise<void>
  /** Moves the time to the end of the next sleep, and ends that sleep. */
  wake(): void
  /** Moves the time by `ms`, and ends each sleep that is due by then. */
  advance(ms: number): void
}

export function createTestClock(start = Date.UTC(2026, 10, 30, 12)): TestClock {
  let now = start
  const timers: { due: number; done: () => void }[] = []
  let waiters: (() => void)[] = []
  const fire = () => {
    timers.sort((a, b) => a.due - b.due)
    while (timers.length > 0 && (timers[0]?.due ?? Infinity) <= now) {
      timers.shift()?.done()
    }
  }
  return {
    now: () => now,
    sleep(ms, signal) {
      return new Promise<void>((resolve) => {
        if (signal.aborted) return resolve()
        const timer = {
          due: now + ms,
          done: () => {
            signal.removeEventListener("abort", abort)
            resolve()
          },
        }
        const abort = () => {
          const index = timers.indexOf(timer)
          if (index >= 0) timers.splice(index, 1)
          resolve()
        }
        signal.addEventListener("abort", abort, { once: true })
        timers.push(timer)
        const ready = waiters
        waiters = []
        for (const waiter of ready) waiter()
      })
    },
    sleeping() {
      if (timers.length > 0) return Promise.resolve()
      return new Promise((resolve) => waiters.push(resolve))
    },
    wake() {
      timers.sort((a, b) => a.due - b.due)
      const next = timers[0]
      if (next === undefined) throw new Error("Nothing sleeps.")
      now = Math.max(now, next.due)
      fire()
    },
    advance(ms) {
      now += ms
      fire()
    },
  }
}

type Stored = {
  id: string
  body: string
  contentType: "json" | "text"
  timestampMs: number
  attempts: number
  visibleAt: number
  acked: boolean
  dropped: boolean
}

export type QueueMessageView = Readonly<
  Pick<Stored, "id" | "attempts" | "acked" | "dropped">
>

export type FakeQueue = {
  /** The API base, in the place of https://api.cloudflare.com/client/v4. */
  readonly apiBase: string
  readonly relay: {
    accountId: string
    queueId: string
    queueToken: string
    pollSeconds: number
  }
  /**
   * Puts a relay message in the queue. `form` is how the pull gives its body:
   * base64 of the JSON (the docs) or the JSON text (the sample response).
   */
  sendRelay(
    message: RelayMessage,
    options?: { form?: "base64" | "text"; copies?: number },
  ): string[]
  /** Puts a raw message body in the queue, as the pull gives it. */
  sendRaw(body: string): string
  /** From now on, refuses each pull (or each ack) with this status. */
  refusePulls(status: number | null): void
  refuseAcks(status: number | null): void
  messages(): QueueMessageView[]
  /** The pulls that the server answered with messages or with none. */
  readonly pulls: { at: number; batchSize: number; visibilityMs: number }[]
  /** Each retry the server took, with its delay. */
  readonly retries: { id: string; delaySeconds: number }[]
  stop(): Promise<void>
}

const prefix = "/client/v4/accounts/"

function cloudflareError(status: number, code: number, message: string) {
  return Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  )
}

export function startFakeQueue(options: {
  clock: Pick<RelayClock, "now">
  maxRetries?: number
  pollSeconds?: number
}): FakeQueue {
  const { clock } = options
  const maxRetries = options.maxRetries ?? 3
  const accountId = "0123456789abcdef0123456789abcdef"
  const queueId = "fedcba9876543210fedcba9876543210"
  const queueToken = `test-queue-token-${randomUUID()}`
  const stored: Stored[] = []
  const leases = new Map<string, Stored>()
  const pulls: FakeQueue["pulls"] = []
  const retries: FakeQueue["retries"] = []
  let refusePull: number | null = null
  let refuseAck: number | null = null

  // A message that was given `maxRetries` times and is not acknowledged is
  // deleted at the end of its lease.
  const dropSpent = () => {
    for (const message of stored) {
      if (
        !message.acked &&
        !message.dropped &&
        message.attempts >= maxRetries &&
        message.visibleAt <= clock.now()
      ) {
        message.dropped = true
      }
    }
  }

  const pull = async (request: Request) => {
    if (refusePull !== null) {
      return cloudflareError(refusePull, 10000, "Authentication error")
    }
    const input = (await request.json().catch(() => null)) as {
      batch_size?: number
      visibility_timeout_ms?: number
    } | null
    if (input === null) return cloudflareError(400, 10001, "Bad request body")
    const batchSize = input.batch_size ?? 5
    const visibilityMs = input.visibility_timeout_ms ?? 30_000
    if (batchSize < 1 || batchSize > 100 || visibilityMs > 12 * 3_600_000) {
      return cloudflareError(400, 10001, "Bad pull settings")
    }
    pulls.push({ at: clock.now(), batchSize, visibilityMs })
    dropSpent()
    const now = clock.now()
    const ready = stored
      .filter((m) => !m.acked && !m.dropped && m.visibleAt <= now)
      .toSorted((a, b) => a.visibleAt - b.visibleAt)
      .slice(0, batchSize)
    const messages = ready.map((message) => {
      message.attempts += 1
      message.visibleAt = now + visibilityMs
      const leaseId = `lease-${randomUUID()}`
      leases.set(leaseId, message)
      return {
        body: message.body,
        id: message.id,
        timestamp_ms: message.timestampMs,
        attempts: message.attempts,
        metadata: {
          "CF-sourceMessageSource": "worker",
          "CF-Content-Type": message.contentType,
        },
        lease_id: leaseId,
      }
    })
    const backlog = stored.filter((m) => !m.acked && !m.dropped).length
    return Response.json({
      success: true,
      errors: [],
      messages: [],
      result: { message_backlog_count: backlog, messages },
    })
  }

  const ack = async (request: Request) => {
    if (refuseAck !== null) {
      return cloudflareError(refuseAck, 10000, "Authentication error")
    }
    const input = (await request.json().catch(() => null)) as {
      acks?: { lease_id?: string }[]
      retries?: { lease_id?: string; delay_seconds?: number }[]
    } | null
    if (input === null) return cloudflareError(400, 10001, "Bad request body")
    const warnings: Record<string, string> = {}
    let ackCount = 0
    let retryCount = 0
    for (const item of input.acks ?? []) {
      const message = leases.get(item.lease_id ?? "")
      if (message === undefined) {
        warnings[item.lease_id ?? ""] = "unknown lease"
        continue
      }
      message.acked = true
      ackCount += 1
    }
    for (const item of input.retries ?? []) {
      const message = leases.get(item.lease_id ?? "")
      if (message === undefined) {
        warnings[item.lease_id ?? ""] = "unknown lease"
        continue
      }
      const delaySeconds = item.delay_seconds ?? 0
      retries.push({ id: message.id, delaySeconds })
      message.visibleAt = clock.now() + delaySeconds * 1000
      retryCount += 1
    }
    return Response.json({
      success: true,
      errors: [],
      messages: [],
      result: { ackCount, retryCount, warnings },
    })
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const base = `${prefix}${accountId}/queues/${queueId}/messages/`
      if (request.method !== "POST" || !pathname.startsWith(base)) {
        return cloudflareError(404, 7003, "No route for the URI")
      }
      if (request.headers.get("authorization") !== `Bearer ${queueToken}`) {
        return cloudflareError(403, 10000, "Authentication error")
      }
      const action = pathname.slice(base.length)
      if (action === "pull") return pull(request)
      if (action === "ack") return ack(request)
      return cloudflareError(404, 7003, "No route for the URI")
    },
  })

  const put = (body: string, contentType: Stored["contentType"]) => {
    const message: Stored = {
      id: randomUUID().replaceAll("-", ""),
      body,
      contentType,
      timestampMs: clock.now(),
      attempts: 0,
      visibleAt: clock.now(),
      acked: false,
      dropped: false,
    }
    stored.push(message)
    return message.id
  }

  return {
    apiBase: `http://127.0.0.1:${server.port}/client/v4`,
    relay: {
      accountId,
      queueId,
      queueToken,
      pollSeconds: options.pollSeconds ?? 10,
    },
    sendRelay(message, sendOptions = {}) {
      const text = JSON.stringify(message)
      const form = sendOptions.form ?? "base64"
      const body =
        form === "base64" ? Buffer.from(text).toString("base64") : text
      return Array.from({ length: sendOptions.copies ?? 1 }, () =>
        put(body, form === "base64" ? "json" : "text"),
      )
    },
    sendRaw: (body) => put(body, "text"),
    refusePulls(status) {
      refusePull = status
    },
    refuseAcks(status) {
      refuseAck = status
    },
    messages() {
      dropSpent()
      return stored.map(({ id, attempts, acked, dropped }) => ({
        id,
        attempts,
        acked,
        dropped,
      }))
    },
    pulls,
    retries,
    stop: () => server.stop(true),
  }
}
