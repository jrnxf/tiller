// isOwnerHere() of the preload (automations spec 5.6). A window can have the
// focus on a Mac that nobody uses, so the window asks before it says that the
// owner saw a reminder.

import { powerMonitor } from "electron"

import { type Feature } from "./feature"

/** A Mac with no input for this long is one that the owner left. */
const AWAY_AFTER_SECONDS = 2 * 60

/**
 * The owner used this Mac in the last 2 minutes, and its screen is not locked.
 * One call reads both: Electron gives `locked` first, then `idle` from the
 * time of `getSystemIdleTime`. On macOS a running screen saver is `locked`
 * too. Electron hears of a lock from its own start on, so for an earlier lock
 * only the idle time counts. Each state but `active` counts as away.
 */
function isOwnerHere(): boolean {
  return powerMonitor.getSystemIdleState(AWAY_AFTER_SECONDS) === "active"
}

export const ownerFeature: Feature = {
  name: "owner",
  handlers: { isOwnerHere },
}
