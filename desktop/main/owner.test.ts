import { afterAll, expect, setSystemTime, test } from "bun:test"

import { installElectron } from "../test/electron-mock"

installElectron()
const { powerMonitor } = await import("electron")
const { ownerFeature } = await import("./owner")

afterAll(() => setSystemTime())

// "My Mac slept a minute after I left, it woke by itself, and my phone stayed
// quiet." The idle time of macOS may not count the sleep, so it says that the
// owner was here a moment ago.
test("a Mac that wakes with nobody there has no owner until new input", () => {
  let lastInput = 0
  const idle = () => Math.floor((Date.now() - lastInput) / 1000)
  Object.assign(powerMonitor, {
    getSystemIdleTime: idle,
    getSystemIdleState: (threshold: number) =>
      idle() >= threshold ? "idle" : "active",
  })
  const context = { window: () => null, dataDir: "", hidden: true }
  const here = () => ownerFeature.handlers?.isOwnerHere?.(context)
  const at = (seconds: number) => setSystemTime(new Date(seconds * 1000))
  ownerFeature.start?.(context)

  at(1000)
  lastInput = Date.now()
  expect(here()).toBe(true)
  powerMonitor.emit("suspend")
  expect(here()).toBe(false)

  // The wake sets the idle time back to 0, and nobody comes.
  at(5000)
  powerMonitor.emit("resume")
  lastInput = Date.now()
  expect(here()).toBe(false)
  at(5060)
  expect(here()).toBe(false)

  lastInput = Date.now()
  expect(here()).toBe(true)
})
