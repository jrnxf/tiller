// Starts the shell: the `app` scheme, the locks, the features and the one
// window. index.ts reads the environment and calls start().

import { app, protocol, session, type BrowserWindow } from "electron"

import { runnerBridge, runnerSocket } from "./bridge"
import { type ShellContext } from "./feature"
import { features } from "./features"
import { shellHubBridge } from "./hub"
import { registerHandlers } from "./ipc"
import { lockNavigation } from "./links"
import { lockPermissions } from "./permissions"
import { shellRemoteBridge } from "./remote"
import { shellRunnerWatch } from "./runner"
import { lockRunnerLoads } from "./runner-loads"
import { APP_SCHEME, appScheme } from "./scheme"
import { applyTheme, readTheme } from "./theme"
import { createWindow } from "./window"

export type ShellOptions = {
  /** The folder of the web build. */
  webRoot: string
  /** The bundled preload script. */
  preload: string
  /** The folder of the files of the shell. */
  dataDir: string
  /** The test mode: the window never shows. */
  hidden: boolean
  /** The path that the window loads first, read as it loads. Default `/`. */
  firstPath?: () => string
}

/** Must run before the app is ready. */
export function registerScheme(): void {
  // One origin for the page and the runner paths, so each fetch of the page
  // is same-origin. No `corsEnabled`: no other origin may load it.
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
      },
    },
  ])
}

export async function start(options: ShellOptions): Promise<BrowserWindow> {
  await app.whenReady()

  protocol.handle(
    APP_SCHEME,
    // The runner feature sets the reasons of the launch agent on the watch
    // that the bridge reads. The hub feature holds the pairing that the hub
    // bridge reads.
    appScheme(
      options.webRoot,
      runnerBridge(runnerSocket(), { watch: shellRunnerWatch }),
      shellHubBridge,
      shellRemoteBridge,
    ),
  )
  lockPermissions(session.defaultSession)
  lockRunnerLoads(session.defaultSession)
  // Each web contents gets the navigation lock as it is made: the window of
  // today, and any web contents that a later change adds.
  app.on("web-contents-created", (_event, contents) => {
    lockNavigation(contents)
  })

  let quitting = false
  app.on("before-quit", () => {
    quitting = true
  })

  const window = createWindow({
    dataDir: options.dataDir,
    background: applyTheme(readTheme(options.dataDir)),
    preload: options.preload,
    hidden: options.hidden,
    isQuitting: () => quitting,
  })

  const context: ShellContext = {
    window: () => (window.isDestroyed() ? null : window),
    dataDir: options.dataDir,
    hidden: options.hidden,
  }
  registerHandlers(features, context)
  for (const feature of features) feature.start?.(context)

  // A click on the Dock icon shows the window again.
  app.on("activate", () => {
    if (!options.hidden && !window.isDestroyed()) window.show()
  })

  await window.loadURL(`${APP_SCHEME}://app${options.firstPath?.() ?? "/"}`)
  return window
}
