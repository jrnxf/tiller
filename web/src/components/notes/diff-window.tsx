// The rows of a long diff in a capped block draw in chunks. A write of
// 10,000 lines drew each row at once: the block took 8.6s to open at 4x CPU
// slowdown, and a scroll frame took up to 2.6s. Each row stays in the page
// from the first frame, so find in page and a selection see each line. A
// chunk far from the view first holds its lines as plain text, and the
// browser skips its layout (`content-visibility: auto`). A chunk draws its
// full rows when it comes near the view, and the rest draw one chunk at a
// time while the page is idle. A chunk never goes back to plain text, so in
// the end the rows are the same as in a block drawn whole. A short diff
// draws each row, as before.
import * as React from "react"

import type { DiffLine } from "@jrnxf/tiller/chat/client"

import type { DiffLayout } from "./diff-layout"

/**
 * From this many rows, a capped block draws its rows in chunks. At 4x CPU
 * slowdown a block of 100 rows drawn whole opened in 176ms.
 */
export const CHUNK_FROM = 100

/** The rows of a chunk. */
export const CHUNK_ROWS = 50

/** A row of code: one line of `text-xs` at `leading-relaxed`. */
export const ROW_HEIGHT = 19.5
/** A gap or a cut row: its margin, padding and border round one line. */
export const BREAK_HEIGHT = 41.5

/** The height of the rows of a diff with no wrapped line, before they draw. */
export function rowsHeight(
  lines: readonly DiffLine[],
  layout: DiffLayout,
): number {
  let height = 0
  // In a split view the removed lines and the added ones after them share
  // their rows.
  let removed = 0
  let added = 0
  const endRun = () => {
    height += Math.max(removed, added) * ROW_HEIGHT
    removed = 0
    added = 0
  }
  for (const { kind } of lines) {
    if (kind === "removed" && added > 0) endRun()
    if (layout === "split" && kind === "removed") removed += 1
    else if (layout === "split" && kind === "added") added += 1
    else {
      endRun()
      height +=
        kind === "same" || kind === "removed" || kind === "added"
          ? ROW_HEIGHT
          : BREAK_HEIGHT
    }
  }
  endRun()
  return height
}

/** A chunk starts to draw when it comes this near the view. */
const NEAR = "600px 0px"

type Idle = { cancel: () => void }

/** The next idle time of the page, or a short wait where the browser has no idle callback. */
function whenIdle(run: () => void): Idle {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run, { timeout: 500 })
    return { cancel: () => window.cancelIdleCallback(handle) }
  }
  const handle = window.setTimeout(run, 16)
  return { cancel: () => window.clearTimeout(handle) }
}

export type DrawnChunks = {
  /** True when the chunk draws its full rows. */
  drawn: (chunk: number) => boolean
  /** The ref of a chunk box, to draw the chunk as it nears the view. */
  observe: (chunk: number, element: HTMLElement | null) => void
}

/**
 * The chunks that draw their full rows. The first chunk and the `forced`
 * chunks (the picked rows, the Tab stop of the gutter) draw at once. A
 * chunk draws no new rows while a pointer is down or a selection touches
 * the block, so the rows under a selection stay the same nodes.
 */
