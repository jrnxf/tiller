// The flight of a board card (a throwaway demo): when a card changes column
// it flies there on a small arc, and the cards around it close the gap. The
// values are the defaults of the motion playground of the board review.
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
  landed: "var(--pass)",
}

/** The place of a card in the board, which no transform changes. */
type Placed = { x: number; y: number; column: BoardColumn }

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
 * Each card has `data-card` (its id) and `data-column`, and `root` is the
 * offset parent of every card. A commit that moved nothing (a clock tick)
 * leaves the running animations alone.
 */
export function useCardFlight(root: React.RefObject<HTMLElement | null>) {
  const placed = React.useRef(new Map<string, Placed>())
  React.useLayoutEffect(() => {
    const box = root.current
    if (box === null) return
    const reduce = reducedMotion()
    const next = new Map<string, Placed>()
    for (const el of box.querySelectorAll<HTMLElement>("[data-card]")) {
      const id = el.dataset.card ?? ""
      const column = (el.dataset.column ?? "landed") as BoardColumn
      const before = placed.current.get(id)
      const now = { x: el.offsetLeft, y: el.offsetTop, column }
      next.set(id, now)
      if (before === undefined) continue
      const same =
        before.column === column && before.x === now.x && before.y === now.y
      if (same) continue
      const shown = translateOf(el)
      const dx = before.x + shown.x - now.x
      const dy = before.y + shown.y - now.y
      if (before.column !== column) {
        if (reduce) {
          el.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 200,
            easing: "ease",
          })
          continue
        }
        const tilt = dx < 0 ? -TILT_DEG : TILT_DEG
        el.style.zIndex = "5"
        const flight = el.animate(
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
          { duration: FLIGHT_MS, easing: SPRING },
        )
        const land = () => {
          el.style.zIndex = ""
        }
        flight.addEventListener("cancel", land)
        flight.addEventListener("finish", () => {
          land()
          el.animate(
            [
              { boxShadow: `0 0 0 2px ${GLOW[column]}` },
              { boxShadow: "0 0 0 2px transparent" },
            ],
            { duration: GLOW_MS, easing: "ease-in" },
          )
        })
      } else if (!reduce && Math.abs(dx) + Math.abs(dy) > 0.5) {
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
