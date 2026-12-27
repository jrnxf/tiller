// The width of a side of the window: the sidebar at the left and the thread
// panel at the right. The owner drags an edge, and this device keeps the
// width. The limits follow T3 Code: a least width for each side, and room
// that the chat keeps.
import { recall, remember } from "./remember"

export type Side = {
  /** The key of the kept width in the storage of the browser. */
  key: string
  initial: number
  min: number
  max: number
}

export const SIDEBAR: Side = {
  key: "tiller:sidebar-width",
  initial: 256,
  min: 208,
  max: Number.POSITIVE_INFINITY,
}

export const PANEL: Side = {
  key: "tiller:panel-width",
  initial: 300,
  min: 260,
  max: 560,
}

/** The width that the chat keeps between the two sides. */
export const CHAT_MIN = 400

/**
 * A drag closes the sidebar when it leaves less than this share of the least
 * width, as in T3 Code.
 */
const CLOSE_SHARE = 0.25

/** The kept width of a side, or its first width. */
export function readWidth(side: Side): number {
  const kept = recall<unknown>(side.key)
  return typeof kept === "number" && kept >= side.min && kept <= side.max
    ? kept
    : side.initial
}

export function writeWidth(side: Side, width: number): void {
  remember(side.key, width)
}

/**
 * The width inside the limits of a side. `room` is what the window leaves
 * for it. A side always gets its first width, so a small window changes
 * nothing that the owner did not drag.
 */
export function clampWidth(side: Side, width: number, room: number): number {
  const max = Math.min(side.max, Math.max(side.initial, room))
  return Math.round(Math.min(Math.max(width, side.min), max))
}

/** Whether a drag of the edge to this width closes the side. */
export function closesAt(side: Side, width: number): boolean {
  return width < side.min * CLOSE_SHARE
}

/** The room of the sidebar: the window less the chat and a first panel. */
export function sidebarRoom(windowWidth: number): number {
  return windowWidth - CHAT_MIN - PANEL.initial
}

/**
 * The CSS width of a side. The limit is in the CSS, so a window that gets
 * smaller narrows the side at once, and a larger one gives the width back.
 */
export function cssWidth(side: Side, width: number, room: string): string {
  return `min(${width}px, max(${side.initial}px, ${room}))`
}

export const SIDEBAR_ROOM_CSS = `100vw - ${CHAT_MIN + PANEL.initial}px`
export const PANEL_ROOM_CSS = `100% - ${CHAT_MIN}px`
