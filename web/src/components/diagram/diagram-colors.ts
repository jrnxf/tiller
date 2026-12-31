import * as React from "react"

import type { DiagramColors } from "./diagram-worker"

// Mermaid mixes colors itself and reads no `oklch()` and no variable, so each
// token becomes `#rrggbb` over the background of the box.
function readColors(): DiagramColors {
  const root = document.documentElement
  const style = getComputedStyle(root)
  const context = new OffscreenCanvas(1, 1).getContext("2d", {
    willReadFrequently: true,
  })
  const hex = (token: string, alpha = 1): string => {
    if (context === null) return "#808080"
    context.globalAlpha = 1
    for (const [name, part] of [
      ["--subtle", 1],
      [token, alpha],
    ] as const) {
      context.globalAlpha = part
      context.fillStyle = style.getPropertyValue(name).trim()
      context.fillRect(0, 0, 1, 1)
    }
    const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data
    return `#${[red, green, blue]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")}`
  }
  const dark = root.classList.contains("dark")
  const tint = dark ? 0.42 : 0.3
  return {
    dark,
    background: hex("--subtle"),
    node: hex(dark ? "--secondary" : "--bg"),
    soft: hex("--muted"),
    line: hex("--muted-fg", 0.55),
    text: hex("--fg"),
    muted: hex("--muted-fg"),
    fail: hex("--fail", tint),
    parts: [
      "--live-dot",
      "--pass-fill",
      "--attn-dot",
      "--model",
      "--fail",
      "--muted-fg",
    ].map((token) => hex(token, tint)),
  }
}

let colors: DiagramColors | null = null
const listeners = new Set<() => void>()
let observer: MutationObserver | null = null

function refresh() {
  const read = readColors()
  // The same object for the same colors, so nothing draws again.
  if (JSON.stringify(read) === JSON.stringify(colors)) return
  colors = read
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (observer === null) {
    // The theme is a class and an attribute of the root element.
    observer = new MutationObserver(refresh)
    observer.observe(document.documentElement, { attributes: true })
    refresh()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    observer?.disconnect()
    observer = null
  }
}

/** The colors of a diagram in the theme of the app now. */
export function useDiagramColors(): DiagramColors {
  return React.useSyncExternalStore(subscribe, () => (colors ??= readColors()))
}
