// The theme copy (desktop shell spec, section 5.20). The theme lives in the
// localStorage of the window, which the main process cannot read before the
// window exists. So the main process keeps a copy in a file of its own. At
// start it reads the copy, sets `nativeTheme.themeSource`, and gives the
// window the `--page` color of the scheme, so no white flash shows before the
// web UI paints. The window writes the copy on each change, through
// setTheme() of the preload.

import { nativeTheme } from "electron"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  DARK_PAGE_COLORS,
  DARK_THEMES,
  DEFAULT_DARK_THEME,
  type DarkTheme,
  type Theme,
} from "../contract"
import { type Feature, type ShellContext } from "./feature"
import { save } from "./save"

const FILE = "theme.json"

// `--page` of the light Graphite tokens, oklch(0.975 0 0), in sRGB. The dark
// page color comes from the dark theme (DARK_PAGE_COLORS of the contract).
const LIGHT_PAGE_COLOR = "#f7f7f7"

/** The theme copy: the theme and the dark theme. */
export type ThemeCopy = { theme: Theme; dark: DarkTheme }

// The dark theme of the copy, for a change of the system scheme.
let dark: DarkTheme = DEFAULT_DARK_THEME

/** The page color of the scheme that shows now. */
function pageColor(): string {
  return nativeTheme.shouldUseDarkColors
    ? DARK_PAGE_COLORS[dark]
    : LIGHT_PAGE_COLOR
}

export function isTheme(value: unknown): value is Theme {
  return value === "system" || value === "light" || value === "dark"
}

function isDarkTheme(value: unknown): value is DarkTheme {
  return DARK_THEMES.some((name) => name === value)
}

/** The theme copy. A missing or wrong value reads as its default. */
export function readTheme(dataDir: string): ThemeCopy {
  try {
    const held = JSON.parse(readFileSync(join(dataDir, FILE), "utf8")) as {
      theme?: unknown
      dark?: unknown
    }
    return {
      theme: isTheme(held.theme) ? held.theme : "system",
      dark: isDarkTheme(held.dark) ? held.dark : DEFAULT_DARK_THEME,
    }
  } catch {
    return { theme: "system", dark: DEFAULT_DARK_THEME }
  }
}

/** Sets the theme of the menus and the title area. Gives the page color. */
export function applyTheme(copy: ThemeCopy): string {
  dark = copy.dark
  nativeTheme.themeSource = copy.theme
  return pageColor()
}

// The writes go one after another through one chain, so two quick changes
// cannot land out of order. A crash mid-write leaves the old copy whole.
let writes: Promise<void> = Promise.resolve()

function writeTheme(dataDir: string, copy: ThemeCopy): Promise<void> {
  const file = join(dataDir, FILE)
  const write = writes.then(() => save(file, JSON.stringify(copy)))
  // A failed write must not stop the next one.
  writes = write.catch(() => undefined)
  return write
}

async function setTheme(
  context: ShellContext,
  theme: unknown,
  darkTheme: unknown,
): Promise<void> {
  if (!isTheme(theme)) throw new Error("A theme is system, light or dark.")
  // A web UI from before the dark themes sends no dark theme: keep the one
  // of the copy.
  const copy = { theme, dark: isDarkTheme(darkTheme) ? darkTheme : dark }
  context.window()?.setBackgroundColor(applyTheme(copy))
  await writeTheme(context.dataDir, copy)
}

export const themeFeature: Feature = {
  name: "theme",
  handlers: { setTheme },
  start(context) {
    // The system scheme can change while the app runs.
    nativeTheme.on("updated", () => {
      context.window()?.setBackgroundColor(pageColor())
    })
  },
}