export function useDrawnChunks({
  chunks,
  rows,
  scroller,
  forced,
  reset,
}: {
  chunks: number
  /** The rows of the block, also of one that draws whole (0 chunks). */
  rows: number
  scroller: HTMLElement | null
  forced: readonly number[]
  /** A new value draws the chunks again from the start. */
  reset: unknown
}): DrawnChunks {
  // A block that draws whole has each of its chunks.
  const start = () =>
    new Set(
      chunks > 0
        ? [0]
        : Array.from({ length: Math.ceil(rows / CHUNK_ROWS) }, (_, at) => at),
    )
  const [state, setState] = React.useState(() => ({
    reset,
    rows,
    set: start(),
  }))
  let current = state
  if (state.reset !== reset) {
    current = { reset, rows, set: start() }
    setState(current)
  } else if (state.rows !== rows) {
    // The diff changed. A row that was drawn stays drawn, at its old place
    // or moved by the rows that came or went above it, so none goes back to
    // plain text in front of the reader.
    const shift = rows - state.rows
    const moved = [...state.set].flatMap((chunk) => {
      const first = chunk * CHUNK_ROWS + shift
      return [
        chunk,
        Math.floor(first / CHUNK_ROWS),
        Math.floor((first + CHUNK_ROWS - 1) / CHUNK_ROWS),
      ]
    })
    const most = Math.ceil(rows / CHUNK_ROWS)
    current = {
      reset,
      rows,
      set: new Set(moved.filter((chunk) => chunk >= 0 && chunk < most)),
    }
    setState(current)
  }
  const missing = forced.filter(
    (chunk) => chunk >= 0 && chunk < chunks && !current.set.has(chunk),
  )

  // The picked rows and the Tab stop draw at once, even while a pointer is
  // down: a drag of the gutter moves the pick.
  if (missing.length > 0) {
    current = { ...current, set: new Set([...current.set, ...missing]) }
    setState(current)
  }
  const set = current.set

  const draw = React.useCallback((add: readonly number[]) => {
    setState((before) => {
      const more = add.filter((chunk) => !before.set.has(chunk))
      if (more.length === 0) return before
      return { ...before, set: new Set([...before.set, ...more]) }
    })
  }, [])

  const held = React.useRef(false)
  const wanted = React.useRef(new Set<number>())
  const drawnRef = React.useRef(set)
  React.useLayoutEffect(() => {
    drawnRef.current = set
  }, [set])

  const want = React.useCallback(
    (add: readonly number[]) => {
      if (!held.current) {
        draw(add)
        return
      }
      for (const chunk of add) wanted.current.add(chunk)
    },
    [draw],
  )

  // A pointer down in the block or a selection that touches it holds new
  // rows back. The held chunks draw when it ends.
  React.useEffect(() => {
    if (scroller === null) return
    let down = false
    const update = () => {
      const selection = document.getSelection()
      const selecting =
        selection !== null &&
        !selection.isCollapsed &&
        selection.rangeCount > 0 &&
        selection.getRangeAt(0).intersectsNode(scroller)
      held.current = down || selecting
      if (held.current || wanted.current.size === 0) return
      const add = [...wanted.current]
      wanted.current.clear()
      draw(add)
    }
    const press = () => {
      down = true
      update()
    }
    const release = () => {
      if (!down) return
      down = false
      update()
    }
    scroller.addEventListener("pointerdown", press)
    window.addEventListener("pointerup", release)
    window.addEventListener("pointercancel", release)
    document.addEventListener("selectionchange", update)
    return () => {
      scroller.removeEventListener("pointerdown", press)
      window.removeEventListener("pointerup", release)
      window.removeEventListener("pointercancel", release)
      document.removeEventListener("selectionchange", update)
    }
  }, [scroller, draw])

  // A chunk near the view draws.
  const boxes = React.useRef(new Map<number, HTMLElement>())
  const observer = React.useRef<IntersectionObserver | null>(null)
  React.useEffect(() => {
    if (scroller === null) return
    const seen = new IntersectionObserver(
      (entries) => {
        const near: number[] = []
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const chunk = Number((entry.target as HTMLElement).dataset.chunk)
          near.push(chunk)
          seen.unobserve(entry.target)
        }
        if (near.length > 0) want(near)
      },
      { root: scroller, rootMargin: NEAR },
    )
    observer.current = seen
    for (const [chunk, element] of boxes.current) {
      if (!drawnRef.current.has(chunk)) seen.observe(element)
    }
    return () => {
      seen.disconnect()
      observer.current = null
    }
  }, [scroller, want])

  const observe = React.useCallback(
    (chunk: number, element: HTMLElement | null) => {
      const before = boxes.current.get(chunk)
      if (before !== undefined && before !== element) {
        observer.current?.unobserve(before)
        boxes.current.delete(chunk)
      }
      if (element === null) return
      boxes.current.set(chunk, element)
      if (!drawnRef.current.has(chunk)) observer.current?.observe(element)
    },
    [],
  )

  // The other chunks draw one at a time while the page is idle.
  React.useEffect(() => {
    if (firstMissing(set, chunks) >= chunks) return
    const idle = whenIdle(() => {
      if (held.current) {
        // A new idle time comes with the next state change: wait for it.
        wanted.current.add(firstMissing(set, chunks))
        return
      }
      draw([firstMissing(set, chunks)])
    })
    return () => idle.cancel()
  }, [set, chunks, draw])

  return {
    drawn: (chunk) => set.has(chunk),
    observe,
  }
}

function firstMissing(set: ReadonlySet<number>, chunks: number): number {
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    if (!set.has(chunk)) return chunk
  }
  return chunks
}
