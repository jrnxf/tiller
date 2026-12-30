// The update of the app (desktop shell spec 5.21, issue 14): the state
// (none, downloading, ready), getUpdate(), onUpdate() and restartToUpdate()
// of the preload. The window shows "Restart to update" in the foot of the
// sidebar when the state is ready. The app menu (menus.ts) holds "Check for
// updates" and "Restart to update", through checkForUpdates() and
// restartToUpdate() below.
//
// The feed is a port. The real feed, its signature and the notarization are
// out of the UI build (spec section 10), so the only feeds are "none" and
// the fake. TILLER_DESKTOP_UPDATE_FEED picks the fake:
//
//   fake:ready        downloads for a moment, then has an update ready
//   fake:downloading  stays at downloading
//   fake:none         finds no update
//
// A restart to update quits the app only. The runner is its own program
// (runner spec section 6, item 2), so no turn is cut. A newer runner inside
// the new app goes through the runner update of runner issue 07, which waits
// until no turn runs.

import { app } from "electron"

import { channelOf, type UpdateState } from "../contract"
import { type Feature, type ShellContext } from "./feature"

/** The port of a feed of updates. */
export type UpdateFeed = {
  /** Looks for an update. Each change of the state goes to `report`. */
  check(report: (state: UpdateState) => void): void
  /** Quits the app and puts the ready update in place. */
  install(context: ShellContext): void
}

/** The feed of a build with no feed: never an update. */
export const noFeed: UpdateFeed = {
  check(report) {
    report({ state: "none" })
  },
  install() {},
}

/** The version that the fake feed offers. */
export const FAKE_VERSION = "0.0.0-fake"

/** How long the fake feed downloads. */
const FAKE_DOWNLOAD_MS = 300

/**
 * The fake feed. Its install quits the app as a real one does. It starts the
 * app again, as a real install does, except in the test mode, so a check
 * leaves no app behind.
 */
export function fakeFeed(end: UpdateState["state"]): UpdateFeed {
  return {
    check(report) {
      if (end === "none") {
        report({ state: "none" })
        return
      }
      report({ state: "downloading" })
      if (end === "downloading") return
      setTimeout(() => {
        report({ state: "ready", version: FAKE_VERSION })
      }, FAKE_DOWNLOAD_MS)
    },
    install(context) {
      // The new process must not inherit the fake feed, or the row comes back.
      delete process.env.TILLER_DESKTOP_UPDATE_FEED
      if (!context.hidden) app.relaunch()
      app.quit()
    },
  }
}

/** The feed that the environment names. */
export function feedOf(value: string | undefined): UpdateFeed {
  switch (value) {
    case "fake:ready":
      return fakeFeed("ready")
    case "fake:downloading":
      return fakeFeed("downloading")
    case "fake:none":
      return fakeFeed("none")
    default:
      return noFeed
  }
}

const feed = feedOf(process.env.TILLER_DESKTOP_UPDATE_FEED)
let state: UpdateState = { state: "none" }
let context: ShellContext | null = null
const watchers = new Set<(state: UpdateState) => void>()

/** Calls `watcher` on each change of the state. The app menu rebuilds. */
export function watchUpdate(watcher: (state: UpdateState) => void): () => void {
  watchers.add(watcher)
  return () => watchers.delete(watcher)
}

function report(next: UpdateState): void {
  // A ready update stays ready: a later check cannot take it back.
  if (state.state === "ready") return
  state = next
  console.log(`[update] ${next.state}`)
  context?.window()?.webContents.send(channelOf("onUpdate"), next)
  for (const watcher of watchers) watcher(next)
}

/** The state now. The app menu reads it. */
export function updateNow(): UpdateState {
  return state
}

/** "Check for updates" of the app menu. */
export function checkForUpdates(): void {
  if (state.state !== "none") return
  feed.check(report)
}

/** Quits and puts the update in place. No update ready: nothing. */
export function restartToUpdate(): void {
  if (state.state !== "ready" || context === null) return
  console.log(`[update] restart to ${state.version}`)
  feed.install(context)
}

export const updateFeature: Feature = {
  name: "update",
  handlers: {
    getUpdate: () => state,
    restartToUpdate: () => restartToUpdate(),
  },
  start(shell) {
    context = shell
    checkForUpdates()
  },
}
