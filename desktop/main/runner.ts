// The runner of this Mac, as the shell drives it (desktop shell spec 5.5,
// 5.6 and 5.14, issue 15). The functions of runner issue 07
// (`runner/launchd/`) install, start, stop, remove, watch and update the
// launch agent. The shell runs no `launchctl` of its own: it calls them, and
// turns what they report into the reasons of the bridge (runner-watch.ts)
// and the runner update state of the preload.
//
// Only a package drives the launch agent: it carries the runner binary
// (desktop/scripts/package.ts). A dev build, and any check that points the
// bridge at a fake runner (TILLER_DESKTOP_RUNNER_SOCKET), call none of these
// functions, so no check can load the launch agent of the Mac.

import {
  defaultLogFolder,
  FilesLeftError,
  LOG_FILE,
  makeLaunchAgent,
  type AgentStatus,
  type LaunchAgent,
  type RemovedFlag,
  type UpdateResult,
} from "@jrnxf/tiller/runner/launchd"
import { app, shell } from "electron"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { channelOf, type RunnerUpdateState } from "../contract"
import { APP_ID } from "../identity"
import { RUNNER_SOCKET, runnerSocket } from "./bridge"
import { type Feature } from "./feature"
import { runnerWatch, type RunnerWatch } from "./runner-watch"
import { saveSync } from "./save"

/** The one state of the runner socket: the bridge and this feature share it. */
export const shellRunnerWatch: RunnerWatch = runnerWatch()

/** The runner binary in the Resources folder of a package. */
export const BUNDLED_RUNNER = ["runner", "tiller-runner"] as const

/** The file of the shell that keeps "the owner removed the runner". */
export const REMOVED_FILE = "runner.json"

const NO_UPDATE: RunnerUpdateState = { state: "none" }

export type RunnerControl = {
  /** At each start of the app: `ensure()`, `watch()`, then the update. */
  boot(): Promise<void>
  start(): Promise<void>
  stop(): Promise<void>
  remove(): Promise<void>
  /** The ask of the owner: the update stops its wait for the turns. */
  updateNow(): void
  update(): RunnerUpdateState
}

export type RunnerControlOptions = {
  /** Null in a build with no runner binary: each call does nothing. */
  agent: LaunchAgent | null
  removed: RemovedFlag
  watch: RunnerWatch
  /** Each change of the runner update state, for the window. */
  onUpdate(state: RunnerUpdateState): void
}

/** No Electron here, so a test drives it with a fake of `runner/launchd/`. */
export function runnerControl(options: RunnerControlOptions): RunnerControl {
  const { agent, removed, watch } = options
  /**
   * The stops and removes of the owner that run now. While one runs,
   * `stopping` stands, and the end of the last one sets the next reason.
   */
  let stops = 0
  /** The update restarts the runner: a `starting` stays `updating`. */
  let updating = false
  /**
   * The last status that the agent gave. A stop that fails and the end of
   * an act show it again, and an update never shows `updating` on a
   * runner that is down.
   */
  let last: AgentStatus | null = null
  let watching = false
  let update: RunnerUpdateState = NO_UPDATE
  let asked: (() => void) | null = null

  function downReason() {
    return removed.get() ? "removed" : "not-running"
  }

  function show(status: AgentStatus) {
    last = status
    if (stops > 0) return
    if (status === "up") watch.set(null)
    else if (status === "starting") {
      if (!updating) watch.set("starting")
    } else watch.set(downReason())
  }

  /** A stop or a remove of the owner, one count each. */
  async function stopping(act: () => Promise<void>, what: "stop" | "remove") {
    stops += 1
    watch.set("stopping")
    try {
      await act()
      last = "down"
    } catch (error) {
      console.error(`[runner] could not ${what} the runner.`, error)
      // A failed stop or remove: the runner can still run, so the last
      // status of the agent stands. A remove that took the runner down and
      // left only files behind shows it down: its watch has ended, so
      // nothing else corrects the status.
      if (error instanceof FilesLeftError) last = "down"
    } finally {
      stops -= 1
      if (stops === 0) show(last ?? "down")
    }
  }

  function follow(agent: LaunchAgent) {
    if (watching) return
    watching = true
    agent.watch(show)
  }

  function setUpdate(next: RunnerUpdateState) {
    update = next
    options.onUpdate(next)
  }

  function afterUpdate(result: UpdateResult) {
    if (result === "up" || result === "current") last = "up"
    else if (result === "starting") last = "starting"
    else last = "down"
    // A stop that waited for the update sets the reason at its own end.
    if (stops > 0) return
    if (last === "up") watch.set(null)
    else if (last === "starting") watch.set("starting")
    else watch.set(downReason())
  }

  async function runUpdate(agent: LaunchAgent) {
    const ask = Promise.withResolvers<void>()
    asked = ask.resolve
    try {
      const result = await agent.update({
        asked: ask.promise,
        onPhase(phase) {
          if (phase === "waiting") {
            setUpdate({ state: "waiting-for-turns" })
            return
          }
          // A stop in the wait: the update only puts the files in place.
          if (stops === 0 && last !== "down") {
            updating = true
            watch.set("updating")
          }
          setUpdate({ state: "updating" })
        },
      })
      console.log(`[runner] update: ${result}`)
      if (updating) afterUpdate(result)
    } catch (error) {
      console.error("[runner] the update failed.", error)
      if (updating) {
        last = "down"
        if (stops === 0) watch.set(downReason())
      }
    } finally {
      updating = false
      if (asked === ask.resolve) asked = null
      setUpdate(NO_UPDATE)
    }
  }

  return {
    async boot() {
      if (agent === null) return
      // The owner removed the runner: no `ensure()`, no update, no watch
      // until the owner installs it again (runner issue 07, item 4).
      if (removed.get()) {
        watch.set("removed")
        // A remove that the app did not finish (a quit, or a failed step)
        // can leave the agent enabled, and launchd then starts the runner
        // at each login. Each step of `uninstall()` is safe to repeat.
        try {
          await agent.uninstall()
        } catch (error) {
          console.error("[runner] could not finish the remove.", error)
        }
        return
      }
      watch.set("starting")
      try {
        show(await agent.ensure())
      } catch (error) {
        console.error("[runner] could not start the runner.", error)
        last = "down"
        watch.set(downReason())
      }
      follow(agent)
      await runUpdate(agent)
    },

    async start() {
      if (agent === null) {
        console.log("[runner] this build carries no runner to start")
        return
      }
      // A start during a stop keeps "stopping", and during an update keeps
      // "updating" (issue 15, item 6).
      if (stops === 0 && !updating) watch.set("starting")
      try {
        show(await agent.start())
      } catch (error) {
        console.error("[runner] could not start the runner.", error)
        last = "down"
        watch.set(downReason())
      }
      // A start after a remove at the last start of the app: the watch was
      // never opened. After a remove in this run, `start()` opens it again.
      follow(agent)
    },

    async stop() {
      if (agent === null) return
      await stopping(() => agent.stop(), "stop")
    },

    async remove() {
      if (agent === null) return
      // A failed remove keeps the flag set: the owner can remove again or
      // start.
      await stopping(() => agent.uninstall(), "remove")
    },

    updateNow() {
      asked?.()
    },

    update: () => update,
  }
}

