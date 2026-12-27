import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"

import {
  APP_ICONS,
  DARK_THEMES,
  DEFAULT_DARK_THEME,
} from "../../desktop/contract"

// public/theme.js is a plain script that runs before the first paint, with
// no build step, so it cannot import APP_ICONS and holds its own list. The
// test runs it against a fake page for each icon.
const source = readFileSync(
  new URL("../public/theme.js", import.meta.url),
  "utf8",
)

/** Runs theme.js with these saved keys. Gives the favicon and the root data. */
function runThemeScript(saved: Record<string, string>) {
  const link = { href: "/favicon.svg" }
  const dataset: Record<string, string> = {}
  const run = new Function("document", "localStorage", "window", source) as (
    document: unknown,
    localStorage: unknown,
    window: unknown,
  ) => void
  run(
    {
      documentElement: { classList: { toggle: () => undefined }, dataset },
      querySelector: () => link,
    },
    { getItem: (key: string) => saved[key] ?? null },
    { matchMedia: () => ({ matches: false }) },
  )
  return { favicon: link.href, dataset }
}

// The bug: a new icon in the list that theme.js does not know shows the
// default favicon at each load before the app puts the saved one back.
test("theme.js sets the favicon of each icon but the default before the first paint", () => {
  for (const icon of APP_ICONS.filter((name) => name !== "dark-on-green")) {
    const href = runThemeScript({ "app-icon": icon }).favicon
    expect(href).not.toBe("/favicon.svg")
    expect(existsSync(new URL(`../public${href}`, import.meta.url))).toBe(true)
  }
})

// The bug: a dark theme that theme.js does not know paints the default dark
// theme at each load, then the app swaps in the saved one.
test("theme.js sets each dark theme before the first paint", () => {
  expect(runThemeScript({}).dataset.darkTheme).toBe(DEFAULT_DARK_THEME)
  for (const dark of DARK_THEMES) {
    expect(runThemeScript({ "dark-theme": dark }).dataset.darkTheme).toBe(dark)
  }
})
