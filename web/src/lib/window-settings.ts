// The settings that live in the window of the shell (desktop shell spec 5.14,
// issue 10): the two Mac alert switches and the key of the global shortcut.
// The window decides when to alert (spec 5.18), and it sends the key to the
// main process at each load, so the main process keeps neither.
import * as React from "react"
import { z } from "zod"

/** "Alert on this Mac when a turn ends". */
export type TurnEndAlert = "background" | "always" | "never"

export type WindowSettings = {
  /** "Alert on this Mac when a thread needs you". */
  alertNeedsYou: boolean
  alertTurnEnd: TurnEndAlert
  /** The accelerator of the global shortcut, or null for off. */
  shortcut: string | null
}

/** The owner's answers of 2026-12-20 (spec section 7, item 2). */
export const DEFAULT_WINDOW_SETTINGS: WindowSettings = {
  alertNeedsYou: true,
  alertTurnEnd: "background",
  shortcut: null,
}

const KEY = "tiller.window-settings.v1"

const schema = z.object({
  alertNeedsYou: z.boolean().catch(true),
  alertTurnEnd: z.enum(["background", "always", "never"]).catch("background"),
  shortcut: z.string().min(1).nullable().catch(null),
})

function read(): WindowSettings {
  try {
    const text = localStorage.getItem(KEY)
    if (text === null) return DEFAULT_WINDOW_SETTINGS
    const parsed = schema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : DEFAULT_WINDOW_SETTINGS
  } catch {
    return DEFAULT_WINDOW_SETTINGS
  }
}

let current: WindowSettings =
  typeof window === "undefined" ? DEFAULT_WINDOW_SETTINGS : read()
const listeners = new Set<() => void>()

/** The settings now. */
export function windowSettings(): WindowSettings {
  return current
}

/** Changes some settings, for this page and the next load. */
export function setWindowSettings(change: Partial<WindowSettings>): void {
  current = { ...current, ...change }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    // A blocked store: the settings hold for this page.
  }
  for (const listener of listeners) listener()
}

/** Calls the listener after each change. Returns the stop. */
export function followWindowSettings(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useWindowSettings(): WindowSettings {
  return React.useSyncExternalStore(
    followWindowSettings,
    windowSettings,
    () => DEFAULT_WINDOW_SETTINGS,
  )
}
