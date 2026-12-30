// The entry of the main process. It reads the environment and starts the
// shell. A feature goes in features.ts, not here.
//
// TILLER_DESKTOP_HIDDEN=1 is the test mode: the window never shows and the
// app has no Dock icon, so a check can drive the app with no window on the
// screen. TILLER_DESKTOP_DATA sets the data folder, so a check starts clean.
// TILLER_DESKTOP_DEBUG_PORT sets the debug port of a build that is not
// packaged (default 0: Chromium picks a free one). Chromium logs the port
// ("DevTools listening on ws://127.0.0.1:<port>/…") and writes it to the
// DevToolsActivePort file of the data folder.

import { app } from "electron"
import { join } from "node:path"

import { APP_NAME, DATA_FOLDER } from "../identity"
import { firstPath } from "./go"
import { registerScheme, start } from "./shell"
import { listenForLinks } from "./thread-links"

// The name of the menu and the Dock. Without it, Electron takes the name of
// desktop/package.json ("@jrnxf/tiller-desktop"). The data folder keeps its
// own name (DATA_FOLDER), set before any path read.
app.setName(APP_NAME)

const hidden = process.env.TILLER_DESKTOP_HIDDEN === "1"
const dataOverride = process.env.TILLER_DESKTOP_DATA
app.setPath(
  "userData",
  dataOverride !== undefined && dataOverride !== ""
    ? dataOverride
    : join(app.getPath("appData"), DATA_FOLDER),
)

// The debug port is for the dev build only.
const debug = !app.isPackaged
if (debug && !app.commandLine.hasSwitch("remote-debugging-port")) {
  app.commandLine.appendSwitch(
    "remote-debugging-port",
    process.env.TILLER_DESKTOP_DEBUG_PORT ?? "0",
  )
}

if (hidden && process.platform === "darwin") {
  app.setActivationPolicy("accessory")
  app.dock?.hide()
}

registerScheme()
listenForLinks({ hidden })

const root = app.getAppPath()
start({
  // The package keeps the web build in its Resources folder
  // (desktop/scripts/package.ts). A dev build reads web/dist of the checkout.
  webRoot: app.isPackaged
    ? join(process.resourcesPath, "web")
    : join(root, "..", "web", "dist"),
  preload: join(root, "dist", "preload.cjs"),
  dataDir: app.getPath("userData"),
  hidden,
  firstPath,
}).catch((error: unknown) => {
  console.error(`[shell] could not start: ${String(error)}`)
  app.exit(1)
})
