import {
  type Entry,
  type Log,
  nextBatch,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test, type APIRequestContext } from "@playwright/test"

import { createDb } from "../platform/db/pool"
import { LINE_PATH } from "../platform/hub/line"
import { signIn } from "../tests/support/sign-in"
import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL ?? ""
test.use({
  baseURL,
  storageState: sharedState(),
  viewport: { width: 390, height: 844 },
})

// Value 75: the first reason for the copy (decision 0007, item 7) is that
// the phone reads a Mac thread while the Mac sleeps. Only a page on the real
// hub, with a runner that fills the copy over the real line, proves the
// browser hub source, the copy routes and the phone list together.
//
// The bug: "the phone list shows no thread of the Mac while the Mac sleeps"
// (hub copy issue 06). The row must also show a part that only a gap field
// of the hub gives ("done when" item 5): the runner sends no last result, and
// the hub folds the failed turn from the log, so the row is a Failed card.
test("the phone list shows a thread of a Mac that sleeps", async ({
  page,
  request,
}) => {
  // The line, two polls and the clean-up of the finally: a failure of the
  // card must still show its own error, not the test timeout.
  test.setTimeout(60_000)
  const runner = `mac-${crypto.randomUUID()}`
  const thread = failedThread(runner)
  const db = createDb(process.env.E2E_DATABASE_URL ?? "")
  const credential = await signIn(db, { runner })
  const lineUrl = `${baseURL.replace(/^http/, "ws")}${LINE_PATH}`
  const hello = {
    type: "hello",
    version: PROTOCOL_VERSION,
    runner,
    name: "Studio Mac",
  }
  try {
    const line = await openLine(
      lineUrl,
      credential.authorization,
      hello,
      thread,
    )
    const last = thread.log.entries.length
    await line.next(
      (frame) =>
        frame.type === "ack" &&
        frame.thread === thread.summary.id &&
        frame.seq === last,
    )
    // The Mac sleeps: its line closes, and the hub keeps the copy.
    await line.close()
    await expect
      .poll(async () => (await listed(request, thread.summary.id))?.owner)
      .toMatchObject({ runner, open: false })

    await page.goto("/")
    const card = page.locator(
      `[data-slot="phone-card"][data-thread="${thread.summary.id}"]`,
    )
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute("data-kind", "Failed")
    await expect(card.locator('[data-slot="phone-card-title"]')).toHaveText(
      "Fix the flaky upload test",
    )
  } finally {
    // The service is shared: the Mac wakes and deletes the thread, so the
    // row leaves the lists of the other tests.
    const line = await openLine(lineUrl, credential.authorization, hello)
    line.send({ type: "gone", thread: thread.summary.id })
    await expect
      .poll(async () => await listed(request, thread.summary.id))
      .toBeUndefined()
    await line.close()
    await db.close()
  }
})

// Value 85: the phone reads a thread of a Mac that is off from the copy of
// the hub (decision 0007, item 7, hub copy issue 15). Only a page on the
// real hub, with a copy that a runner filled over the real line, proves the
// route picks the hub source, reads the tail of the copy and a history page
// before it, and says that the Mac is off.
//
// The bug: "a tap on a hub row opens its thread from the copy" fails: the
// page said that no thread has this id.
test("a tap on a hub row opens its thread from the copy", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000)
  const runner = `mac-${crypto.randomUUID()}`
  const thread = failedThread(runner, { earlierTurn: true })
  const db = createDb(process.env.E2E_DATABASE_URL ?? "")
  const credential = await signIn(db, { runner })
  const lineUrl = `${baseURL.replace(/^http/, "ws")}${LINE_PATH}`
  const hello = {
    type: "hello",
    version: PROTOCOL_VERSION,
    runner,
    name: "Studio Mac",
  }
  try {
    const line = await openLine(
      lineUrl,
      credential.authorization,
      hello,
      thread,
    )
    const last = thread.log.entries.length
    await line.next(
      (frame) =>
        frame.type === "ack" &&
        frame.thread === thread.summary.id &&
        frame.seq === last,
    )
    // The Mac goes off: its line closes, and the hub keeps the copy.
    await line.close()
    await expect
      .poll(async () => (await listed(request, thread.summary.id))?.owner)
      .toMatchObject({ runner, open: false })

    await page.goto("/")
    const card = page.locator(
      `[data-slot="phone-card"][data-thread="${thread.summary.id}"]`,
    )
    const path = `/v1/threads/${thread.summary.id}`
    // The view opens on the tail of one turn, and the turn before it comes
    // from a history page. Two short turns fit the screen, so the page loads
    // at once, with no scroll.
    const tail = page.waitForRequest(
      (sent) => new URL(sent.url()).pathname === `${path}/events`,
      { timeout: 15_000 },
    )
    const history = page.waitForResponse(
      (answer) => new URL(answer.url()).pathname === `${path}/history`,
      { timeout: 15_000 },
    )
    await card.locator('[data-slot="phone-card-title"]').click()
    await expect(page).toHaveURL(new RegExp(`/threads/${thread.summary.id}$`))
    const view = page.locator('[data-slot="thread-view"]')
    expect(new URL((await tail).url()).searchParams.get("tail")).toBe("1")
    expect((await history).status()).toBe(200)
    await expect(view.locator('[data-slot="hub-line"]')).toHaveAttribute(
      "data-state",
      "off",
    )
    await expect(view.locator('[data-slot="thread-message"]')).toHaveText([
      "Find the flaky upload test",
      "Fix the flaky upload test",
    ])
  } finally {
    const line = await openLine(lineUrl, credential.authorization, hello)
    line.send({ type: "gone", thread: thread.summary.id })
    await expect
      .poll(async () => await listed(request, thread.summary.id))
      .toBeUndefined()
    await line.close()
    await db.close()
  }
})

