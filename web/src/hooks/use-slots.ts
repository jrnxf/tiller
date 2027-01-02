// The slides of the slots of an editor, such as the fields of a sidebar row
// and the lines of the details card.
import * as React from "react"

import { reducedMotion } from "@/hooks/use-media-query"

/** The time of a slide while a drag goes on, and after a menu command. */
export const DRAG_SLIDE_MS = 140
export const MENU_SLIDE_MS = 260
const SLIDE_EASE = "cubic-bezier(0.2, 0, 0, 1)"

/** A pointer this far out of the box of the slots, in px, removes the slot. */
const OUT = 28

/** Whether the pointer is far enough out of a box to remove what it holds. */
export const isOut = (rect: DOMRect, x: number, y: number): boolean =>
  x < rect.left - OUT ||
  x > rect.right + OUT ||
  y < rect.top - OUT ||
  y > rect.bottom + OUT

/**
 * The slots and the "+" buttons by their key, and the slide of each one from
 * its last place to its new one.
 */
export function useSlots() {
  const nodes = React.useRef(new Map<string, HTMLElement>())
  const slides = React.useRef(new Map<string, Animation>())
  const from = React.useRef<{
    rects: ReadonlyMap<string, DOMRect>
    ms: number
    /** The slot that moves over the others. */
    top: string | null
  } | null>(null)
  /** Keeps the places of now. The next render slides from them. */
  const keep = (ms: number, top: string | null = null) => {
    if (reducedMotion()) return
    from.current = {
      rects: new Map(
        [...nodes.current].map(([key, node]) => [
          key,
          node.getBoundingClientRect(),
        ]),
      ),
      ms,
      top,
    }
  }
  React.useLayoutEffect(() => {
    const before = from.current
    if (before === null) return
    from.current = null
    for (const slide of slides.current.values()) slide.cancel()
    slides.current.clear()
    for (const [key, node] of nodes.current) {
      const old = before.rects.get(key)
      const { left, top } = node.getBoundingClientRect()
      const x = (old?.left ?? left) - left
      const y = (old?.top ?? top) - top
      if (old !== undefined && x === 0 && y === 0) continue
      const zIndex = key === before.top ? 1 : 0
      slides.current.set(
        key,
        node.animate(
          old === undefined
            ? [{ opacity: 0, transform: "scale(0.8)" }, {}]
            : [
                { transform: `translate(${x}px, ${y}px)`, zIndex },
                { transform: "none", zIndex },
              ],
          { duration: before.ms, easing: SLIDE_EASE },
        ),
      )
    }
  })
  const setNode = (key: string, node: HTMLElement | null) => {
    if (node === null) nodes.current.delete(key)
    else nodes.current.set(key, node)
  }
  return { nodes, keep, setNode }
}
