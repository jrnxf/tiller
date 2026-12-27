// The send of the new thread page, as one gesture (decided in the composer
// review). All in one ease-out family, all under 200ms:
//   0ms    the box glides from where it stood to the foot (180ms): the lead
//   0ms    the empty state fades out where it stood (100ms), the title fades in
//   40ms   the message rises in (180ms), while the box still moves
//   200ms  the steps after it rise in (150ms)
// Under reduced motion, everything only fades.
//
// The new thread page of the protocol source lifts its box to the middle of
// the page, so its box travels far: it moves 420ms on a strong ease-in-out,
// the empty state fades in 200ms, and the first turn rises at 140ms
// (`THREAD_STAGE`, from the empty state review).
//
// The new thread page keeps a snapshot of its empty state and the place of
// its box here before it opens the thread. The thread page plays the motion
// from them once, on its first paint. No view transition: the router's
// viewTransition option eats clicks.
import * as React from "react"

import { reducedMotion } from "@/hooks/use-media-query"

const ease = "cubic-bezier(0.23, 1, 0.32, 1)"

/** Where the parts of a thread page are, and how its motion plays. */
export type Stage = {
  /** The view that shows when the page has its data. */
  view: string
  /** The parts of its header, which rise in place. */
  header: string
  /** The messages or turns, which rise in. */
  items: string
  /** The glide of the box to the foot. */
  box: { ms: number; easing: string }
  /** The fade of the empty state. */
  ghostMs: number
  /** When the first item rises, and how long it takes. */
  first: { delay: number; ms: number }
}

/** The run page of a chain (the legacy source). */
export const RUN_STAGE: Stage = {
  view: "[data-slot=run-view]",
  header: "[data-slot=run-header] > *",
  items: "[data-slot=message-scroller-item]",
  box: { ms: 180, easing: ease },
  ghostMs: 100,
  first: { delay: 40, ms: 180 },
}

/** The thread page of the protocol source. */
export const THREAD_STAGE: Stage = {
  view: "[data-slot=thread-view]",
  header: "[data-slot=thread-top-bar] > *",
  items: "[data-slot=thread-turn]",
  box: { ms: 420, easing: "cubic-bezier(0.77, 0, 0.175, 1)" },
  ghostMs: 200,
  first: { delay: 140, ms: 200 },
}

/** What the thread page needs from the new thread page. */
type Departure = {
  /** The top and the bottom of the box, from the top of the main area. */
  top: number
  /** The empty state around the box, as markup to fade out. */
  ghost: string
  /** The thread that the send opened. */
  threadId: string
  /** When the send left, so a late visit plays nothing. */
  at: number
}

let departure: Departure | null = null

/**
 * Keeps the place of the box and a copy of the empty state, from the root of
 * the page. The copy holds every node but the box.
 */
export function depart(root: HTMLElement, threadId: string) {
  const box = root.querySelector<HTMLElement>("[data-slot=composer]")
  if (box === null) return
  const origin = root.getBoundingClientRect()
  const copy = root.cloneNode(true) as HTMLElement
  const copyBox = copy.querySelector<HTMLElement>("[data-slot=composer]")
  if (copyBox !== null) copyBox.style.visibility = "hidden"
  // The header stays where it is on the thread page, so it does not fade.
  copy.querySelector("header")?.style.setProperty("visibility", "hidden")
  copy.removeAttribute("data-screen")
  departure = {
    top: box.getBoundingClientRect().top - origin.top,
    ghost: copy.outerHTML,
    threadId,
    at: performance.now(),
  }
}

/** The departure for this thread, taken once, or null. */
function arrive(threadId: string): Departure | null {
  const found = departure
  departure = null
  if (found === null || found.threadId !== threadId) return null
  // The thread page shows within a second of the send. Later, the motion
  // would play on a page that the owner already reads.
  return performance.now() - found.at < 1500 ? found : null
}

const rise = (
  node: Element,
  { delay, ms, px }: { delay: number; ms: number; px: number },
  still: boolean,
) =>
  node.animate(
    [
      { opacity: 0, transform: `translateY(${still ? 0 : px}px)` },
      { opacity: 1, transform: "none" },
    ],
    { duration: ms, delay, easing: ease, fill: "backwards" },
  )

/**
 * Plays the arrival of a send on the thread page. Its parent holds the run
 * view, and the top of the parent is the top of the main area, as on the new
 * thread page.
 */
export function SendArrival({
  threadId,
  stage = RUN_STAGE,
}: {
  threadId: string
  stage?: Stage
}) {
  const [found] = React.useState(() => arrive(threadId))
  const [ghost, setGhost] = React.useState(found?.ghost ?? null)
  const ghostRef = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    // The parent, from the ghost: the ref of a parent is not set yet when
    // the layout effect of its child runs.
    const node = ghostRef.current?.parentElement
    if (found === null || node == null) return
    const running: Animation[] = []
    const play = (view: Element) => {
      const fade = ghostRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: stage.ghostMs,
        easing: "ease-out",
        fill: "forwards",
      })
      if (fade !== undefined) {
        fade.onfinish = () => setGhost(null)
        running.push(fade)
      }
      const still = reducedMotion()
      const box = view.querySelector("[data-slot=composer]")
      if (box !== null && !still) {
        const dy =
          found.top -
          (box.getBoundingClientRect().top - node.getBoundingClientRect().top)
        running.push(
          box.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
            { duration: stage.box.ms, easing: stage.box.easing },
          ),
        )
      }
      for (const part of view.querySelectorAll(stage.header)) {
        running.push(rise(part, { delay: 0, ms: 150, px: 0 }, still))
      }
      const items = view.querySelectorAll(stage.items)
      for (const [index, item] of [...items].entries()) {
        running.push(
          rise(
            item,
            index === 0
              ? { ...stage.first, px: 6 }
              : { delay: 200, ms: 150, px: 4 },
            still,
          ),
        )
      }
    }
    const cancel = () => {
      for (const animation of running) animation.cancel()
    }
    const view = node.querySelector(stage.view)
    if (view !== null) {
      play(view)
      return cancel
    }
    // The run view can still wait on its data behind a skeleton. The ghost
    // covers that, and the motion plays when the view shows. A view that
    // does not show soon gets no motion: the ghost goes.
    const observer = new MutationObserver(() => {
      const shown = node.querySelector(stage.view)
      if (shown === null) return
      observer.disconnect()
      clearTimeout(late)
      play(shown)
    })
    observer.observe(node, { childList: true, subtree: true })
    const late = setTimeout(() => {
      observer.disconnect()
      setGhost(null)
    }, 1000)
    return () => {
      observer.disconnect()
      clearTimeout(late)
      cancel()
    }
  }, [found, stage])
  if (ghost === null) return null
  return (
    <div
      aria-hidden
      inert
      data-slot="send-ghost"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      // The copy is of this app's own page, from the same render.
      dangerouslySetInnerHTML={{ __html: ghost }}
      ref={ghostRef}
    />
  )
}