/**
 * A thread whose last turn failed. Its summary has no last result, so only
 * the fold of the hub gives the failed result.
 */
function failedThread(
  runner: string,
  options: { earlierTurn?: boolean } = {},
): { log: Log; summary: ThreadSummary } {
  const id = crypto.randomUUID()
  const at = Date.now() - 60_000
  // A turn before the last one, so the tail of one turn leaves a history
  // page before it.
  const earlier: Omit<Entry, "seq">[] = options.earlierTurn
    ? [
        {
          at: at + 500,
          turn: "turn-0",
          event: { type: "user.message", text: "Find the flaky upload test" },
        },
        {
          at: at + 600,
          turn: "turn-0",
          event: resultEvent("success"),
        },
      ]
    : []
  const entries: Entry[] = [
    {
      at,
      event: {
        type: "thread.start",
        runner,
        place: {},
        provider: "claude",
        model: "claude-opus-5-5",
        permissionMode: "default",
      },
    },
    ...earlier,
    {
      at: at + 1000,
      turn: "turn-1",
      event: { type: "user.message", text: "Fix the flaky upload test" },
    },
    {
      at: at + 2000,
      turn: "turn-1",
      event: resultEvent("error"),
    },
  ].map((entry, index) => ({ ...entry, seq: index + 1 }) as Entry)
  return {
    log: { id: `log-${id}`, entries },
    summary: {
      id,
      runner,
      title: "Fix the flaky upload test",
      state: "idle",
      needsYou: false,
      place: {},
      provider: "claude",
      model: "claude-opus-5-5",
      firstAt: at,
      lastAt: at + 2000,
      seq: entries.length,
      archived: false,
      lastResult: null,
    },
  }
}

/** A whole `result` event, as a runner writes it, so the thread view folds it. */
function resultEvent(status: "success" | "error"): Entry["event"] {
  return {
    type: "result",
    status,
    subtype: status === "success" ? "success" : "error_during_execution",
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: null,
    structuredOutput: null,
    errors: [],
  }
}

/** The summary of a thread in the hub list, or undefined. */
async function listed(
  request: APIRequestContext,
  thread: string,
): Promise<ThreadSummary | undefined> {
  const response = await request.get("/v1/threads", {
    headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
  })
  expect(response.status()).toBe(200)
  const body = (await response.json()) as { threads: ThreadSummary[] }
  return body.threads.find((summary) => summary.id === thread)
}

type Frame = Record<string, unknown> & { type?: unknown }

type Line = {
  send(frame: unknown): void
  /** Waits for the first frame from the hub that fits, until a close. */
  next(fits: (frame: Frame) => boolean): Promise<Frame>
  close(): Promise<void>
}

// Bun takes the headers of the upgrade in a second argument, which the DOM
// type of `WebSocket` does not know. The browser tests run under Bun.
const BunSocket = WebSocket as unknown as new (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocket

/**
 * The line of a fake runner (hub copy spec 5.2), as platform/hub/fake-runner
 * speaks it: `hello` on open, the `index` of its thread after `welcome`, and
 * the next batch of the log for each `want` and `ack`.
 */
async function openLine(
  url: string,
  authorization: string,
  hello: Record<string, unknown>,
  thread?: { log: Log; summary: ThreadSummary },
): Promise<Line> {
  const socket = new BunSocket(url, {
    headers: { Authorization: authorization },
  })
  const frames: Frame[] = []
  const waits = new Set<() => void>()
  const send = (frame: unknown) => socket.send(JSON.stringify(frame))
  const batch = (after: number) => {
    if (thread === undefined) return
    const next = nextBatch(thread.summary.id, thread.log, after)
    if (next !== null) send(next)
  }
  socket.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as Frame
    frames.push(frame)
    if (frame.type === "welcome" && thread !== undefined) {
      send({
        type: "index",
        threads: [
          {
            thread: thread.summary.id,
            log: thread.log.id,
            seq: thread.log.entries.at(-1)?.seq ?? 0,
            summary: thread.summary,
          },
        ],
      })
    }
    if (frame.type === "want" || frame.type === "ack") {
      batch(Number(frame.seq))
    }
    if (frame.type === "ping") send({ type: "pong" })
    for (const wake of waits) wake()
  })
  let closeText: string | null = null
  const closed = new Promise<void>((resolve) => {
    socket.addEventListener(
      "close",
      (event) => {
        closeText = `${event.code} ${event.reason}`
        for (const wake of waits) wake()
        resolve()
      },
      { once: true },
    )
  })
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true })
    socket.addEventListener(
      "error",
      () => reject(new Error("The hub refused the line.")),
      { once: true },
    )
  })
  send(hello)
  return {
    send,
    next: (fits) =>
      new Promise((resolve, reject) => {
        const check = () => {
          const frame = frames.find(fits)
          if (frame !== undefined) {
            waits.delete(check)
            resolve(frame)
          } else if (closeText !== null) {
            waits.delete(check)
            reject(new Error(`The hub closed the line: ${closeText}.`))
          }
        }
        waits.add(check)
        check()
      }),
    close: async () => {
      socket.close()
      await closed
    },
  }
}
