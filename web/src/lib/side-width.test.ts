import { expect, test } from "bun:test"

import { clampWidth, closesAt, PANEL, SIDEBAR, sidebarRoom } from "./side-width"

// The bug: a drag, or a small window, leaves no room to read the chat, or
// closes the sidebar while the owner only makes it narrow.
test("a drag keeps each side in its limits and closes only near the edge", () => {
  const room = sidebarRoom(1440)
  expect(clampWidth(SIDEBAR, 2000, room)).toBe(740)
  expect(clampWidth(SIDEBAR, 100, room)).toBe(256)
  // A small window still gives the first width.
  expect(clampWidth(SIDEBAR, 400, sidebarRoom(800))).toBe(256)
  expect(clampWidth(PANEL, 900, 1200)).toBe(560)

  expect(closesAt(SIDEBAR, 100)).toBe(false)
  expect(closesAt(SIDEBAR, 40)).toBe(true)
})
