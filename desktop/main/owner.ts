// isOwnerHere() of the preload (automations spec 5.6). A window can have the
// focus on a Mac that nobody uses, so the window asks before it says that the
// owner saw a reminder or a thread.

import { powerMonitor } from "electron"

import { type Feature } from "./feature"

/** A Mac with no input for this long is one that the owner left. */
const AWAY_AFTER_SECONDS = 2 * 60

/**
 * An input counts as one after the wake from this many seconds on. The idle
 * time is in whole seconds, and the wake itself can set it back to 0.
 */
const WAKE_SLACK_SECONDS = 3

/**
 * The sleep that no input has ended yet: null for none, and `wokeAt` is null
 * while the Mac sleeps. A Mac can wake with nobody there, and it is not known
 * whether its idle time counts the sleep.
 */
let slept: { wokeAt: number | null } | null = null

/**
 * The seconds of a clock that only goes forward. A change of the time of the
 * Mac does not move it. In the main process on macOS it is
 * `mach_continuous_time`, which counts the sleep too (Node.js of Electron 45).
 */
const clock = () => performance.now() / 1000

/** True from a sleep until the first input after it. */
function isAsleepSinceInput(): boolean {
  if (slept === null) return false
  if (slept.wokeAt === null) return true
  const awake = clock() - slept.wokeAt
  if (powerMonitor.getSystemIdleTime() + WAKE_SLACK_SECONDS > awake) return true
  slept = null
  return false
}

/**
 * The owner used this Mac in the last 2 minutes, and its screen is not locked.
 * One call reads both: Electron gives `locked` first, then `idle` from the
 * time of `getSystemIdleTime`. On macOS a running screen saver is `locked`
 * too. Electron hears of a lock from its own start on, so for an earlier lock
 * only the idle time counts. Each state but `active` counts as away. So does a
 * wake from sleep until new input.
 */
function isOwnerHere(): boolean {
  return (
    !isAsleepSinceInput() &&
    powerMonitor.getSystemIdleState(AWAY_AFTER_SECONDS) === "active"
  )
}

export const ownerFeature: Feature = {
  name: "owner",
  handlers: { isOwnerHere },
  start() {
    powerMonitor.on("suspend", () => {
      slept = { wokeAt: null }
    })
    powerMonitor.on("resume", () => {
      slept = { wokeAt: clock() }
    })
  },
}
