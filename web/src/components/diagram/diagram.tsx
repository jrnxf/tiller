// A Mermaid diagram in a text of an agent (reply media spec, section 3.1).
//
// The page loads nothing from the text of an agent. A worker with no network
// makes the drawing (diagram-worker.ts), and a frame with an empty sandbox
// and no network shows it (diagram-document.ts). The frame sends no message.
//
// The code shows until the drawing is there. Then the box changes one time.

import * as React from "react"

import { useDiagramColors } from "./diagram-colors"
import {
  DIAGRAM_SANDBOX,
  diagramDocument,
  diagramTitle,
} from "./diagram-document"
import {
  type DrawnDiagram,
  type DiagramResult,
  drawDiagram,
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

/** The element that scrolls `element`. A margin counts only from that one. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at
  }
  return null
}

function useNear(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = React.useState(false)
  // The end of a turn mounts its text again. The observer answers after the
  // paint, so a drawing in the view would go away for a moment.
  React.useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (box === undefined) return
    setNear(box.bottom > -NEAR && box.top < window.innerHeight + NEAR)
  }, [ref])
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

/** A drawing with the document of its frame. */
type Sheet = DrawnDiagram & { srcdoc: string; dark: boolean }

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
  // The size of the box. With none, the code shows.
  const [size, setSize] = React.useState(known.size)
  const [asCode, setAsCode] = React.useState(false)
  // The sheet that shows, and the one that loads behind it: the first one, or
  // the one of a new theme.
  const [shown, setShown] = React.useState<Sheet | null>(null)
  const [coming, setComing] = React.useState<Sheet | null>(null)

  React.useLayoutEffect(() => {
    if (!near || fault !== null) return
    const show = (drawing: DrawnDiagram) =>
      setComing({
        ...drawing,
        srcdoc: diagramDocument(drawing.svg, colors.dark),
        dark: colors.dark,
      })
    const { drawn: ready } = knownDiagram(code, colors)
    if (ready !== null) {
      show(ready)
      return
    }
    const stop = new AbortController()
    void drawDiagram(code, colors, stop.signal).then((result) => {
      if (stop.signal.aborted) return
      if ("fault" in result) setFault(result.fault)
      else show(result.drawn)
    })
    return () => stop.abort()
  }, [near, code, colors, fault])

  // A diagram above the view changes its box, and the text in the view stays
  // where it is. Chromium does that by itself only some of the time (4 of 7
  // moved the text by 248px), so its own way is off for this one layout.
  const above = React.useRef<{
    scroller: HTMLElement
    bottom: number
    anchor: string
  }>(null)
  const beforeBox = () => {
    const figure = ref.current
    const scroller = figure === null ? null : scrollerOf(figure)
    if (figure === null || scroller === null) return
    const { top, bottom } = figure.getBoundingClientRect()
    if (top >= scroller.getBoundingClientRect().top) return
    above.current = { scroller, bottom, anchor: scroller.style.overflowAnchor }
    scroller.style.overflowAnchor = "none"
  }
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

  const drawn = size !== null && fault === null
  const open = drawn && !asCode
  // The first sheet loads at its own size, so it is laid out when it shows.
  const box = size ?? coming
  const title = shown === null ? null : diagramTitle(shown.svg)
  const sheets = [shown, coming].filter(
    (sheet, index, all) =>
      sheet !== null &&
      all.findIndex((one) => one?.srcdoc === sheet.srcdoc) === index,
  )
  return (
    <figure
      ref={ref}
      data-slot="diagram"
      className={cn(
        "relative min-w-0",
        drawn &&
          "overflow-hidden rounded-lg border bg-subtle [&_pre]:rounded-none! [&_pre]:border-0! [&_pre]:pt-1!",
        "[&_pre]:m-0!",
      )}
    >
      {drawn && (
        <figcaption className="flex h-8 items-center gap-1 pr-1 pl-3 text-xs text-muted-foreground select-none">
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
      <div className={cn(open && "hidden")}>{children}</div>
      {fault === null && (
        // Behind the code, the first sheet loads with no change of the page.
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the arrow keys scroll a wide or a tall diagram
          tabIndex={open ? 0 : undefined}
          className={cn(
            "scroll-fade-xy scrollbar-thin overflow-auto overscroll-x-contain p-3 pt-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
            open
              ? "max-h-[min(70svh,40rem)]"
              : "pointer-events-none invisible absolute inset-0 overflow-hidden",
            // The first sheet of this view fades in. A known one is there.
            open && known.size === null && "animate-in duration-150 fade-in-0",
          )}
        >
          <div
            role="img"
            aria-label={title === null ? "Diagram" : `Diagram: ${title}`}
            className="relative mx-auto aspect-(--shape) w-(--wide) max-w-(--most)"
            style={
              {
                "--wide": `${box?.width ?? 0}px`,
                "--most": `max(100%, ${(box?.width ?? 0) * MIN_SCALE}px)`,
                "--shape": `${box?.width ?? 1} / ${box?.height ?? 1}`,
              } as React.CSSProperties
            }
          >
            {near &&
              sheets.map(
                (sheet) =>
                  sheet !== null && (
                    <iframe
                      key={sheet.srcdoc}
                      sandbox={DIAGRAM_SANDBOX}
                      srcDoc={sheet.srcdoc}
                      title="Diagram"
                      aria-hidden
                      tabIndex={-1}
                      // The wheel, a touch and a press stay with the app, and
                      // no link of the drawing opens.
                      className={cn(
                        "pointer-events-none absolute inset-0 size-full border-0",
                        sheet !== shown && "invisible",
                        // With the scheme of another theme, the browser gives
                        // the frame a background until the new sheet is there.
                        sheet.dark ? "scheme-dark" : "scheme-light",
                      )}
                      onLoad={() => {
                        if (sheet !== coming) return
                        setShown(sheet)
                        // The sheet of a new theme has the size of the last.
                        if (size !== null) return
                        beforeBox()
                        setSize({ width: sheet.width, height: sheet.height })
                      }}
                    />
                  ),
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
