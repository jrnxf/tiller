// The edge of a side of the window. A drag or the arrow keys change the
// width of the side, and a double-click sets it back. A closed side has no
// edge, as in T3 Code.
import * as React from "react"

import { cn } from "@/lib/utils"

/** The step of an arrow key. */
const STEP = 16

function subscribeResize(listener: () => void): () => void {
  window.addEventListener("resize", listener)
  return () => window.removeEventListener("resize", listener)
}

export function WidthEdge({
  slot,
  label,
  side,
  width,
  min,
  maxAt = (room) => room,
  measure,
  onDrag,
  onDone,
  onReset,
  className,
}: {
  slot: string
  /** The name of the edge for a screen reader. */
  label: string
  /** The side of the window that the edge resizes. */
  side: "left" | "right"
  /** The width of the side, or 0 while it is closed. */
  width: number
  min: number
  /**
   * The largest width that the side can take in a window of this width. Left
   * out, the window. The edge asks again when the window changes its width.
   */
  maxAt?: (windowWidth: number) => number
  /** The width that shows now: a small window can show less than `width`. */
  measure: () => number
  /** Each move of a drag, with the width that the pointer asks for. */
  onDrag: (width: number) => void
  /**
   * The end of a drag, or an arrow key, after its `onDrag`. Not of a click. An
   * edge that leaves the page in the middle of a drag ends it too.
   */
  onDone: () => void
  onReset: () => void
  className?: string
}) {
  const start = React.useRef<{
    x: number
    width: number
    moved: boolean
  } | null>(null)
  const [dragging, setDragging] = React.useState(false)
  const max = React.useSyncExternalStore(subscribeResize, () =>
    maxAt(window.innerWidth),
  )
  const outward = side === "left" ? 1 : -1
  const end = () => {
    if (start.current === null) return
    const { moved } = start.current
    start.current = null
    setDragging(false)
    if (moved) onDone()
  }
  const leave = React.useEffectEvent(end)
  React.useLayoutEffect(() => () => leave(), [])
  // The drag that closes a side keeps its edge until the pointer lets go, so
  // the same drag can open the side again.
  if (width === 0 && !dragging) return null
  return (
    <div
      role="separator"
      data-slot={slot}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={Math.min(min, width)}
      aria-valuemax={max}
      // A width that was set in a larger window shows only up to the room.
      aria-valuenow={Math.min(width, max)}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a focusable separator with a value is the ARIA window splitter, and the arrow keys move it
      tabIndex={0}
      data-dragging={dragging ? "" : undefined}
      className={cn(
        "absolute inset-y-0 w-2 cursor-col-resize touch-none outline-none select-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-border-strong after:opacity-0 after:transition-opacity after:duration-150 hover:after:opacity-100 focus-visible:after:bg-ring focus-visible:after:opacity-100 data-dragging:after:opacity-100 pointer-coarse:hidden",
        className,
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { x: event.clientX, width: measure(), moved: false }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        if (start.current === null) return
        // Another window can take the release of the button.
        if (event.buttons === 0) return end()
        const by = event.clientX - start.current.x
        // A click moves the pointer by a pixel at times. It is no drag. A drag
        // can go back to its start.
        if (Math.abs(by) < 2 && !start.current.moved) return
        start.current.moved = true
        onDrag(start.current.width + by * outward)
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowRight"
            ? STEP
            : event.key === "ArrowLeft"
              ? -STEP
              : 0
        if (step === 0) return
        event.preventDefault()
        onDrag(Math.max(min, measure() + step * outward))
        onDone()
      }}
    />
  )
}
