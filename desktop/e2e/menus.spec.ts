// The hidden Electron check of the keys and the menus (desktop shell spec
// 5.16 and 5.17, issue 11), on the fake runner. Value score: 80. The row
// menu writes to the runner (rename, archive, delete), and a wrong command,
// or one too many, changes a thread on the Mac with no sign in the window.
// The menu bar gets its keys from the web table over the bridge, which no
// unit test crosses.
//
// The fake runner proves only the commands, through its log (spec 5.23).

import { type ThreadSummary } from "@jrnxf/tiller/chat/protocol"
import {
  expect,
  test,
  type ElectronApplication,
  type Locator,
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

test.describe.configure({ mode: "serial" })

/** A thread of the script. Each has its own id and title. */
function thread(name: string, more: Partial<ThreadSummary>): ThreadSummary {
  const hex = Buffer.from(name).toString("hex").padStart(12, "0")
  return fakeSummary({
    id: `00000000-0000-4000-8000-${hex}`,
    title: `Thread ${name}`,
    ...more,
  })
}

const idle = thread("idle", { state: "idle" })
const waits = thread("waits", { state: "waiting" })

/** Whether a press on an element drags the window. */
const region = (element: Element) =>
  getComputedStyle(element).getPropertyValue("-webkit-app-region")

/** The commands that reached the runner, as `type archived`. */
function commands(): string[] {
  return runner.requests
    .filter(
      (request) =>
        request.method === "POST" && request.path.endsWith("/commands"),
    )
    .map((request) => {
      const body = JSON.parse(request.body) as {
        type: string
        archived?: boolean
      }
      return body.archived === undefined
        ? body.type
        : `${body.type} ${String(body.archived)}`
    })
}

/**
 * Opens the row menu of a thread and picks one item. It returns when the
 * menu is gone: the menu fades out, and a next pick would find two menus.
 */
async function pick(title: string, item: string): Promise<void> {
  const label = `Actions for ${title}`
  await page.getByRole("button", { name: label }).click()
  const menu = page.getByRole("menu", { name: label })
  await menu.getByRole("menuitem", { name: item }).click()
  await expect(menu).toBeHidden()
}

/**
 * Waits until the menu is at rest. The hidden window draws about one frame
 * each second, so its opening animation can stay on the first frame, 17px
 * above the last place of an item, and Playwright takes that as stable. After
 * a press there the menu moves away from under the pointer, and the end of the
 * hover shuts the submenu that the press opened.
 */
async function atRest(menu: Locator): Promise<void> {
  await menu.evaluate(async (popup) => {
    await Promise.all(popup.getAnimations().map((run) => run.finished))
  })
}

test.beforeAll(async () => {
  runner = await startFakeRunner({ script: true, threads: [idle, waits] })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ app, page } = hidden)
  await page.setViewportSize({ width: 1512, height: 945 })
  await page.goto("app://app/")
  await expect(
    page.locator('[data-slot="thin-row"]', { hasText: "Thread idle" }),
  ).toBeVisible()
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("each menu item shows the key of the key list, and a click does its action", async () => {
  // The window sends its keys after it loads.
  const accelerator = (id: string) =>
    app.evaluate(
      ({ Menu }, item) =>
        Menu.getApplicationMenu()?.getMenuItemById(item)?.accelerator ?? null,
      id,
    )
  await expect.poll(() => accelerator("full-list")).toBe("CmdOrCtrl+Shift+L")

  await page.keyboard.press("ControlOrMeta+/")
  const list = page.locator('[data-slot="key-list"]')
  await expect(list).toBeVisible()
  const rows = await list
    .locator('[data-slot="key-list-row"][data-menu]')
    .evaluateAll((items) =>
      items.map((item) => ({
        id: item.getAttribute("data-key") ?? "",
        aria: item.getAttribute("aria-keyshortcuts") ?? "",
      })),
    )
  expect(rows.length).toBe(13)
  for (const { id, aria } of rows) {
    // ⌘⇧L is "Meta+Shift+L" in the list on a Mac ("Control+Shift+L" on
    // Linux, where CI runs) and "CmdOrCtrl+Shift+L" in the menu. The
    // terminal key is the Control key on each system: "Ctrl+`".
    const fromList = aria
      .replace(/^(Meta|Control)/, id === "terminal" ? "Ctrl" : "CmdOrCtrl")
      .replace("BracketRight", "]")
      .replace("BracketLeft", "[")
      .replace("Comma", ",")
      .replace("Slash", "/")
    expect({ id, key: await accelerator(id) }).toEqual({ id, key: fromList })
  }
  await page.keyboard.press("Escape")
  await expect(list).toBeHidden()

  // Help › Keyboard shortcuts reaches the window through onMenu.
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("key-list")?.click()
  })
  await expect(list).toBeVisible()
  // Wait for the list to go. A press on a row menu while the list fades out
  // leaves the menu shut, and the next test waits for it until its timeout.
  await page.keyboard.press("Escape")
  await expect(list).toBeHidden()
})

