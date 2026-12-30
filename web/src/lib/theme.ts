import * as React from "react"

import {
  DARK_THEMES,
  DEFAULT_DARK_THEME,
  type DarkTheme,
} from "../../../desktop/contract"
import { shell } from "./shell"

export type Theme = "system" | "light" | "dark"
export type { DarkTheme }

// public/theme.js reads the same keys before the first paint.
const storageKey = "theme"
const darkKey = "dark-theme"
const darkQuery = "(prefers-color-scheme: dark)"
// The colours of the browser bar. They match --background in index.css.
const lightBar = "#ffffff"
const darkBar: Record<DarkTheme, string> = {
  ink: "#0a0a0a",
  charcoal: "#181818",
  smoke: "#191919",
}

function read(): Theme {
  try {
    const held = localStorage.getItem(storageKey)
    if (held === "light" || held === "dark") return held
  } catch {
    // A blocked storage leaves the system theme.
  }
  return "system"
}

function readDark(): DarkTheme {
  try {
    const held = localStorage.getItem(darkKey)
    const found = DARK_THEMES.find((name) => name === held)
    if (found) return found
  } catch {
    // A blocked storage leaves the default dark theme.
  }
  return DEFAULT_DARK_THEME
}

let current: Theme = typeof window === "undefined" ? "system" : read()
let currentDark: DarkTheme =
  typeof window === "undefined" ? DEFAULT_DARK_THEME : readDark()
const listeners = new Set<() => void>()

/** Puts the class and the bar colour on the page. */
function apply() {
  const dark =
    current === "dark" ||
    (current === "system" && window.matchMedia(darkQuery).matches)
  const root = document.documentElement
  root.classList.toggle("dark", dark)
  root.dataset.darkTheme = currentDark
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  )) {
    meta.content = dark ? darkBar[currentDark] : lightBar
  }
}

/**
 * Sends the choice to the desktop shell, which keeps a copy of its own. At
 * the next start, it paints the window in the right theme before the page
 * loads (desktop shell spec, section 5.20).
 */
function tellShell() {
  shell?.setTheme(current, currentDark).catch(() => undefined)
}

if (typeof window !== "undefined") {
  apply()
  tellShell()
  // The system theme can change while the page is open.
  window.matchMedia(darkQuery).addEventListener("change", () => {
    if (current === "system") apply()
  })
  // A change in another tab comes here too.
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey && event.key !== darkKey) return
    current = read()
    currentDark = readDark()
    apply()
    tellShell()
    for (const listener of listeners) listener()
  })
}

export function setTheme(next: Theme) {
  current = next
  try {
    if (next === "system") localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, next)
  } catch {
    // The choice still holds for this page.
  }
  apply()
  tellShell()
  for (const listener of listeners) listener()
}

export function setDarkTheme(next: DarkTheme) {
  currentDark = next
  try {
    if (next === DEFAULT_DARK_THEME) localStorage.removeItem(darkKey)
    else localStorage.setItem(darkKey, next)
  } catch {
    // The choice still holds for this page.
  }
  apply()
  tellShell()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The theme choice of the owner: system, light or dark. */
export function useTheme(): Theme {
  return React.useSyncExternalStore(
    subscribe,
    () => current,
    () => "system",
  )
}

/** The dark theme of the owner: Ink, Charcoal or Smoke. */
export function useDarkTheme(): DarkTheme {
  return React.useSyncExternalStore(
    subscribe,
    () => currentDark,
    () => DEFAULT_DARK_THEME,
  )
}
