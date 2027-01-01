import { afterAll, expect, setSystemTime, spyOn, test } from "bun:test"

import { installElectron } from "../test/electron-mock"

installElectron()
const { powerMonitor } = await import("electron")
const { ownerFeature } = await import("./owner")

let seconds = 0
const clock = spyOn(performance, "now").mockImplementation(() => seconds * 1000)

afterAll(() => {
  clock.mockRestore()
  setSystemTime()
})

// "My Mac slept a minute after I left, it woke by itself, and my phone stayed
// quiet." The idle time of macOS may not count the sleep, so it says that the
// owner was here a moment ago.
test("a Mac that wakes with nobody there has no owner until new input", () => {
  let lastInput = 0
  const idle = () => Math.floor(seconds - lastInput)
  Object.assign(powerMonitor, {
    getSystemIdleTime: idle,
    getSystemIdleState: (threshold: number) =>
      idle() >= threshold ? "idle" : "active",
  })
  const context = { window: () => null, dataDir: "", hidden: true }
  const here = () => ownerFeature.handlers?.readOwner?.(context) !== null
  ownerFeature.start?.(context)

  seconds = 1000
  lastInput = seconds
  expect(here()).toBe(true)
  powerMonitor.emit("suspend")
  expect(here()).toBe(false)

  // The wake sets the idle time back to 0, and nobody comes.
  seconds = 5000
  powerMonitor.emit("resume")
  lastInput = seconds
  expect(here()).toBe(false)
  seconds = 5060
  expect(here()).toBe(false)

  // Nor does a wall clock that jumps an hour count as the owner.
  setSystemTime(new Date(Date.now() + 3_600_000))
  expect(here()).toBe(false)

  lastInput = seconds
  expect(here()).toBe(true)
})
