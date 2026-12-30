// The flight of a board card: when a card changes column
// it flies there on a small arc, and the cards around it close the gap. The
// values are the defaults that the owner picked in the board review.
// FLIP on the Web Animations API: each commit measures the cards, and a
// card that moved starts from where it showed, so a second move in flight
// leaves from its place on the arc, not from the end of the first one.
import * as React from "react"

import { reducedMotion } from "@/hooks/use-media-query"

import type { BoardColumn } from "./columns"

const FLIGHT_MS = 420
const GAP_MS = Math.round(FLIGHT_MS * 0.7)
const ARC_PX = 18
const LIFT = 1.03
const TILT_DEG = 1.5
const GLOW_MS = 900
const STRONG = "cubic-bezier(0.23, 1, 0.32, 1)"

/** A spring with a little bounce, as `linear()` points (bounce 0.15). */
function springEasing(bounce: number): string {
  const zeta = Math.max(0.05, 1 - bounce * 1.6)
  const omega = 6.9 / Math.min(1, zeta)
  const damped = omega * Math.sqrt(Math.max(0, 1 - zeta * zeta))
  const points: string[] = []
  const steps = 48
  for (let step = 0; step <= steps; step++) {
    const t = step / steps
    const x =
      zeta < 1
        ? 1 -
          Math.exp(-zeta * omega * t) *
            (Math.cos(damped * t) +
              ((zeta * omega) / damped) * Math.sin(damped * t))
        : 1 - (1 + omega * t) * Math.exp(-omega * t)
    points.push(step === steps ? "1" : String(Math.round(x * 10_000) / 10_000))
  }
  return `linear(${points.join(", ")})`
}

const SPRING = springEasing(0.15)

const GLOW: Record<BoardColumn, string> = {
  need: "var(--attn-dot)",
  work: "var(--live-dot)",
  review: "var(--merged)",
  done: "var(--muted-foreground)",
  landed: "var(--pass)",
}

/**
 * The place of a card in its offset parent, which no transform and no
 * scroll changes, and that parent: a column body that scrolls, or the
 * board grid.
 */
type Placed = {
  x: number
  y: number
  column: BoardColumn
  parent: Element | null
}

/** The screen point of the content origin of an offset parent. */
function originOf(parent: Element | null): { x: number; y: number } {
  if (!(parent instanceof HTMLElement)) return { x: 0, y: 0 }
  const rect = parent.getBoundingClientRect()
  return {
    x: rect.left + parent.clientLeft - parent.scrollLeft,
    y: rect.top + parent.clientTop - parent.scrollTop,
  }
}

function translateOf(el: HTMLElement): { x: number; y: number } {
  // The rect with the running transform, less the rect without it: the
  // offset the card shows at this frame. It stops the running animations.
  const moved = el.getBoundingClientRect()
  for (const animation of el.getAnimations()) animation.cancel()
  const still = el.getBoundingClientRect()
  return { x: moved.left - still.left, y: moved.top - still.top }
}

/**
 * Animates the cards in `root` after each commit in which a card moved.
 * Each card has `data-card` (its id) and `data-column`. A card that changes
 * column flies as a copy in a fixed layer, so the edge of a column that
 * scrolls does not cut it; the card itself stays hidden in its place until
 * the copy lands. A commit that moved nothing (a clock tick or a scroll)
 * leaves the running animations alone.
 */