/**
 * "The owner removed the runner", kept in the data folder of the shell. Only
 * a missing file means "not removed": a file that cannot be read or parsed
 * reads as removed. A wrong "removed" costs the owner one click on "Install
 * the runner". A wrong "not removed" runs the runner at each login again,
 * against the owner's wish.
 */
export function removedFlag(dataDir: string): RemovedFlag {
  const file = join(dataDir, REMOVED_FILE)
  return {
    get() {
      let text: string
      try {
        text = readFileSync(file, "utf8")
      } catch (error) {
        if (isMissing(error)) return false
        console.error("[runner] could not read the removed mark.", error)
        return true
      }
      try {
        const saved = JSON.parse(text) as unknown
        if (typeof saved === "object" && saved !== null && "removed" in saved) {
          return saved.removed !== false
        }
      } catch (error) {
        console.error("[runner] the removed mark is not valid.", error)
      }
      return true
    },
    set(value) {
      saveSync(file, `${JSON.stringify({ removed: value })}\n`)
    },
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  )
}

/**
 * The launch agent, or null when this app must not drive it: a dev build,
 * a package with no runner binary, or a check on a fake runner.
 */
function launchAgentOf(removed: RemovedFlag): LaunchAgent | null {
  if (!app.isPackaged || runnerSocket() !== RUNNER_SOCKET) return null
  // A hidden check, or a run on a data folder of its own, must not drive the
  // launch agent of the Mac: it would not see the owner's removed mark.
  if (process.env.TILLER_DESKTOP_HIDDEN === "1") return null
  if (process.env.TILLER_DESKTOP_DATA !== undefined) return null
  const bundled = join(process.resourcesPath, ...BUNDLED_RUNNER)
  if (!existsSync(bundled)) return null
  return makeLaunchAgent({ bundled, removed, bundleId: APP_ID })
}

/** "Show in Finder" of the runner log (runner issue 07, item 6). */
function showRunnerLog() {
  // A build with no runner of its own has no log to show.
  if (!hasAgent) return
  const folder = defaultLogFolder()
  const file = join(folder, LOG_FILE)
  // A runner that never ran has no log yet: then the folder, if it exists.
  if (existsSync(file)) shell.showItemInFolder(file)
  else if (existsSync(folder)) shell.showItemInFolder(folder)
}

let control: RunnerControl | null = null
let hasAgent = false

export const runnerFeature: Feature = {
  name: "runner",
  handlers: {
    startRunner: () => control?.start(),
    stopRunner: () => control?.stop(),
    removeRunner: () => control?.remove(),
    getRunnerUpdate: () => control?.update() ?? NO_UPDATE,
    updateRunnerNow: () => control?.updateNow(),
    showRunnerLog: () => showRunnerLog(),
  },
  start(context) {
    const removed = removedFlag(context.dataDir)
    const agent = launchAgentOf(removed)
    hasAgent = agent !== null
    control = runnerControl({
      agent,
      removed,
      watch: shellRunnerWatch,
      onUpdate(state) {
        context.window()?.webContents.send(channelOf("onRunnerUpdate"), state)
      },
    })
    void control.boot()
  },
}
