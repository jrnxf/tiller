// The hidden Electron check of the phone home list (thread screens spec
// 5.12, issue 09), at 390px on the fake runner. Value score: 80. The way
// to a card away from the Mac is the main job of the phone, and two of its
// parts break with no sign in a unit test: the card that waits for its tail
// stream until it scrolls into view, and the back of the push stack.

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
    id: `00000000-0000-4000-8000-${String(300 + n).padStart(12, "0")}`,
    ...more,
  })
}

// 6 threads with an open approval, the newest first. All 6 cards are in
// view at first, and the cap of 5 tail streams leaves the sixth with none.
// 12 idle threads under them let the list scroll the sixth to the top.
const waiting = Array.from({ length: 6 }, (_, n) =>
  thread(n, {
    title: `Waits ${n}`,
    state: "waiting",
    needsYou: true,
    lastAt: NOW - (n + 1) * MINUTE,
  }),
)
const idle = Array.from({ length: 12 }, (_, n) =>
  thread(40 + n, {
    title: `Idle ${n}`,
    state: "idle",
    lastAt: NOW - (20 + n) * MINUTE,
  }),
)
const running = thread(20, {
  title: "Runs now",
  state: "running",
  lastAt: NOW - 30_000,
})
const [first, sixth] = [waiting[0], waiting[5]]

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

const home = () => page.locator('[data-slot="phone-home"]')
const needsYou = () => page.locator('[data-slot="phone-needs-you"]')
const card = (id: string) =>
  needsYou().locator(`[data-slot="phone-card"][data-thread="${id}"]`)

test.beforeEach(async () => {
  const logs: Record<string, FakeEntry[]> = {}
  for (const summary of waiting) {
    logs[summary.id] = approvalLog(summary, `approval-${summary.title}`)
  }
  runner = await startFakeRunner({
    script: true,
    threads: [running, ...waiting, ...idle],
    logs,
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("app://app/")
  await expect(home()).toBeVisible({ timeout: 10_000 })
})

test.afterEach(async () => {
  await hidden?.close()
  await runner?.stop()
})

// Bug: the phone list approved a command that it did not show.
test("a phone card opens its approval, and leaves Needs you after the answer", async () => {
  if (first === undefined) throw new Error("No thread that waits.")
  // "Needs you" comes first, above the thread that runs.
  const working = page.locator('[data-slot="phone-working"]')
  await expect(working.locator(`[data-thread="${running.id}"]`)).toBeVisible()
  const order = await page
    .locator('[data-slot="phone-needs-you"], [data-slot="phone-working"]')
    .evaluateAll((groups) => groups.map((group) => group.dataset.slot))
  expect(order).toEqual(["phone-needs-you", "phone-working"])

  const buttons = card(first.id).locator('[data-slot="owner-actions"] button')
  await expect(buttons).toHaveText(["Open"])
  await buttons.click()
  await expect(page).toHaveURL(`app://app/threads/${first.id}`)
  const approval = page.locator('[data-slot="approval-card"]')
  await expect(approval).toBeInViewport()
  expect(commands()).toEqual([])

  // The card takes a click once it stood for half a second. A hidden window on
  // a slow machine draws few frames, so one click can take some seconds.
  await expect(async () => {
    if (commands().length === 0)
      await approval
        .getByRole("button", { name: "Approve" })
        .click({ timeout: 10_000 })
    await expect.poll(() => commands().length, { timeout: 1000 }).toBe(1)
  }).toPass()
  expect(commands()[0]).toMatchObject({
    thread: first.id,
    body: {
      type: "approval.answer",
      approval: "approval-Waits 0",
      answer: "approve",
    },
  })
  // The thread runs again, so its card leaves the group.
  await page.getByRole("button", { name: "Back" }).click()
  await expect(card(first.id)).toHaveCount(0)
  await expect(working.locator(`[data-thread="${first.id}"]`)).toBeVisible()
})

test("the sixth card shows its approval after a scroll brings it into view", async () => {
  if (sixth === undefined) throw new Error("No sixth thread that waits.")
  // In view with 5 newer cards, the sixth has no stream, so it does
  // not know what it waits for.
  await expect
    .poll(() => runner.openStreams("tail").length, { timeout: 10_000 })
    .toBe(5)
  expect(runner.openStreams("tail")).not.toContain(sixth.id)
  await expect(card(sixth.id)).toHaveAttribute("data-kind", "Waits")

  // The scroll takes the first cards out of view: the sixth gets a stream.
  await card(sixth.id).evaluate((element) =>
    element.scrollIntoView({ block: "start" }),
  )
  await expect(card(sixth.id)).toHaveAttribute("data-kind", "Approval")
})

test("the back button and the back of the browser both go to the home list", async () => {
  await home().locator(`[data-thread="${running.id}"]`).click()
  await expect(page).toHaveURL(`app://app/threads/${running.id}`)
  await page.getByRole("button", { name: "Back" }).click()
  await expect(home()).toBeVisible()

  await page.locator('[data-slot="phone-compose"]').click()
  await expect(page).toHaveURL("app://app/threads/new")
  await page.goBack()
  await expect(home()).toBeVisible()

  // A screen opened first has no screen before it: back opens the home list.
  await page.goto(`app://app/threads/${running.id}`)
  await page.getByRole("button", { name: "Back" }).click()
  await expect(home()).toBeVisible()
  await expect(page).toHaveURL("app://app/")
  // The home list took the place of the screen: back does not return to it.
  await page.goBack()
  await expect(page).toHaveURL("app://app/")
  await expect(home()).toBeVisible()
})
