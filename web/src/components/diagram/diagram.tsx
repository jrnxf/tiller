// A Mermaid diagram in a text of an agent (reply media spec, section 3.1).
//
// The page loads nothing from the text of an agent. A worker with no network
// makes the drawing (diagram-worker.ts), and an `<img>` shows it, which runs no
// script and loads no other file (diagram-image.ts).
//
// The code shows until the drawing is there. Then the box changes one time.

import * as React from "react"

import { useDiagramColors } from "./diagram-colors"
import {
  type DrawnDiagram,
  type DiagramResult,
  drawDiagram,
  holdDiagram,
  keyOf,
  knownDiagram,
} from "./diagram-renderer"
import { Button } from "@/components/ui/button"
import { CodeBlockCopyButton } from "@/components/ui/code-block"
import { cn } from "@/lib/utils"

type Fault = Extract<DiagramResult, { fault: unknown }>["fault"]

const FAULT_TEXT: Record<Fault, string> = {
  invalid: "This diagram has an error, so it shows as text.",
  large: "This diagram is too large to draw, so it shows as text.",
  offline: "The diagram did not load, so it shows as text.",
}

/** How far from the view a diagram draws. */
const NEAR = 600

// Text of 14px in the drawing stays at 11px or more. A wider diagram scrolls
// in its box.
const MIN_SCALE = 0.8

// A note on the text around a diagram marks each element between its ends. The
// mark would cover the drawing and the head of the box, so they show none.
const NO_NOTE_MARK =
  "[&_*::highlight(tiller-note)]:bg-transparent! [&_*::highlight(tiller-note-pending)]:bg-transparent!"

/** The element that scrolls `element`. A margin counts only from that one. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at
  }
  return null
}

type Place = { scroller: HTMLElement; bottom: number; anchor: string } | null

/**
 * The place of a diagram above the view, just before its box changes, so the
 * text in the view can stay where it is. Chromium does that by itself only
 * some of the time (4 of 7 moved the text by 248px), so its own way is off
 * for this one layout.
 */
function holdPlace(figure: HTMLElement | null): Place {
  const scroller = figure === null ? null : scrollerOf(figure)
  if (figure === null || scroller === null) return null
  const { top, bottom } = figure.getBoundingClientRect()
  if (top >= scroller.getBoundingClientRect().top) return null
  const anchor = scroller.style.overflowAnchor
  scroller.style.overflowAnchor = "none"
  return { scroller, bottom, anchor }
}

function useNear(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = React.useState(false)
  React.useEffect(() => {
    const element = ref.current
    if (element === null) return
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting === true),
      { root: scrollerOf(element), rootMargin: `${NEAR}px` },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return near
}

/**
 * The code of a closed Mermaid block as a diagram. `children` is the code
 * block, which shows until the diagram is drawn, for "Show code", and for a
 * diagram that does not draw.
 */
export function Diagram({
  code,
  children,
}: {
  code: string
  children: React.ReactNode
}) {
  const ref = React.useRef<HTMLElement>(null)
  const near = useNear(ref)
  const colors = useDiagramColors()
  const [known] = React.useState(() => knownDiagram(code, colors))
  const [fault, setFault] = React.useState<Fault | null>(known.fault)
  // A known drawing is there from the first frame, so a text that mounts again
  // (the end of a turn, a return to the thread) shows no blank box.
  const [drawn, setDrawn] = React.useState<DrawnDiagram | null>(known.drawn)
  const [asCode, setAsCode] = React.useState(false)
  // Only the first drawing of this code fades in. A known one is there.
  const [fadeIn, setFadeIn] = React.useState(known.size === null)

  const above = React.useRef<Place>(null)

  // A new theme takes its drawing at once when it is there. Until then the box
  // keeps its size, and the drawing of the other theme does not show.
  const current = drawn?.key === keyOf(code, colors)
  const ready = current ? null : knownDiagram(code, colors).drawn
  if (fault === null && ready !== null) setDrawn(ready)

  React.useLayoutEffect(
    () => (drawn === null ? undefined : holdDiagram(drawn)),
    [drawn],
  )
  React.useLayoutEffect(() => {
    // Not the memory: a mounted diagram can hold a drawing that left it.
    if (!near || fault !== null || current) return
    const stop = new AbortController()
    void drawDiagram(code, colors, stop.signal).then((result) => {
      if (stop.signal.aborted) return
      if ("fault" in result) setFault(result.fault)
      else {
        above.current = holdPlace(ref.current)
        setDrawn(result.drawn)
      }
    })
    return () => stop.abort()
  }, [near, code, colors, fault, current])

  // The other half of `holdPlace`.
  React.useLayoutEffect(() => {
    const before = above.current
    above.current = null
    if (before === null || ref.current === null) return
    const { scroller, bottom, anchor } = before
    scroller.scrollTop += ref.current.getBoundingClientRect().bottom - bottom
    requestAnimationFrame(() => {
      scroller.style.overflowAnchor = anchor
    })
  })

  // The size of the box. With none, the code shows.
  const size = fault === null ? (drawn ?? known.size) : null
  const open = size !== null && !asCode
  return (
    <figure
      ref={ref}
      data-slot="diagram"
      className={cn(
        "relative min-w-0",
        size !== null &&
          "overflow-hidden rounded-lg border bg-subtle [&_pre]:rounded-none! [&_pre]:border-0! [&_pre]:pt-1!",
        "[&_pre]:m-0!",
      )}
    >
      {size !== null && (
        <figcaption
          className={cn(
            "flex h-8 items-center gap-1 pr-1 pl-3 text-xs text-muted-foreground select-none",
            NO_NOTE_MARK,
          )}
        >
          <span className="mr-auto">Diagram</span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setAsCode((before) => !before)}
          >
            {asCode ? "Show diagram" : "Show code"}
          </Button>
          <CodeBlockCopyButton value={code} aria-label="Copy code" />
        </figcaption>
      )}
      {/* Out of sight and not `hidden`, so a copy across the diagram has its
          code. With no scroll of its own, the `pre` is no stop of the Tab key. */}
      <div
        aria-hidden={open}
        className={cn(open && "sr-only [&_pre]:overflow-visible!")}
      >
        {children}
      </div>
      {open && (
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the arrow keys scroll a wide or a tall diagram
          tabIndex={0}
          className={cn(
            "max-h-[min(70svh,40rem)] scroll-fade-xy scrollbar-thin overflow-auto overscroll-x-contain p-3 pt-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
            NO_NOTE_MARK,
          )}
        >
          <div
            // Not on the scroller, where it takes the place of the edge fade.
            className={cn(
              "mx-auto aspect-(--shape) w-(--wide) max-w-(--most)",
              fadeIn && "animate-in duration-150 fade-in-0",
            )}
            onAnimationEnd={() => setFadeIn(false)}
            style={
              {
                "--wide": `${size.width}px`,
                "--most": `max(100%, ${size.width * MIN_SCALE}px)`,
                "--shape": `${size.width} / ${size.height}`,
              } as React.CSSProperties
            }
          >
            {drawn !== null && (
              <img
                src={drawn.url}
                alt={drawn.name}
                decoding="sync"
                draggable={false}
                // The wheel, a touch and a press stay with the app.
                className={cn(
                  "pointer-events-none size-full",
                  !current && "invisible",
                )}
              />
            )}
          </div>
        </div>
      )}
      {fault !== null && (
        <div className="mt-1.5 text-xs text-muted-foreground select-none">
          {FAULT_TEXT[fault]}
        </div>
      )}
    </figure>
  )
}
