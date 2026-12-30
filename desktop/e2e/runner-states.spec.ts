// The hidden Electron check of the runner states (desktop shell spec 5.5,
// issue 03), on the fake runner. Value score: 90. A runner that goes down
// is a daily event (a crash, an update, a restart of the Mac). Before this
// check, an open thread said "No thread has this id." and stayed broken
// until a reload, and the list read the whole set again with no cursor.
//
// The fake runner stops and starts on its socket, as launchd does with the
// real one. The reasons that only issue 15 gives (`stopping`, `removed`)
// come from a fake 503 of the fake runner, in the shape of the bridge.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { expect, test, type Page } from "@playwright/test"

import {
  fakeSummary,
  fromThreadList,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.describe.configure({ mode: "serial" })

const summary = fakeSummary({ title: "Fix the login form", state: "idle" })

/** The list streams of the window that reached the runner. */
function listStreams() {
  return runner.requests.filter(
    (request) =>
      request.path.startsWith("/v1/threads/events") && fromThreadList(request),
  )
}

/** The line or the banner over the list, by its text. */
function runnerState(page: Page) {
  return page.locator('[data-slot="runner-line"], [data-slot="runner-banner"]')
}

test.beforeAll(async () => {
  runner = await startFakeRunner({ script: true, threads: [summary] })
  // The runner is down when the app starts.
  await runner.down()
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("a thread opened while the runner is down recovers when it starts", async () => {
  await page.goto(`app://app/threads/${summary.id}`)
  // A mark that a reload would lose.
  await page.evaluate(() => Object.assign(window, { noReload: true }))

  // Within 10s of the start of the app (issue 03).
  const banner = page.locator('[data-slot="runner-banner"]')
  await expect(banner).toHaveText(/The runner is not running\./, {
    timeout: 10_000,
  })
  await expect(banner.getByRole("button")).toHaveText("Start the runner")
  await expect(page.locator('[data-slot="runner-down"]')).toBeVisible()
  await expect(page.getByText("No thread has this id.")).toHaveCount(0)

  await runner.up()
  await expect(runnerState(page)).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByText("Fix the login form.")).toBeVisible({
    timeout: 10_000,
  })
  expect(
    await page.evaluate(() => "noReload" in window && window.noReload),
  ).toBe(true)
})

test("a restart keeps the rows and reconnects from the cursor", async () => {
  // A change that the window reads gives the list a cursor.
  runner.write({ ...summary, title: "Fix the login form now" })
  const row = page.locator('[data-slot="thin-row"]', {
    hasText: "Fix the login form now",
  })
  await expect(row).toBeVisible()
  const cursor = runner.written.at(-1)
  expect(cursor).toBeDefined()

  const before = listStreams().length
  await runner.down()
  // The rows stay, muted, with no skeleton. The line waits 5s.
  await expect(row).toHaveAttribute("data-muted", "true")
  await expect(page.locator('[data-slot="sidebar-skeleton"]')).toHaveCount(0)
  await expect(page.locator('[data-slot="runner-line"]')).toHaveText(
    "Reconnecting…",
    { timeout: 10_000 },
  )
  await expect(row).toBeVisible()
  // The skeleton must not come later either, while the line shows.
  await expect(page.locator('[data-slot="sidebar-skeleton"]')).toHaveCount(0)

  await runner.up()
  await expect(runnerState(page)).toHaveCount(0, { timeout: 10_000 })
  await expect(row).not.toHaveAttribute("data-muted")
  const reconnect = listStreams().slice(before).at(-1)
  expect(reconnect?.headers["last-event-id"]).toBe(cursor)
  expect(reconnect?.path).not.toContain("lastEventId")
})

test("the reasons of the bridge show as a line or a banner", async () => {
  runner.setReason("stopping")
  await expect(page.locator('[data-slot="runner-line"]')).toHaveText(
    "Stopping the runner…",
  )
  // The Mac rows stay, muted.
  await expect(
    page.locator('[data-slot="thin-row"]', { hasText: "Fix the login form" }),
  ).toHaveAttribute("data-muted", "true")
  runner.setReason("removed")
  const banner = page.locator('[data-slot="runner-banner"]')
  await expect(banner).toHaveText(/The runner is removed from this Mac\./)
  await expect(banner.getByRole("button")).toHaveText("Install the runner")
  runner.setReason(null)
  await expect(runnerState(page)).toHaveCount(0, { timeout: 10_000 })
})

// Last: a refused runner stays refused until the app updates, which loads
// the window again.
test("a runner that needs a newer app says so", async () => {
  runner.versions = { min: PROTOCOL_VERSION + 1, max: PROTOCOL_VERSION + 1 }
  await runner.restart()
  await expect(page.locator('[data-slot="runner-banner"]')).toHaveText(
    "Update the app to read this runner.",
    { timeout: 10_000 },
  )
  await expect(page.locator('[data-slot="thin-row"]').first()).toHaveAttribute(
    "data-muted",
    "true",
  )
})
