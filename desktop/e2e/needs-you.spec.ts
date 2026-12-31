// The hidden Electron check of the "Needs you" filter and the tail streams
// (desktop shell spec 5.10, issue 07), on the fake runner. Value score: 85.
// The way from a row to its approval is the main job of the app, and the cap
// of the streams keeps the list stream and the commands alive: a sixth
// stream blocks them in a browser over HTTP/1.1, with no sign in the window.
//
// The fake runner logs each open and close of a thread stream. A tail
// stream sends `tail=0`; the stream of a thread page sends none.

import { type ThreadSummary } from "@jrnxf/tiller/chat/protocol"
import { expect, test, type Page } from "@playwright/test"

import {
  approvalLog,
  fakeSummary,
  startFakeRunner,
  type FakeEntry,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

const NOW = Date.now()
const MINUTE = 60_000

/** A thread of the fake runner, with its own id from `n`. */
function thread(n: number, more: Partial<ThreadSummary>): ThreadSummary {
  return fakeSummary({
    id: `00000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`,
    ...more,
  })
}

// 8 threads that wait, the newest first. 40 idle threads sit between the
// seventh and the eighth: more than one window holds, so the oldest one is
// never in view with the others.
const waiting = Array.from({ length: 8 }, (_, n) =>
  thread(n, {
    title: `Waits ${n}`,
    state: "waiting",
    needsYou: true,
    lastAt: NOW - (n < 7 ? n + 1 : 60) * MINUTE,
  }),
)
const idle = Array.from({ length: 40 }, (_, n) =>
  thread(20 + n, {
    title: `Idle ${n}`,
    state: "idle",
    lastAt: NOW - (10 + n) * MINUTE,
  }),
)
// A failed turn: the runner sets `failed`, and so does the fake.
const failed = thread(90, {
  title: "The failed one",
  state: "failed",
  lastAt: NOW - 30_000,
})
/** The id of the thread that waits, number `n`. */
const waits = (n: number): string => thread(n, {}).id
const [w0, w1, w4, w7] = [waits(0), waits(1), waits(4), waits(7)]

const sorted = (ids: readonly string[]) => [...ids].toSorted()

/** The threads with an open tail stream, sorted. */
const tails = () => sorted(runner.openStreams("tail"))

/** The commands that reached the runner, as their bodies. */
function commands(): { thread: string; body: Record<string, unknown> }[] {
  return runner.requests.flatMap((request) => {
    const match = /^\/v1\/threads\/([^/]+)\/commands$/.exec(request.path)
    if (request.method !== "POST" || match === null) return []
    return [
      {
        thread: match[1] ?? "",
        body: JSON.parse(request.body) as Record<string, unknown>,
      },
    ]
  })
}

/** The row of a thread in the sidebar. */
function row(id: string) {
  return page.locator('[data-slot="thread-row"]').filter({
    has: page.locator(`[data-slot="thin-row"][data-thread="${id}"]`),
  })
}

const needsYou = () => page.locator('[data-slot="needs-you-row"]')

/** The ⌘⌥A of the filter: Ctrl+Alt+A off the Mac. */
const FILTER_KEY = "ControlOrMeta+Alt+KeyA"

/**
 * Each test has its own runner and app, so it passes alone (`-g`) and in
 * any order. `tailRead: false` is a runner with no tail read.
 */
async function start(options: { tailRead?: boolean } = {}) {
  const logs: Record<string, FakeEntry[]> = {}
  for (const summary of waiting) {
    logs[summary.id] = approvalLog(summary, `approval-${summary.title}`)
  }
  runner = await startFakeRunner({
    script: true,
    threads: [failed, ...waiting, ...idle],
    logs,
    ...options,
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
  await expect(row(w0)).toHaveCount(1, { timeout: 10_000 })
}

test.afterEach(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("5 tail streams follow the rows in view, and a failed thread gets none", async () => {
  await start()
  await expect.poll(tails).toEqual(sorted(waiting.slice(0, 5).map((t) => t.id)))

  // A scroll to the oldest row opens its stream and closes one out of view.
  // The list draws only the rows near the view, so the wheel brings it in.
  await row(w0).hover()
  await page.mouse.wheel(0, 10_000)
  await expect(row(w7)).toBeInViewport()
  await expect
    .poll(tails)
    .toEqual(sorted([...waiting.slice(0, 4).map((t) => t.id), w7]))
  expect(
    runner.threadStreams.some(
      (stream) => stream.thread === w4 && stream.event === "close",
    ),
  ).toBe(true)
  expect(
    runner.threadStreams.filter((stream) => stream.thread === failed.id),
  ).toEqual([])
})

test("an open thread takes one place: 4 tail streams and its own", async () => {
  await start()
  await page.goto(`app://app/threads/${w1}`)
  await expect.poll(() => runner.openStreams("page")).toEqual([w1])
  await expect
    .poll(tails)
    .toEqual(sorted([w0, ...waiting.slice(2, 5).map((t) => t.id)]))
})

test("a row retries a second failure of its thread", async () => {
  await start()
  await page.keyboard.press("ControlOrMeta+Shift+L")
  // A retry that fails again: Retry is on for the new failure.
  const failedBand = row(failed.id).locator('[data-slot="band-side"]')
  const retry = failedBand.getByRole("button", { name: "Retry" })
  await retry.click()
  await expect(
    failedBand.locator('[data-slot="owner-receipt"][data-state="accepted"]'),
  ).toBeVisible()
  await expect(retry).toBeDisabled()
  runner.write({ ...failed, seq: failed.seq + 1, lastAt: Date.now() })
  await expect(retry).toBeEnabled()
  await expect(failedBand.locator('[data-slot="owner-receipt"]')).toHaveCount(0)
})

// Bug: a list approved a command that it did not show. No row has Approve or
// Deny, and Open leads to the card with the command.
test("Open in the filter leads to the approval, and its row leaves after the answer", async () => {
  await start()
  await page.keyboard.press(FILTER_KEY)
  await expect(needsYou()).toHaveAttribute("aria-pressed", "true")
  await expect(row(w0)).toContainText("Wants to run pr.open")
  const buttons = row(w0).locator('[data-slot="owner-actions"] button')
  await expect(buttons).toHaveText(["Open"])
  await buttons.click()

  await expect(page).toHaveURL(`app://app/threads/${w0}`)
  const card = page.locator('[data-slot="approval-card"]')
  await expect(card).toBeInViewport()
  expect(commands()).toEqual([])

  // The card takes a click once it stood for half a second. A hidden window on
  // a slow machine draws few frames, so one click can take some seconds.
  await expect(async () => {
    if (commands().length === 0)
      await card
        .getByRole("button", { name: "Approve" })
        .click({ timeout: 10_000 })
    await expect.poll(() => commands().length, { timeout: 1000 }).toBe(1)
  }).toPass()
  expect(commands()[0]).toMatchObject({
    thread: w0,
    body: {
      type: "approval.answer",
      approval: "approval-Waits 0",
      answer: "approve",
    },
  })
  // The thread runs again: its row leaves the filter.
  await expect(row(w0)).toHaveCount(0)
})

test("a failed thread shows Retry in the filter, and a click retries once", async () => {
  await start()
  await page.keyboard.press(FILTER_KEY)
  const retry = row(failed.id).getByRole("button", { name: "Retry" })
  await expect(retry).toBeVisible()
  await expect(row(failed.id)).toContainText("The run failed")
  await retry.click()
  await expect
    .poll(() => commands().filter((c) => c.body.type === "turn.retry"))
    .toEqual([
      {
        thread: failed.id,
        body: expect.objectContaining({ type: "turn.retry" }),
      },
    ])
  // No row offers a gap button with a real source.
  await expect(
    page.getByRole("button", { name: /^Merge|^Ask to fix/ }),
  ).toHaveCount(0)

  await page.keyboard.press("Escape")
  await expect(needsYou()).toHaveAttribute("aria-pressed", "false")
})

test("a runner with no tail read gets one read with no cursor for each tail", async () => {
  await start({ tailRead: false })
  await expect.poll(tails, { timeout: 15_000 }).toHaveLength(5)
  const reads = runner.requests
    .filter((request) => /^\/v1\/threads\/[^/]+\/events/.test(request.path))
    .filter((request) => request.path.includes("tail=0"))
  for (const read of reads) {
    expect(read.path).not.toContain("after=")
    expect(read.headers["last-event-id"]).toBeUndefined()
  }
  // Each thread that waits reads once: the whole log gives its card.
  const threads = reads.map((read) => read.path.split("/")[3])
  expect(new Set(threads).size).toBe(threads.length)
  await page.keyboard.press(FILTER_KEY)
  await expect(
    row(waits(2)).locator('[data-slot="owner-line"]'),
  ).toHaveAttribute("data-case", "approval")
})
