// Which file of the review asks for its diff next (review screen spec 3.6).
// The queue has no list of waiting files: each time a place is free, it
// takes the wanted file that is nearest to the view then. So a file that the
// owner scrolled past does not stand in front of the one they stopped at.
// A few places go to files far from the view (`far`) when none near it waits.
// No React here.

/** The diffs that load at one time. */
const MOST = 4
/** Those of them that are far from the view. */
const MOST_FAR = 2

/** A box asks for its diff when it comes this near the view. */
const NEAR = "600px 0px"

/** The time that one measure of the scroll speed covers. */
const PACE_MS = 100

export type ReadQueue = {
  /** Watches the box of a file, or stops with null. */
  watch: (path: string, box: HTMLElement | null) => void
  /** Sets the scroll box. Returns the stop. */
  start: (scroller: HTMLElement) => () => void
  /** Looks again for files to ask for: what the screen wants changed. */
  pump: () => void
  /** The files near the view that want an answer or have one. */
  near: () => string[]
  /** Drops the reads that run now: the view is another one. */
  stop: () => void
  /** The scroll stands still from here: a jump just ended. */
  land: () => void
}

export function createReadQueue({
  wants,
  far,
  ask,
  onLeave,
}: {
  /** Whether a file needs an answer now. */
  wants: (path: string) => boolean
  /** The files that need an answer though they are far from the view. */
  far: () => string[]
  /** Asks for a diff. It ends with the answer, a failure or the signal. */
  ask: (path: string, signal: AbortSignal) => Promise<void>
  /** A file is no longer near the view, so its read may never come. */
  onLeave: (path: string) => void
}): ReadQueue {
  const boxes = new Map<string, HTMLElement>()
  const near = new Set<string>()
  const running = new Map<string, AbortController>()
  let scroller: HTMLElement | null = null
  let seen: IntersectionObserver | null = null
  let settle: ReturnType<typeof setTimeout> | undefined
  let since = { at: 0, top: 0 }

  /** How far a box is from the view: 0 inside it. */
  const distance = (path: string, view: DOMRect): number => {
    const box = boxes.get(path)?.getBoundingClientRect()
    if (box === undefined) return Number.POSITIVE_INFINITY
    return Math.max(0, view.top - box.bottom, box.top - view.bottom)
  }

  const start = (path: string) => {
    const own = new AbortController()
    running.set(path, own)
    void ask(path, own.signal).finally(() => {
      if (running.get(path) !== own) return
      running.delete(path)
      pump()
    })
  }

  const pump = () => {
    if (scroller === null || settle !== undefined) return
    pumpNear(scroller)
    if (running.size >= MOST_FAR) return
    const next = far().filter((path) => !running.has(path))
    for (const path of next.slice(0, MOST_FAR - running.size)) start(path)
  }

  const pumpNear = (scroller: HTMLElement) => {
    const waiting = [...near].filter(
      (path) => !running.has(path) && wants(path),
    )
    if (waiting.length === 0) return
    const view = scroller.getBoundingClientRect()
    const order = waiting
      .map((path) => ({
        path,
        far: distance(path, view),
        top: boxes.get(path)?.offsetTop ?? 0,
      }))
      .toSorted((a, b) => a.far - b.far || a.top - b.top)
    for (const { path } of order) {
      if (running.size >= MOST) {
        // A file that left the range gives its place away.
        const past = [...running.keys()].find((other) => !near.has(other))
        if (past === undefined) return
        running.get(past)?.abort()
        running.delete(past)
      }
      start(path)
    }
  }

  const leave = (path: string) => {
    if (near.delete(path)) onLeave(path)
  }

  /** While the files fly by, nothing new starts. */
  const onScroll = () => {
    if (scroller === null) return
    const now = performance.now()
    const top = scroller.scrollTop
    const fast =
      Math.abs(top - since.top) > scroller.clientHeight / 2 &&
      now - since.at < PACE_MS * 2
    if (now - since.at >= PACE_MS || fast) since = { at: now, top }
    if (!fast && settle === undefined) return
    clearTimeout(settle)
    settle = setTimeout(() => {
      settle = undefined
      since = { at: performance.now(), top: scroller?.scrollTop ?? 0 }
      pump()
    }, PACE_MS)
  }

  const stop = () => {
    const all = [...running.values()]
    running.clear()
    for (const one of all) one.abort()
  }

  return {
    pump,
    stop,
    near: () => [...near],
    land() {
      clearTimeout(settle)
      settle = undefined
      since = { at: performance.now(), top: scroller?.scrollTop ?? 0 }
      pump()
    },
    watch(path, box) {
      const before = boxes.get(path)
      if (before === box) return
      if (before !== undefined) {
        seen?.unobserve(before)
        boxes.delete(path)
        leave(path)
      }
      if (box === null) return
      boxes.set(path, box)
      seen?.observe(box)
    },
    start(element) {
      scroller = element
      since = { at: 0, top: element.scrollTop }
      seen = new IntersectionObserver(
        (entries) => {
          for (const { target, isIntersecting } of entries) {
            const path = (target as HTMLElement).dataset.file
            if (path === undefined || boxes.get(path) !== target) continue
            if (isIntersecting) near.add(path)
            else leave(path)
          }
          pump()
        },
        { root: element, rootMargin: NEAR },
      )
      for (const box of boxes.values()) seen.observe(box)
      element.addEventListener("scroll", onScroll, { passive: true })
      return () => {
        element.removeEventListener("scroll", onScroll)
        seen?.disconnect()
        seen = null
        scroller = null
        clearTimeout(settle)
        settle = undefined
        for (const path of near) leave(path)
        stop()
      }
    },
  }
}
