// The alerts and the Dock badge with a fake `electron` (desktop/test/electron-mock.ts). It
// runs on Linux in CI, where no Electron binary and no Dock exist.

import { afterAll, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FakeNotification, installElectron } from "../test/electron-mock"

const electron = installElectron()
const { start } = await import("./shell")

const dataDir = await mkdtemp(join(tmpdir(), "desktop-alerts-"))
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

beforeEach(() => {
  electron.reset()
})

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

// A badge that keeps the last count tells the owner that a thread waits when
// none does, and they stop trusting it.
test("the badge reads the needs-you count and clears at 0", async () => {
  await start({ webRoot: dataDir, preload: "/p.cjs", dataDir, hidden: true })
  const setNeedsYou = electron.handlers.get("shell:setNeedsYou")
  const set = (value: unknown) => setNeedsYou?.(fromApp, value)

  set({ count: 2, threads: [{ id: "a", title: "Fix the login form" }] })
  expect(electron.dock.getBadge()).toBe("2")

  expect(() => set({ count: -1, threads: [] })).toThrow()
  expect(electron.dock.getBadge()).toBe("2")

  set({ count: 0, threads: [] })
  expect(electron.dock.getBadge()).toBe("")
})

// "macOS blocks the alerts of tiller, and the history says that my reminder
// was sent." The runner counts only an alert that the system showed.
test("notify says whether the system showed the alert", async () => {
  await start({ webRoot: dataDir, preload: "/p.cjs", dataDir, hidden: true })
  const show = spyOn(FakeNotification.prototype, "show")
  const alert = {
    automation: "00000000-0000-4000-8000-0000000000a1",
    title: "Bank",
    line: "Call the bank.",
  }
  const answer = (event: string) => {
    show.mockImplementation(function (this: FakeNotification) {
      this.emit(event, {}, "not allowed")
    })
    return electron.handlers.get("shell:notify")?.(fromApp, alert)
  }
  try {
    expect(await answer("show")).toBe(true)
    expect(await answer("failed")).toBe(false)
  } finally {
    show.mockRestore()
  }
})