export function useCardFlight(root: React.RefObject<HTMLElement | null>) {
  const placed = React.useRef(new Map<string, Placed>())
  const copies = React.useRef(new Map<string, HTMLElement>())
  React.useEffect(() => {
    const live = copies.current
    return () => {
      for (const copy of live.values()) copy.remove()
      live.clear()
    }
  }, [])
  React.useLayoutEffect(() => {
    const box = root.current
    if (box === null) return
    const reduce = reducedMotion()
    const next = new Map<string, Placed>()
    for (const el of box.querySelectorAll<HTMLElement>("[data-card]")) {
      const id = el.dataset.card ?? ""
      const column = (el.dataset.column ?? "done") as BoardColumn
      const before = placed.current.get(id)
      const now: Placed = {
        x: el.offsetLeft,
        y: el.offsetTop,
        column,
        parent: el.offsetParent,
      }
      next.set(id, now)
      if (before === undefined) continue
      const same =
        before.column === column &&
        before.parent === now.parent &&
        before.x === now.x &&
        before.y === now.y
      if (same) continue
      if (before.parent === null || !before.parent.isConnected) continue
      const from = originOf(before.parent)
      const to = originOf(now.parent)
      // A copy in flight: the next move leaves from where the copy shows.
      const copy = copies.current.get(id)
      let dx: number
      let dy: number
      if (copy === undefined) {
        const shown = translateOf(el)
        dx = from.x + before.x + shown.x - (to.x + now.x)
        dy = from.y + before.y + shown.y - (to.y + now.y)
      } else {
        const rect = copy.getBoundingClientRect()
        const still = el.getBoundingClientRect()
        for (const animation of copy.getAnimations()) animation.cancel()
        dx = rect.left - still.left
        dy = rect.top - still.top
      }
      if (before.column !== column) {
        if (reduce) {
          el.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 200,
            easing: "ease",
          })
          continue
        }
        fly(el, id, column, dx, dy, box, copies.current)
      } else if (
        copy === undefined &&
        !reduce &&
        Math.abs(dx) + Math.abs(dy) > 0.5
      ) {
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px)` },
            { transform: "translate(0px, 0px)" },
          ],
          { duration: GAP_MS, easing: STRONG },
        )
      }
    }
    placed.current = next
  })
}

/** Flies a copy of `el` from (dx, dy) off its place to its place. */
function fly(
  el: HTMLElement,
  id: string,
  column: BoardColumn,
  dx: number,
  dy: number,
  layer: HTMLElement,
  copies: Map<string, HTMLElement>,
) {
  copies.get(id)?.remove()
  const rect = el.getBoundingClientRect()
  const copy = el.cloneNode(true) as HTMLElement
  copy.removeAttribute("data-card")
  copy.setAttribute("aria-hidden", "true")
  copy.inert = true
  Object.assign(copy.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: "0",
    zIndex: "50",
    pointerEvents: "none",
    visibility: "visible",
  })
  layer.append(copy)
  copies.set(id, copy)
  el.style.visibility = "hidden"
  const tilt = dx < 0 ? -TILT_DEG : TILT_DEG
  const flight = copy.animate(
    [
      {
        transform: `translate(${dx}px, ${dy}px) scale(1) rotate(0deg)`,
        boxShadow: "0 0 0 0 transparent",
      },
      {
        transform: `translate(${dx / 2}px, ${dy / 2 - ARC_PX}px) scale(${LIFT}) rotate(${tilt}deg)`,
        boxShadow: "var(--float-shadow)",
        offset: 0.5,
      },
      {
        transform: "translate(0px, 0px) scale(1) rotate(0deg)",
        boxShadow: "0 0 0 0 transparent",
      },
    ],
    { duration: FLIGHT_MS, easing: SPRING, fill: "forwards" },
  )
  const land = () => {
    copy.remove()
    // A later flight of the card took over: the card stays hidden for it.
    if (copies.get(id) !== copy) return
    copies.delete(id)
    el.style.visibility = ""
  }
  flight.addEventListener("cancel", land)
  flight.addEventListener("finish", () => {
    if (copies.get(id) !== copy) return
    land()
    el.animate(
      [
        { boxShadow: `0 0 0 2px ${GLOW[column]}` },
        { boxShadow: "0 0 0 2px transparent" },
      ],
      { duration: GLOW_MS, easing: "ease-in" },
    )
  })
}
