// The hidden Electron check of "Show the app in" and the menu bar item
// (desktop shell spec 5.14 and 5.17, issue 16), on the fake runner. Value
// score: 70. With Menu bar the app has no Dock icon, so the item is the one
// way back to a thread that waits. Only this check crosses from the row of
// Settings to the main process, and from the needs-you set of the window to
// the item and back to a thread route through `onGo`.
//
// A hidden check keeps the item in memory, so no icon shows in the menu bar
// of the Mac. The main process gives it on `globalThis.tillerMenuBar`.

import { type ThreadSummary } from "@jrnxf/tiller/chat/protocol"
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test"

import {
  fakeSummary,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let app: ElectronApplication
let page: Page

/** A thread that waits for the owner, with its own id from `n`. */
function waits(n: number): ThreadSummary {
  return fakeSummary({
    id: `00000000-0000-4000-8000-${String(300 + n).padStart(12, "0")}`,
    title: `Waits ${n}`,
    state: "waiting",
    needsYou: true,
    lastAt: Date.now() - (n + 1) * 60_000,
  })
}

const threads = [waits(0), waits(1), waits(2)]

type MenuBarNow = { item: Electron.Tray; menu: Electron.Menu } | null

/** The title and the menu labels of the item, or null with no item. */
function item(): Promise<{ title: string; labels: string[] } | null> {
  return app.evaluate(() => {
    const now = (
      globalThis as unknown as { tillerMenuBar: () => MenuBarNow }
    ).tillerMenuBar()
    if (now === null) return null
    return {
      title: now.item.getTitle(),
      labels: now.menu.items.map((entry) =>
        entry.type === "separator" ? "---" : entry.label,
      ),
    }
  })
}

test.beforeAll(async () => {
  runner = await startFakeRunner({ script: true, threads })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ app, page } = hidden)
  await page.setViewportSize({ width: 1512, height: 945 })
  await page.goto("app://app/?settings=general")
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("Menu bar in Settings shows the item with the count, and a thread of its menu opens", async () => {
  // A fresh profile shows the Dock icon and no menu bar item.
  const row = page.locator('[data-slot="show-in-setting"]')
  await expect(row.getByRole("radio", { name: "Dock" })).toBeChecked()
  expect(await item()).toBeNull()

  await row.getByRole("radio", { name: "Menu bar" }).click()
  await expect.poll(item).toEqual({
    title: "3",
    labels: [
      "New thread",
      "---",
      "Waits 0",
      "Waits 1",
      "Waits 2",
      "---",
      "Show the window",
      "Quit",
    ],
  })

  await app.evaluate(() => {
    const now = (
      globalThis as unknown as { tillerMenuBar: () => MenuBarNow }
    ).tillerMenuBar()
    now?.menu.items.find((entry) => entry.label === "Waits 1")?.click()
  })
  await page.waitForURL(`app://app/threads/${threads[1]?.id ?? ""}`)

  await page.goto("app://app/?settings=general")
  await expect(row.getByRole("radio", { name: "Menu bar" })).toBeChecked()
})
