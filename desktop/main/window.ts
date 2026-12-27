// The one window (desktop shell spec, section 5.2).

import {
  BrowserWindow,
  screen,
  type BrowserWindowConstructorOptions,
  type Rectangle,
} from "electron"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const FILE = "window.json"

/** The size of the mocks, in points. */
export const FIRST_SIZE = { width: 1512, height: 945 } as const
export const LEAST_SIZE = { width: 960, height: 600 } as const

// The traffic lights sit in the top row of the thin sidebar, which is 52
// points tall, as each screen header (web/src/index.css starts its lockup
// after them). They are 12 points tall, so a top of 20 puts their center on
// the center line of that row.
export const TRAFFIC_LIGHTS = { x: 16, y: 20 } as const

/**
 * The size and place of the window while it is not maximized, and whether it
 * was maximized. A maximized window needs both: macOS goes back to the
 * smaller size when the user ends the maximize.
 */
type Place = Rectangle & { maximized: boolean }

/** The last place of the window, or null. */
function readPlace(dataDir: string): Place | null {
  try {
    const held = JSON.parse(
      readFileSync(join(dataDir, FILE), "utf8"),
    ) as Partial<Place>
    const { x, y, width, height } = held
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number"
    ) {
      return null
    }
    return { x, y, width, height, maximized: held.maximized === true }
  } catch {
    return null
  }
}

function writePlace(dataDir: string, place: Place): void {
  try {
    writeFileSync(join(dataDir, FILE), JSON.stringify(place))
  } catch (error) {
    console.warn(`[window] could not keep the place: ${String(error)}`)
  }
}

/** True when the rectangle overlaps a screen that is attached now. */
function onScreen(bounds: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: area }) => {
    const width =
      Math.min(bounds.x + bounds.width, area.x + area.width) -
      Math.max(bounds.x, area.x)
    const height =
      Math.min(bounds.y + bounds.height, area.y + area.height) -
      Math.max(bounds.y, area.y)
    return width >= 100 && height >= 44
  })
}

export function windowOptions(options: {
  background: string
  preload: string
  bounds: Rectangle | null
}): BrowserWindowConstructorOptions {
  const { bounds } = options
  const place =
    bounds === null
      ? FIRST_SIZE
      : {
          width: Math.max(bounds.width, LEAST_SIZE.width),
          height: Math.max(bounds.height, LEAST_SIZE.height),
          ...(onScreen(bounds) ? { x: bounds.x, y: bounds.y } : {}),
        }
  return {
    ...place,
    minWidth: LEAST_SIZE.width,
    minHeight: LEAST_SIZE.height,
    // It shows at `ready-to-show`, once the page has painted.
    show: false,
    titleBarStyle: "hidden",
    trafficLightPosition: TRAFFIC_LIGHTS,
    backgroundColor: options.background,
    webPreferences: {
      preload: options.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      spellcheck: false,
    },
  }
}

/**
 * Makes the window. Closing it hides it, and the web UI keeps running, until
 * the app quits. `hidden` keeps it hidden for good (the test mode).
 */
export function createWindow(options: {
  dataDir: string
  background: string
  preload: string
  hidden: boolean
  isQuitting: () => boolean
}): BrowserWindow {
  const place = readPlace(options.dataDir)
  const window = new BrowserWindow(
    windowOptions({
      background: options.background,
      preload: options.preload,
      bounds: place,
    }),
  )
  if (!options.hidden) {
    window.once("ready-to-show", () => {
      // A maximize shows the window too, so it waits for the first paint.
      if (place?.maximized === true) window.maximize()
      window.show()
    })
  }
  window.on("close", (event) => {
    writePlace(options.dataDir, {
      ...window.getNormalBounds(),
      maximized: window.isMaximized(),
    })
    if (options.isQuitting()) return
    event.preventDefault()
    window.hide()
  })
  return window
}
