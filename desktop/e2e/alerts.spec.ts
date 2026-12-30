// The hidden Electron check of the alerts and the Dock badge (desktop shell
// spec 5.18, issue 12), on the summary script of the fake runner. Value
// score: 85. An alert is what brings the owner back to a thread that waits,
// and a wrong one (twice, or none) fails with no sign in the window.
//
// No real alert shows: before the window exists, the check puts a recorder
// in place of `Notification.prototype.show` in the main process, and proves
// that it holds. A click is the `click` event of the recorded alert.

import { type ThreadSummary } from "@jrnxf/tiller/chat/protocol"
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test"

import {
  fakeSummary,
  fromThreadList,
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

/** Replaces `show()` of each alert with a recorder. True when it holds. */
async function recordAlerts(electronApp: ElectronApplication): Promise<void> {
  const holds = await electronApp.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = []
    function record(this: Electron.Notification) {
      shown.push(this)
    }
    Notification.prototype.show = record
    Object.assign(globalThis, { shownAlerts: shown })
    const probe = new Notification({ title: "probe" })
    return Notification.prototype.show === record && probe.show === record
  })
  // A recorder that did not take would show a real alert on the Mac.
  if (!holds) throw new Error("Could not replace Notification.show.")
}

/** The alerts that the main process showed, as `title: line`. */
function alerts(): Promise<string[]> {
  return app.evaluate(() =>
    (
      globalThis as unknown as { shownAlerts: Electron.Notification[] }
    ).shownAlerts.map(({ title, body }) => `${title}: ${body}`),
  )
}

/** The Dock badge, or null with no Dock (Linux). */
function badge(): Promise<string | null> {
  return app.evaluate(({ app: main }) => main.dock?.getBadge() ?? null)
}

/** How many list streams of the window reached the runner. */
function listStreams(): number {
  return runner.requests.filter(
    (request) =>
      request.path === "/v1/threads/events" && fromThreadList(request),
  ).length
}

/** Waits until the list of the window opens one more stream than `before`. */
async function listFollows(before: number): Promise<void> {
  await expect.poll(listStreams).toBeGreaterThan(before)
}

test.beforeAll(async () => {
  runner = await startFakeRunner({
    script: true,
    threads: [thread("base", { state: "idle" })],
  })
  hidden = await startHiddenApp({
    env: { TILLER_DESKTOP_RUNNER_SOCKET: runner.path },
    beforeWindow: recordAlerts,
  })
  ;({ app, page } = hidden)
  await listFollows(0)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("a reconnect alerts again for the same thread", async () => {
  const waits = thread("a", { state: "waiting" })
  runner.write(waits)
  await expect.poll(alerts).toEqual(["Thread a: Waits for you"])

  // A click opens the thread route, and the window stays hidden.
  await app.evaluate(() => {
    const [alert] = (
      globalThis as unknown as { shownAlerts: Electron.Notification[] }
    ).shownAlerts
    alert?.emit("click")
  })
  await page.waitForURL(`app://app/threads/${waits.id}`)
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.isVisible()),
    ),
  ).toEqual([false])

  // The runner restarts and replays the same summaries. Then one more
  // thread waits: its alert proves that the replay was read first.
  const before = listStreams()
  await runner.restart()
  await listFollows(before)
  runner.write(thread("b", { state: "waiting" }))
  await expect
    .poll(alerts)
    .toEqual(["Thread a: Waits for you", "Thread b: Waits for you"])
})

test("an alert shows for the thread the owner is reading", async () => {
  const open = thread("c", { state: "idle" })
  runner.write(open)
  const before = listStreams()
  await page.goto(`app://app/threads/${open.id}`)
  await listFollows(before)
  // The window has the focus, as when the app is in front.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  expect(await page.evaluate(() => document.hasFocus())).toBe(true)
  const shown = (await alerts()).length

  runner.write({ ...open, state: "waiting" })
  // A turn that ends with the app in front alerts neither.
  runner.write(thread("d", { state: "running" }))
  runner.write(thread("d", { state: "idle" }))
  runner.write(thread("e", { state: "waiting" }))
  await expect
    .poll(async () => (await alerts()).slice(shown))
    .toEqual(["Thread e: Waits for you"])

  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false })
  await cdp.detach()
})

test("the badge stays after the last approval is answered", async () => {
  test.skip(
    process.platform !== "darwin",
    "Only macOS has a Dock. The unit test of the main process covers the badge on Linux.",
  )
  // No thread waits.
  for (const summary of runner.threads) {
    runner.write({ ...summary, state: "idle" })
  }
  await expect.poll(badge).toBe("")

  const approval = thread("f", { state: "waiting" })
  runner.write(approval)
  await expect.poll(badge).toBe("1")
  runner.write({ ...approval, state: "running" })
  await expect.poll(badge).toBe("")
})

test("closing the window stops the alerts", async () => {
  for (const summary of runner.threads) {
    runner.write({ ...summary, state: "idle" })
  }
  runner.write(thread("h", { state: "running" }))
  // A turn that the loop above ended can alert late. The alert of one more
  // thread proves that the window read the loop.
  runner.write(thread("sync", { state: "waiting" }))
  await expect
    .poll(async () => (await alerts()).at(-1))
    .toBe("Thread sync: Waits for you")
  runner.write(thread("sync", { state: "idle" }))
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close()
  })
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.isVisible()),
    ),
  ).toEqual([false])
  const shown = (await alerts()).length

  runner.write(thread("g", { state: "waiting" }))
  runner.write(thread("h", { state: "idle" }))
  // The two frames come in one task and paint once, so the two alerts show
  // at once, in the order of the list.
  await expect
    .poll(async () => (await alerts()).slice(shown).toSorted())
    .toEqual(["Thread g: Waits for you", "Thread h: Done"])
  if (process.platform === "darwin") await expect.poll(badge).toBe("1")
})
