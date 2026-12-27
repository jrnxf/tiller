// The hidden Electron check that the shell sends nothing to the hub (desktop
// shell spec 5.4). Value score: 62. A page that reads the host API in the
// shell asks a hub that is not paired, and a unit test cannot see which
// routes do (the loaders, the skeletons and the palette each read on their
// own). Before this check, an id that no runner thread holds read
// /api/runs/<id> and /api/agents, and /runs/<id> did the same.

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
/** The paths under /api/ that the window asked for, with the page that asked. */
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
    const url = new URL(request.url())
    if (url.host === "app" && url.pathname.startsWith("/api/")) {
      reads.push(`${page.url()} -> ${url.pathname}`)
    }
  })
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("no screen of the shell reads the hub", async () => {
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
    "/agents/x",
    "/machines",
    "/agents",
    "/usage",
    "/schedule",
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
  // The palette reads the agents in the browser.
  await page.goto("app://app/")
  await page.getByRole("button", { name: "Search" }).first().click()
  await expect(page.locator('[data-slot="palette"]')).toBeVisible()
  await page.waitForTimeout(400)
  expect(reads).toEqual([])
})

test("an id that no runner thread holds shows the gone line", async () => {
  await page.goto("app://app/threads/no-such-thread")
  await expect(page.getByRole("alert")).toHaveText(
    "No such thread on this Mac or the hub.",
  )
})
