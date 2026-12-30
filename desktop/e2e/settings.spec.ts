// The hidden Electron check of Settings (desktop shell spec 5.14, issue 10),
// on the fake runner. Value score: 75. "Remove the runner" stops the runner
// of the Mac for good, so a click must call nothing before the confirm. The
// global shortcut holds a key of the whole system: a cleared key that stays
// taken breaks a key of another app, and a refused key that looks set does
// nothing, with no sign in the window (issue 10, tests 3 and 4). Only this check crosses
// the bridge from the screen to `globalShortcut` and back.
//
// The runner rows call stubs of the main process, which count the calls, so
// no check drives the launch agent of the Mac. The fake runner plays the
// reason that the bridge gives after a stop.

import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test"

import { startFakeRunner, type FakeRunner } from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let app: ElectronApplication
let page: Page

test.describe.configure({ mode: "serial" })

/** The key that the checks press: ⌥⇧⌘J on a Mac, Ctrl Alt Shift J else. */
const PRESS = "ControlOrMeta+Alt+Shift+KeyJ"
const KEY =
  process.platform === "darwin" ? "Alt+Shift+Command+J" : "Control+Alt+Shift+J"

type Counts = Record<string, number>

/** Swaps the main process handlers of `calls` for stubs that count. */
async function countCalls(calls: string[]): Promise<void> {
  await app.evaluate(({ ipcMain }, names) => {
    const counts: Counts = {}
    Object.assign(globalThis, { settingsCounts: counts })
    for (const name of names) {
      counts[name] = 0
      ipcMain.removeHandler(`shell:${name}`)
      ipcMain.handle(`shell:${name}`, () => {
        counts[name] = (counts[name] ?? 0) + 1
      })
    }
  }, calls)
}

async function counts(): Promise<Counts> {
  return app.evaluate(
    () => (globalThis as unknown as { settingsCounts: Counts }).settingsCounts,
  )
}

async function registered(key: string): Promise<boolean> {
  return app.evaluate(
    ({ globalShortcut }, held) => globalShortcut.isRegistered(held),
    key,
  )
}

test.beforeAll(async () => {
  runner = await startFakeRunner({ script: true, threads: [] })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ app, page } = hidden)
  await countCalls([
    "stopRunner",
    "startRunner",
    "removeRunner",
    "updateRunnerNow",
  ])
  await page.goto("app://app/?settings=machines/this-mac")
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("the runner rows call the main process once, and Remove waits for the confirm", async () => {
  const row = page.locator('[data-slot="runner-row"]')
  await expect(row).toHaveAttribute("data-state", "ok")
  // The fake runner has no settings path, as an older runner (spec 5.24).
  await expect(page.locator('[data-slot="keep-awake"]')).toContainText(
    "Needs a newer runner.",
  )
  await expect(
    page.locator('[data-slot="keep-awake"] [role="radio"]').first(),
  ).toBeDisabled()

  await row.getByRole("button", { name: "Stop the runner" }).click()
  await expect.poll(counts).toMatchObject({ stopRunner: 1 })
  // The main process then reports the stop through the bridge, as the fake
  // runner plays it.
  runner.setReason("not-running")
  await expect(row).toHaveAttribute("data-state", "not-running")
  await expect(row.getByRole("button")).toHaveText("Start the runner")
  // A runner that does not answer gives no settings.
  await expect(page.locator('[data-slot="keep-awake"]')).toHaveCount(0)
  runner.setReason(null)
  await expect(row).toHaveAttribute("data-state", "ok", { timeout: 15_000 })

  const remove = page.locator('[data-slot="runner-remove"]')
  const confirm = page.locator('[data-slot="runner-remove-confirm"]')
  await remove.getByRole("button", { name: "Remove…" }).click()
  await expect(confirm).toContainText("The threads stay on this Mac.")
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toHaveCount(0)
  await remove.getByRole("button", { name: "Remove…" }).click()
  await confirm.getByRole("button", { name: "Remove the runner" }).click()
  await expect.poll(counts).toMatchObject({ removeRunner: 1 })

  // An update that waits for the turns shows "Update now".
  await expect(page.locator('[data-slot="runner-update"]')).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send("shell:onRunnerUpdate", {
      state: "waiting-for-turns",
    })
  })
  const update = page.locator('[data-slot="runner-update"]')
  await update.getByRole("button", { name: "Update now" }).click()
  expect(await counts()).toEqual({
    stopRunner: 1,
    startRunner: 0,
    removeRunner: 1,
    updateRunnerNow: 1,
  })
})

test("a cleared shortcut frees its key, and a held key stays off", async () => {
  // Shortcut is a section of its own (settings dialog spec 4).
  await page.locator('[data-settings-section="shortcut"]').click()
  const row = page.locator('[data-slot="shortcut"]')
  const pick = row.locator('[data-slot="shortcut-pick"]')

  await pick.click()
  await page.keyboard.press(PRESS)
  await expect(row).toHaveAttribute("data-key", KEY)
  expect(await registered(KEY)).toBe(true)

  await row.getByRole("button", { name: "Clear" }).click()
  await expect(row).toHaveAttribute("data-key", "")
  expect(await registered(KEY)).toBe(false)

  // A test helper in the main process holds the key. Electron refuses a
  // second register of a key that the app holds. On macOS it does not
  // refuse a key of another app, so only this case can show the line.
  expect(
    await app.evaluate(
      ({ globalShortcut }, held) => globalShortcut.register(held, () => {}),
      KEY,
    ),
  ).toBe(true)
  try {
    await pick.click()
    await page.keyboard.press(PRESS)
    await expect(row.locator('[data-slot="shortcut-refused"]')).toHaveText(
      "This key could not be set. Pick another.",
    )
    await expect(row).toHaveAttribute("data-key", "")
    await expect(row.locator('[data-slot="shortcut-key"]')).toHaveCount(0)
  } finally {
    await app.evaluate(
      ({ globalShortcut }, held) => globalShortcut.unregister(held),
      KEY,
    )
  }
})

test("open at login reads what the app holds, and Dark sets the native theme", async () => {
  await page.locator('[data-settings-section="general"]').click()
  const login = page.getByRole("switch", { name: "Open the app at login" })
  await expect(login).not.toBeChecked()
  await login.click()
  await expect(login).toBeChecked()
  // A new read gives the same: the switch shows what the main process holds.
  await page.reload()
  await expect(
    page.getByRole("switch", { name: "Open the app at login" }),
  ).toBeChecked()

  const theme = page.locator('[data-slot="theme-setting"]')
  await theme.getByRole("radio", { name: "Dark" }).click()
  await expect
    .poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource))
    .toBe("dark")
  await theme.getByRole("radio", { name: "System" }).click()
  await expect
    .poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource))
    .toBe("system")
})
