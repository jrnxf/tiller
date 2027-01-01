// The hidden Electron check of the alerts and the Dock badge (desktop shell
// spec 5.18, issue 12), on the summary script of the fake runner. Value
// score: 85. An alert is what brings the owner back to a thread that waits,
// and a wrong one (twice, or none) fails with no sign in the window.
//
// No real alert shows: before the window exists, the check puts a recorder
// in place of `Notification.prototype.show` in the main process, and proves
// that it holds. A click is the `click` event of the recorded alert.

import {
  REMINDER_EVENT,
  type ReminderAlert,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import {
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test"
import { type ServerResponse } from "node:http"

import {
  fakeSummary,
  fromThreadList,
  sse,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let app: ElectronApplication
let page: Page

/** The open streams of reminders of the window. */
const reminders = new Set<ServerResponse>()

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
      this.emit("show")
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

/**
 * How long nobody used the Mac, and its lock. A stand-in: a Linux machine in
 * CI has neither, and a Mac would give those of the person at it.
 */
function mac(
  idle: number,
  state: "unlocked" | "locked" | "broken",
): Promise<void> {
  return app.evaluate(
    ({ powerMonitor }, now) => {
      powerMonitor.getSystemIdleState = (threshold) => {
        if (now.state === "broken") throw new Error("No answer.")
        if (now.state === "locked") return "locked"
        return now.idle >= threshold ? "idle" : "active"
      }
      powerMonitor.getSystemIdleTime = () => now.idle
    },
    { idle, state },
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
    routes: [
      {
        method: "GET",
        path: /^\/v1\/alerts\/events$/,
        handle({ response }) {
          response.writeHead(200, { "content-type": "text/event-stream" })
          response.write(sse("open", {}))
          reminders.add(response)
          response.on("close", () => reminders.delete(response))
        },
      },
      {
        method: "POST",
        path: /^\/v1\/alerts\/[^/]+$/,
        handle({ request, response }) {
          const { state } = JSON.parse(request.body) as { state: string }
          // An older runner does not know it.
          const old = state === "away"
          response.writeHead(old ? 400 : 200, {
            "content-type": "application/json",
          })
          response.end(
            JSON.stringify(
              old
                ? { code: "body_invalid", message: "No report." }
                : { show: state === "claim" },
            ),
          )
        },
      },
    ],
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

/** What the window said about reminders, in order. */
const said = () =>
  runner.requests.flatMap(({ method, path, body }) =>
    method === "POST" && path.startsWith("/v1/alerts/")
      ? [(JSON.parse(body) as { state: string }).state]
      : [],
  )

const AUTOMATION = "00000000-0000-4000-8000-0000000000a1"

/** The runner gives the window a due reminder. */
function remind(run: string): void {
  const reminder: ReminderAlert = {
    run,
    automation: AUTOMATION,
    thread: null,
    title: "Bank",
    body: "Call the bank.",
  }
  for (const response of reminders) {
    response.write(sse(REMINDER_EVENT, reminder))
  }
}

/** Whether the owner was in front, by each report of a shown reminder. */
function fronts(run: string): boolean[] {
  return runner.requests.flatMap(({ path, body }) => {
    if (path !== `/v1/alerts/${run}`) return []
    const { front } = JSON.parse(body) as { front?: boolean }
    return front === undefined ? [] : [front]
  })
}

// "My reminder came to nobody while the Mac app was open", and "it came two
// times after the runner restarted".
test("a reminder alerts once, and the runner hears that it showed", async () => {
  await expect.poll(() => reminders.size).toBe(1)
  const before = (await alerts()).length
  remind("run-1")
  await expect.poll(said).toEqual(["claim", "shown"])
  // The runner did not hear it, so it asks again.
  remind("run-1")
  await expect.poll(said).toEqual(["claim", "shown", "shown"])
  expect((await alerts()).slice(before)).toEqual(["Bank: Call the bank."])
  await app.evaluate(() => {
    ;(
      globalThis as unknown as { shownAlerts: Electron.Notification[] }
    ).shownAlerts
      .at(-1)
      ?.emit("click")
  })
  await page.waitForURL(`app://app/automations/${AUTOMATION}`)
  await app.evaluate(() => {
    ;(
      globalThis as unknown as { shownAlerts: Electron.Notification[] }
    ).shownAlerts.length = 0
  })
})

/** What the window said once it knew more of a reminder that came in front. */
function ends(run: string): string[] {
  return runner.requests.flatMap(({ path, body }) => {
    if (path !== `/v1/alerts/${run}`) return []
    const { state } = JSON.parse(body) as { state: string }
    return state === "seen" || state === "away" ? [state] : []
  })
}

// "I left the Mac with tiller in front, a reminder came, and my phone stayed
// quiet." The runner sends no push for a reminder that the window reports as
// `front`, until the window says that the owner is away.
test("a reminder on a Mac that the owner left does not count as seen", async () => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await expect.poll(() => reminders.size).toBe(1)

  await mac(119, "unlocked")
  // The window waits 1s for the shell and then says "not here", so a slow
  // machine asks again.
  const inFront = (run: string) =>
    expect(async () => {
      const before = fronts(run).length
      remind(run)
      await expect.poll(() => fronts(run).length).toBeGreaterThan(before)
      expect(fronts(run).at(-1)).toBe(true)
    }).toPass()
  await inFront("here")
  // No input came since. An input ends the wait, and so does a reload with
  // the owner away. The clock of the Mac can step in the wait.
  const step = (ms: number) =>
    page.evaluate((by) => {
      const { now } = Date
      Date.now = () => now() + by
    }, ms)
  await step(-90_000)
  await mac(0, "unlocked")
  await expect.poll(() => ends("here")).toEqual(["seen"])
  await mac(30, "unlocked")
  await inFront("gone")
  await step(180_000)
  await page.waitForTimeout(1_500)
  await page.reload()
  await expect.poll(() => reminders.size).toBe(1)
  expect(ends("gone")).toEqual([])
  await mac(120, "unlocked")
  await expect.poll(() => ends("gone")).toEqual(["away"])
  await mac(0, "locked")
  remind("locked")
  await expect.poll(() => fronts("locked")).toEqual([false])
  await mac(0, "broken")
  remind("broken")
  await expect.poll(() => fronts("broken")).toEqual([false])
  await mac(120, "unlocked")
  remind("left")
  await expect.poll(() => fronts("left")).toEqual([false])
  // The runner lost that report and asks again, when the owner is back.
  await mac(0, "unlocked")
  remind("left")
  await expect.poll(() => fronts("left")).toEqual([false, false])
  // The runner refused it, so the window did not say it again.
  expect(ends("gone")).toEqual(["away"])
  // The Mac shows each one, also while nobody is there.
  expect(await alerts()).toHaveLength(5)

  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false })
  await cdp.detach()
  await app.evaluate(() => {
    ;(
      globalThis as unknown as { shownAlerts: Electron.Notification[] }
    ).shownAlerts.length = 0
  })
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

// "I left the Mac with a thread open, it asked for my approval, and neither the
// Mac nor my phone said so." The runner sends no push for a card that a window
// marks as seen. Value score: 80.
test("a thread that asks on a Mac that the owner left waits as not seen", async () => {
  const open = thread("left", { state: "running" })
  runner.write(open)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  const before = listStreams()
  await page.goto(`app://app/threads/${open.id}`)
  await listFollows(before)
  const seen = () =>
    runner.threads.find((one) => one.id === open.id)?.seenSeq ?? 0
  await expect.poll(seen).toBe(open.seq)
  const shown = (await alerts()).length

  await mac(120, "unlocked")
  // The window takes an answer of the last 2s.
  await page.waitForTimeout(2_500)
  const asks = open.seq + 1
  runner.write({ ...open, state: "waiting", seq: asks, seenSeq: open.seq })
  await expect
    .poll(async () => (await alerts()).slice(shown))
    .toEqual(["Thread left: Waits for you"])
  // A write of the mark waits up to 2s.
  await page.waitForTimeout(2_500)
  expect(seen()).toBe(open.seq)

  await mac(0, "unlocked")
  await expect.poll(seen).toBe(asks)
  expect((await alerts()).slice(shown)).toHaveLength(1)

  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false })
  await cdp.detach()
})

// "I left the Mac, the open thread asked a minute later, and neither the Mac nor
// my phone ever said so", also after a restart of the runner. The Mac still
// counted me as there, and a mark for that card ends the push for good. Value
// score: 80.
test("a thread that asks just after the owner left alerts when they count as away", async () => {
  const open = thread("gone", { state: "running" })
  runner.write(open)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  const before = listStreams()
  await page.goto(`app://app/threads/${open.id}`)
  await listFollows(before)
  const row = () => runner.threads.find((one) => one.id === open.id) ?? open
  const seen = () => row().seenSeq ?? 0
  await expect.poll(seen).toBe(open.seq)
  const shown = (await alerts()).length
  const quiet = () =>
    runner.requests.filter(
      ({ method, path, body }) =>
        method === "PUT" &&
        path === `/v1/threads/${open.id}/seen` &&
        body.includes('"quiet"'),
    ).length

  await mac(119, "unlocked")
  const holds = quiet()
  runner.write({ ...row(), state: "waiting", seq: open.seq + 1 })
  // The runner of the phone hears that the push has to wait.
  await expect.poll(quiet).toBeGreaterThan(holds)
  // A write of the mark waits up to 2s.
  await page.waitForTimeout(2_500)
  expect(seen()).toBe(open.seq)
  expect((await alerts()).slice(shown)).toEqual([])

  // The runner restarts in the wait, which cancels the card and cuts the turn.
  const at = Date.now()
  const subtype = "runner_restart_approval"
  runner.write({
    ...row(),
    state: "idle",
    stateSince: at,
    needsYou: true,
    seq: open.seq + 2,
    lastResult: { status: "deferred", subtype, turn: null, at },
  })
  await mac(120, "unlocked")
  await expect
    .poll(async () => (await alerts()).slice(shown))
    .toEqual([
      "Thread gone: The runner restarted while this turn waited for you.",
    ])
  await mac(0, "unlocked")
  await expect.poll(seen).toBe(open.seq + 2)

  // The next card finds the owner still there: an input marks it as seen.
  runner.write({ ...row(), state: "running", seq: open.seq + 3 })
  await expect.poll(seen).toBe(open.seq + 3)
  await mac(119, "unlocked")
  runner.write({ ...row(), state: "waiting", seq: open.seq + 4 })
  await page.waitForTimeout(1_500)
  await mac(0, "unlocked")
  await expect.poll(seen).toBe(open.seq + 4)
  await mac(120, "unlocked")
  await page.waitForTimeout(2_500)
  expect((await alerts()).slice(shown)).toHaveLength(1)

  await mac(0, "unlocked")
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false })
  await cdp.detach()
})

test("the badge stays after the last approval is answered", async () => {
  test.skip(
    process.platform !== "darwin",
    "Only macOS has a Dock. The unit test of the main process covers the badge on Linux.",
  )
  // No thread waits. A turn that a restart cut waits too, also while idle.
  for (const summary of runner.threads) {
    runner.write({ ...summary, state: "idle", lastResult: null })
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
