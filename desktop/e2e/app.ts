// Starts the built shell for a hidden Electron check: the window never
// shows, the app has no Dock icon, and the data folder is new. Each spec
// file starts one app and keeps it for its tests.
//
// TILLER_DESKTOP_APP runs the checks on a package in place of the dev build:
// the path of the executable in the `.app` (desktop/scripts/package.ts), as
// `build/desktop/tiller-darwin-arm64/tiller.app/Contents/MacOS/tiller`.

import {
  _electron,
  type ElectronApplication,
  type Page,
} from "@playwright/test"
import { type ChildProcess } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hiddenElectronBinary } from "../scripts/electron-binary"

const desktop = join(import.meta.dirname, "..")

export type HiddenApp = {
  app: ElectronApplication
  /** The window, on the app origin. */
  page: Page
  /** The lines that the main process wrote. */
  logs: string[]
  /** Says that the app will quit on its own, so its quit prints no line. */
  expectQuit(): void
  /** Quits the app and removes its data folder. */
  close(): Promise<void>
}

/**
 * Starts the app. `env` adds to the environment, such as the socket of a
 * fake runner. `beforeWindow` runs in the main process before the window
 * is read, such as a stub of `shell.openExternal`.
 */
export async function startHiddenApp(
  options: {
    env?: Record<string, string>
    beforeWindow?: (app: ElectronApplication) => Promise<void>
  } = {},
): Promise<HiddenApp> {
  const dataDir = await mkdtemp(join(tmpdir(), "tiller-desktop-"))
  const packaged = process.env.TILLER_DESKTOP_APP
  const app = await _electron.launch({
    ...(packaged === undefined || packaged === ""
      ? { executablePath: await hiddenElectronBinary(), args: [desktop] }
      : { executablePath: packaged, args: [] }),
    env: {
      ...process.env,
      TILLER_DESKTOP_HIDDEN: "1",
      TILLER_DESKTOP_DATA: dataDir,
      // No check reaches the real runner of the Mac: with no fake runner,
      // the bridge points at a socket that does not exist.
      TILLER_DESKTOP_RUNNER_SOCKET: join(dataDir, "no-runner.sock"),
      ...options.env,
    },
  })
  // Read once: after a kill, Playwright's app.process() throws.
  const child = app.process()
  const logs: string[] = []
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) =>
      logs.push(...String(chunk).split("\n")),
    )
  }
  try {
    // The owner is at the Mac, so a thread in view counts as seen. No input
    // reaches the screen of a check, so after 2 minutes they would be away.
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.getSystemIdleState = () => "active"
      powerMonitor.getSystemIdleTime = () => 0
    })
    await options.beforeWindow?.(app)
  } catch (error) {
    // The caller gets no handle to close, so the app must not outlive it.
    await closeApp(app, child)
    await rm(dataDir, { recursive: true, force: true })
    throw error
  }
  const page = await app.firstWindow()
  await page.waitForURL("app://app/**")
  // A quit that the check did not ask for. The time lets a reader match it
  // with a command of another process. SIGTERM or a quit event give code 0,
  // a kill or a crash of the main process gives a signal.
  let closing = false
  page.once("close", () => {
    if (closing) return
    const at = new Date().toISOString()
    const report = () =>
      console.warn(
        `The hidden app closed outside close() at ${at}: code ${child.exitCode}, signal ${child.signalCode}.`,
      )
    if (child.exitCode !== null || child.signalCode !== null) report()
    else child.once("exit", report)
  })
  return {
    app,
    page,
    logs,
    expectQuit() {
      closing = true
    },
    async close() {
      closing = true
      await closeApp(app, child)
      await rm(dataDir, { recursive: true, force: true })
    },
  }
}

/**
 * Quits the app, in at most about 10s. Playwright's close ends when the
 * stdout and stderr of the app close. Each helper process (GPU, network,
 * renderer) holds them too, so the close waits for every one of them, not
 * only for the main process. On a starved CPU the native teardown can take
 * longer than the 30s hook limit, after every quit event has fired. The
 * limit runs from the start of the close: the page close event comes over
 * the debug connection, so it can come late too.
 */
async function closeApp(
  app: ElectronApplication,
  child: ChildProcess,
): Promise<void> {
  let closed = false
  child.once("close", () => {
    closed = true
  })
  const timer = setTimeout(() => {
    if (closed) return
    console.warn("Stopping hidden Electron that did not close in 10s.")
    stopGroup(child)
  }, 10_000)
  try {
    await app.close()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Stops the app and its helpers. Playwright starts the app as the leader of
 * its own process group. This stops that group the same way Playwright's own
 * kill stops it. A kill of the main process alone leaves a helper that is
 * still in its teardown: it holds the stdio of the app, so Playwright's
 * close does not end.
 */
function stopGroup(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  try {
    process.kill(-pid, "SIGKILL")
  } catch {
    // No group: the app was not the leader of one.
    child.kill("SIGKILL")
  }
}
