// Which file of the review asks for its diff next (review screen spec 3.6).
// The queue has no list of waiting files: each time a place is free, it
// takes the wanted file that is nearest to the view then. So a file that the
// owner scrolled past does not stand in front of the one they stopped at.
//
// Some files need an answer with no diff in the view: a folded file with a
// viewed mark, because only that says that the mark still holds, and a file
// far away that can be a renamed one. These are checks. They run in quiet,
// after each diff near the view has its answer.
// No React here.

/** The diffs that load at one time. */
const MOST = 4

/** The checks that load at one time. */
const MOST_CHECKS = 2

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

/** A file near the view, in px: how far from it, and where on the page. */
type Spot = { path: string; far: number; top: number }

/**
 * The files to ask for now, and the reads that give their place away. `past`
 * holds the reads that run for no diff near the view: a check, or a file
 * that left the range. A diff near the view never waits for one of them.
 */
export function nextReads({
  waiting,
  checks,
  busy,
  past,
}: {
  /** The files near the view that show a diff and want an answer. */
  waiting: readonly Spot[]
  /** The other files that want an answer, the first one first. */
  checks: readonly string[]
  /** The reads that run for a diff near the view. */
  busy: number
  past: readonly string[]
}): { ask: readonly string[]; drop: readonly string[] } {
  if (waiting.length > 0) {
    const ask = waiting
      .toSorted((a, b) => a.far - b.far || a.top - b.top)
      .slice(0, Math.max(0, MOST - busy))
      .map(({ path }) => path)
    const over = busy + past.length + ask.length - MOST
    return { ask, drop: past.slice(0, Math.max(0, over)) }
  }
  if (busy > 0) return { ask: [], drop: [] }
  return {
    ask: checks.slice(0, Math.max(0, MOST_CHECKS - past.length)),
    drop: [],
  }
}

export function createReadQueue({
  wants,
  checks,
  ask,
  onLeave,
}: {
  /** Whether a file needs an answer now. */
  wants: (path: string) => boolean
  /** The files that need an answer but show no diff in the view, the first
   * one first. */
  checks: () => readonly string[]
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
  /** The frame that looks next, or 0. */
  let frame = 0
  let looked = false

  /** Looks for files to ask for. It measures only those near the view. */
  const look = () => {
    frame = 0
    if (scroller === null || settle !== undefined) return
    // Before the first look of the observer, nothing says what is near. With
    // no box, as on the list of the phone, there is nothing to look at.
    if (!looked && boxes.size > 0) return
    const quiet = checks()
    const checked = new Set(quiet)
    const waits = (path: string) => !running.has(path) && wants(path)
    const shows = [...near].filter((path) => !checked.has(path))
    const wanted = shows.filter(waits)
    const view = wanted.length > 0 ? scroller.getBoundingClientRect() : null
    const past = [...running.keys()].filter((path) => !shows.includes(path))
    const { ask: next, drop } = nextReads({
      waiting: wanted.flatMap((path) => {
        const box = boxes.get(path)?.getBoundingClientRect()
        if (box === undefined || view === null) return []
        const far = Math.max(0, view.top - box.bottom, box.top - view.bottom)
        return [{ path, far, top: box.top }]
      }),
      checks: quiet.filter(waits),
      busy: running.size - past.length,
      past,
    })
    for (const path of drop) {
      running.get(path)?.abort()
      running.delete(path)
    }
    for (const path of next) {
      const own = new AbortController()
      running.set(path, own)
      void ask(path, own.signal).finally(() => {
        if (running.get(path) !== own) return
        running.delete(path)
        pump()
      })
    }
  }

  const leave = (path: string) => {
    if (near.delete(path)) onLeave(path)
  }

  /** Each answer and each render calls this, so it looks once in a frame. */
  const pump = () => {
    if (frame === 0) frame = requestAnimationFrame(look)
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
          looked = true
          // The layout of this frame is done, so a measure costs nothing.
          cancelAnimationFrame(frame)
          look()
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
        looked = false
        cancelAnimationFrame(frame)
        frame = 0
        clearTimeout(settle)
        settle = undefined
        for (const path of near) leave(path)
        stop()
      }
    },
  }
}
