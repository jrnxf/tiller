// The hidden Electron check that the window reads the runner of this Mac and
// nothing else (no server issue 19). Value score: 62. tiller has no server, so
// each other read of the page is a bug: it fails with no network, or it tells
// another party what the owner reads. A unit test cannot see which routes do
// one (the loaders, the skeletons and the palette each read on their own).
// Before this check, an id that no runner thread holds read two paths of a
// server.

import { expect, test, type Page } from "@playwright/test"

import {
  fakeSummary,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let page: Page
/** What the window asked of others than the runner, with the page that asked. */
let reads: string[]

const summary = fakeSummary({ title: "Fix the login form", state: "idle" })

test.beforeAll(async () => {
  runner = await startFakeRunner({ script: true, threads: [summary] })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
  reads = []
  page.on("request", (request) => {
    const url = request.url()
    // The files of the build come from the app itself. A read of data is a
    // fetch, and it goes to the runner.
    const isFile =
      url.startsWith("app://app/") &&
      !["fetch", "xhr", "eventsource"].includes(request.resourceType())
    if (isFile || url.startsWith("app://app/runner/")) return
    if (/^(blob|data):/.test(url)) return
    reads.push(`${page.url()} -> ${url}`)
  })
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("a screen of the app reads something other than the runner of this Mac", async () => {
  for (const route of [
    "/",
    `/threads/${summary.id}`,
    "/threads/no-such-thread",
    "/runs/no-such-run",
    "/settings",
    "/repositories",
    "/repositories/owner/name",
    "/repositories/owner/name/settings",
    "/approve/no-such-run",
    "/machines",
    "/agents",
    "/usage",
    "/automations",
    // The sections and details of the settings dialog.
    "/?settings=machines",
    "/?settings=machines/this-mac",
    "/?settings=repositories/owner/name",
    "/?settings=usage",
    "/?settings=automations",
  ]) {
    await page.goto(`app://app${route}`)
    await page.waitForLoadState("load")
    // A loader reads at the navigation, so a short settle shows its reads.
    await page.waitForTimeout(400)
  }
  // The palette too.
  await page.goto("app://app/")
  await page.getByRole("button", { name: "Search" }).first().click()
  await expect(page.locator('[data-slot="palette"]')).toBeVisible()
  await page.waitForTimeout(400)
  expect(reads).toEqual([])
})

test("an id that no runner thread holds shows the gone line", async () => {
  await page.goto("app://app/threads/no-such-thread")
  await expect(page.getByRole("alert")).toHaveText(
    "No such thread on this Mac.",
  )
})
