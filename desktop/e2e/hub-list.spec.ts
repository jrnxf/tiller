// The hidden Electron check of the hub source of the Mac app (hub copy issue
// 06). Value score: 68. The bug: "the Mac app with a hub shows no thread of
// the other Mac". Only Electron proves the base URL of the hub, and the list
// and its stream through the bridge. The join keys rows by id, so a thread
// cannot show twice here: list.test.ts proves the own-thread case.

import { expect, test, type Page } from "@playwright/test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { SHELL_GLOBAL, type ShellApi } from "../contract"
import { startFakeHub, type FakeHub } from "../test/fake-hub"
import {
  FAKE_RUNNER_ID,
  fakeSummary,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

/** A thread of this Mac, which the runner and the hub both list. */
const shared = fakeSummary({ title: "Fix the login form" })
/** A thread of the other Mac, which only the hub lists. */
const other = fakeSummary({
  id: "00000000-0000-4000-8000-0000000000aa",
  runner: "runner-studio",
  title: "Rename the upload queue",
  owner: {
    runner: "runner-studio",
    name: "Studio Mac",
    open: false,
    heardAt: 0,
  },
})

let folder: string
let hub: FakeHub
let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "tiller-fake-hub-"))
  hub = await startFakeHub(folder, {
    threads: [
      { ...shared, owner: { runner: FAKE_RUNNER_ID, open: true, heardAt: 0 } },
      other,
    ],
  })
  runner = await startFakeRunner({ threads: [shared] })
  hidden = await startHiddenApp({
    env: {
      TILLER_DESKTOP_RUNNER_SOCKET: runner.path,
      TILLER_DESKTOP_HUB_CA: hub.ca,
    },
  })
  page = hidden.page
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
  await hub?.stop()
  rmSync(folder, { recursive: true, force: true })
})

test("the list of a paired Mac app shows the threads of the hub", async () => {
  hub.codes.add("K7M29QXAP4TB")
  const paired = await page.evaluate(
    ([global, url]) => {
      const api = (window as unknown as Record<string, ShellApi>)[global]
      return api?.pairHub(url, "K7M29QXAP4TB")
    },
    [SHELL_GLOBAL, hub.url] as const,
  )
  expect(paired).toMatchObject({ ok: true })

  await page.goto("app://app/")
  const row = (id: string) =>
    page.locator(`[data-slot="thin-row"][data-thread="${id}"]`)
  await expect(row(other.id)).toBeVisible()
  await expect(row(other.id)).toContainText("Rename the upload queue")
  await expect(row(shared.id)).toBeVisible()

  // The list and its stream reached the hub through the bridge. The rows
  // can show before the stream request lands, so the check waits for it.
  const credential = hub.issued.at(-1)
  for (const path of ["/v1/threads", "/v1/threads/events"]) {
    await expect
      .poll(() =>
        hub.calls.some(
          (call) =>
            call.method === "GET" &&
            call.path.split("?")[0] === path &&
            call.authorization === `Bearer ${credential}`,
        ),
      )
      .toBe(true)
  }
})