test("Snooze sends one thread.snooze, and the thread leaves the Needs you count", async () => {
  const count = page.locator('[data-slot="needs-you-row"]')
  await expect(count).toContainText("1")
  const label = "Actions for Thread waits"
  await page.getByRole("button", { name: label }).click()
  await atRest(page.getByRole("menu", { name: label }))
  await page.locator('[data-command="snooze-until"]').click()
  await page.locator('[data-command="snooze-tomorrow"]').click()
  await expect(count).not.toContainText("1")
  await expect.poll(commands).toEqual(["thread.snooze"])
})

test("Archive, then Unarchive in the Archived view, sends two thread.update", async () => {
  const before = commands().length
  const sent = () => commands().slice(before)
  await pick("Thread idle", "Archive")
  await expect.poll(sent).toEqual(["thread.update true"])
  await expect(
    page.locator('[data-slot="thin-row"]', { hasText: "Thread idle" }),
  ).toHaveCount(0)

  await page.keyboard.press("ControlOrMeta+k")
  await page.keyboard.type("Archived")
  await page.keyboard.press("Enter")
  const view = page.locator('[data-slot="archived-view"]')
  await expect(view.getByText("Thread idle")).toBeVisible()
  // The default list leaves the thread out, and it still opens.
  await view.locator('[data-slot="archived-row"]').click()
  await expect(page.locator('[data-slot="thread-view"]')).toBeVisible()
  await expect(page.getByText("No such thread")).toHaveCount(0)
  await pick("Thread idle", "Unarchive")
  await expect.poll(sent).toEqual(["thread.update true", "thread.update false"])
  await expect(view.getByText("No archived threads.")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(
    page.locator('[data-slot="thin-row"]', { hasText: "Thread idle" }),
  ).toBeVisible()
})

// Value score: 75. A letter in an open thread settled or snoozed it, or got
// lost. The menu bar owns undo and paste, so only the shell shows that a
// chord undoes no text and that a paste reaches the field.
test("in an open thread, letters go to the field, and the chords snooze and settle", async () => {
  const before = commands().length
  const sent = () => commands().slice(before)
  await page
    .locator('[data-slot="thin-row"]', { hasText: "Thread idle" })
    .click()
  const field = page.getByRole("textbox", { name: "Message" })
  await expect(field).toBeVisible()
  await field.evaluate((element) => element.ownerDocument.body.focus())
  await page.keyboard.type("se")
  await expect(field).toBeFocused()
  await expect(field).toHaveText("se")
  await field.blur()
  await app.evaluate(({ clipboard }) => clipboard.writeText(" pasted"))
  await page.keyboard.press("ControlOrMeta+v")
  await expect(field).toHaveText("se pasted")
  expect(sent()).toEqual([])

  await page.keyboard.press("ControlOrMeta+Alt+z")
  await expect.poll(sent).toEqual(["thread.snooze"])
  await page.keyboard.press("ControlOrMeta+Alt+e")
  await expect.poll(sent).toEqual(["thread.snooze", "thread.settle"])
  await expect(field).toHaveText("se pasted")
  await field.clear()
  runner.write(idle)
})

// Value score: 70. The header is the drag area of the window, so a title that
// is not cut out of it takes no click. A rename that ends as another thread
// opens must not name that thread.
test("a click on the title edits it, and the name goes to the thread of the click", async () => {
  // It wakes, so the list has a next thread.
  runner.write(waits)
  await expect(
    page.locator('[data-slot="thin-row"]', { hasText: "Thread waits" }),
  ).toBeVisible()
  const before = commands().length
  const title = page.locator('[data-slot="thread-title"]')
  const field = page.getByRole("textbox", { name: "Name of the thread" })
  expect(await title.evaluate(region)).toBe("no-drag")
  await title.click()
  await expect(field).toBeFocused()
  expect(await field.evaluate(region)).toBe("no-drag")
  await page.keyboard.type("Not this")
  await page.keyboard.press("Escape")
  await expect(title).toHaveText("Thread idle")
  expect(commands().slice(before)).toEqual([])

  await title.click()
  await page.keyboard.type("New name")
  await page.keyboard.press("ControlOrMeta+Shift+]")
  await expect(title).toHaveText("Thread waits")
  await expect
    .poll(async () => commands().slice(before))
    .toEqual(["thread.update"])
  const request = runner.requests.findLast((one) =>
    one.path.endsWith("/commands"),
  )
  expect(request?.path).toContain(idle.id)
  expect(request?.body).toContain('"title":"New name"')
  runner.write(idle)
})

test("Settle sends one thread.settle, and the row leaves the active list", async () => {
  const before = commands().length
  await pick("Thread idle", "Settle")
  await expect
    .poll(async () => commands().slice(before))
    .toEqual(["thread.settle"])
  await expect(
    page.locator('[data-slot="thin-row"]', { hasText: "Thread idle" }),
  ).toHaveCount(0)
})

test("Delete asks first, then sends one thread.delete", async () => {
  runner.write(idle)
  const row = page.locator('[data-slot="thin-row"]', { hasText: "Thread idle" })
  await expect(row).toBeVisible()
  const before = commands().length
  await pick("Thread idle", "Delete…")
  const ask = page.locator('[data-slot="delete-dialog"]')
  await expect(ask).toBeVisible()
  expect(commands().slice(before)).toEqual([])
  await ask.getByRole("button", { name: "Delete" }).click()
  await expect
    .poll(async () => commands().slice(before))
    .toEqual(["thread.delete"])
})
