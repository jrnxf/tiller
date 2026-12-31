// The rows of a long diff in a capped block draw in chunks. A write of
// 10,000 lines drew each row at once: the block took 8.6s to open at 4x CPU
// slowdown, and a scroll frame took up to 2.6s. Each row stays in the page
// from the first frame, so find in page and a selection see each line. A
// chunk far from the view first holds its lines as plain text, and the
// browser skips its layout (`content-visibility: auto`). A chunk draws its
// full rows when it comes near the view, and the rest draw one chunk at a
// time while the page is idle, so in the end the rows are the same as in a
// block drawn whole. A short diff draws each row, as before.
//
// When the diff changes, a chunk with the same lines keeps its rows. Of the
// others, only those near the view draw at once. The rest go back to plain
// text and draw again when they come near or the page is idle. An edit of a
// diff of 10,000 lines drew each row again in one step before.
import * as React from "react"

import { newPlaces, sameLine } from "./diff-move"

import type { DiffLine } from "@jrnxf/tiller/chat/client"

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

/** A chunk starts to draw when it comes this near the view. */
const NEAR = 600

/** A chunk of rows: its height before it draws, and its range of lines. */
export type ChunkShape = {
  height: number
  lo: number
  hi: number
  /** The lines of each row, by index. */
  rows: readonly (readonly number[])[]
}

/** The numbers of a line, in both files. */
const numbersOf = (line: DiffLine | undefined) => [
  line !== undefined && "line" in line ? line.line : null,
  line !== undefined && "oldLine" in line ? line.oldLine : null,
]

/** The same line with the same numbers. */
function sameNumbers(one: DiffLine | undefined, two: DiffLine | undefined) {
  const [a, b] = [numbersOf(one), numbersOf(two)]
  return sameLine(one, two) && a[0] === b[0] && a[1] === b[1]
}

export type Chunks = {
  shapes: readonly ChunkShape[]
  lines: readonly DiffLine[]
}

/**
 * The new chunks, with the object of the last one where a chunk shows the
 * same lines with the same numbers.
 */
export function keepChunks(before: Chunks, after: Chunks): Chunks {
  if (before.shapes.length === 0) return after
  const same = (one: ChunkShape, two: ChunkShape) =>
    one.lo === two.lo &&
    one.hi === two.hi &&
    one.rows.length === two.rows.length &&
    two.rows.every((row, at) =>
      row.every(
        (index, side) =>
          one.rows[at]?.[side] === index &&
          // An empty cell of a split row has no line.
          (index === -1 ||
            sameNumbers(before.lines[index], after.lines[index])),
      ),
    )
  return {
    lines: after.lines,
    shapes: after.shapes.map((shape, at) => {
      const old = before.shapes[at]
      return old !== undefined && same(old, shape) ? old : shape
    }),
  }
}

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
  chunkOf,
  rows,
  scroller,
  forced,
  reset,
}: {
  /** The chunks of the block. None for a block that draws whole. */
  chunks: Chunks
  /** The chunk of a line. */
  chunkOf: (line: number) => number
  /** The rows of the block, also of one that draws whole. */
  rows: number
  scroller: HTMLElement | null
  forced: readonly number[]
  /** A new value draws the chunks again from the start. */
  reset: unknown
}): DrawnChunks {
  const count = chunks.shapes.length
  // What the page does now. A change of the diff reads it once.
  const [live] = React.useState(() => ({
    /** A pointer is down in the block, or a selection touches it. */
    held: false,
    /** The chunks near the view. */
    near: new Set<number>(),
    /** The chunks that a screen of rows can reach. */
    reach: 2,
  }))
  // A block that draws whole has each of its chunks.
  const start = () =>
    new Set(
      count > 0
        ? [0]
        : Array.from({ length: Math.ceil(rows / CHUNK_ROWS) }, (_, at) => at),
    )
  const [state, setState] = React.useState(() => ({
    reset,
    chunks,
    set: start(),
  }))
  let current = state
  const near =
    count === 0 || state.chunks === chunks
      ? []
      : nearAfter(state.chunks, chunks, live, chunkOf).filter(
          (chunk) => chunk < count,
        )
  if (state.reset !== reset) {
    // The rows in the view draw at once here too: a line that stays at its
    // place needs its own row, not a part of the plain text.
    current = { reset, chunks, set: new Set([...start(), ...near]) }
    setState(current)
  } else if (state.chunks !== chunks) {
    const was = state.chunks.shapes
    // The rows under a selection stay the same nodes, so then each chunk
    // stays drawn.
    const stay = (chunk: number) =>
      live.held || was[chunk] === chunks.shapes[chunk]
    current = {
      reset,
      chunks,
      set: new Set(
        [...[...state.set].filter(stay), ...near].filter(
          (chunk) => chunk < count,
        ),
      ),
    }
    setState(current)
  }
  const missing = forced.filter(
    (chunk) => chunk >= 0 && chunk < count && !current.set.has(chunk),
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

  const wanted = React.useRef(new Set<number>())

  const want = React.useCallback(
    (add: readonly number[]) => {
      if (!live.held) {
        draw(add)
        return
      }
      for (const chunk of add) wanted.current.add(chunk)
    },
    [draw, live],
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
      live.held = down || selecting
      if (live.held || wanted.current.size === 0) return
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
  }, [scroller, draw, live])

  // A chunk near the view draws.
  const boxes = React.useRef(new Map<number, HTMLElement>())
  const observer = React.useRef<IntersectionObserver | null>(null)
  React.useEffect(() => {
    if (scroller === null) return
    const seen = new IntersectionObserver(
      (entries) => {
        const near: number[] = []
        for (const entry of entries) {
          // The bounds hold the room above and below the view too.
          const view = (entry.rootBounds?.height ?? 0) - 2 * NEAR
          if (view > 0) live.reach = Math.ceil(view / ROW_HEIGHT / CHUNK_ROWS)
          const chunk = Number((entry.target as HTMLElement).dataset.chunk)
          if (entry.isIntersecting) {
            near.push(chunk)
            live.near.add(chunk)
          } else live.near.delete(chunk)
        }
        if (near.length > 0) want(near)
      },
      { root: scroller, rootMargin: `${NEAR}px 0px` },
    )
    observer.current = seen
    for (const element of boxes.current.values()) seen.observe(element)
    return () => {
      seen.disconnect()
      observer.current = null
      live.near.clear()
    }
  }, [scroller, want, live])

  const observe = React.useCallback(
    (chunk: number, element: HTMLElement | null) => {
      const before = boxes.current.get(chunk)
      if (before !== undefined && before !== element) {
        observer.current?.unobserve(before)
        boxes.current.delete(chunk)
        live.near.delete(chunk)
      }
      if (element === null) return
      boxes.current.set(chunk, element)
      observer.current?.observe(element)
    },
    [live],
  )

  // The other chunks draw one at a time while the page is idle.
  React.useEffect(() => {
    if (firstMissing(set, count) >= count) return
    const idle = whenIdle(() => {
      if (live.held) {
        // A new idle time comes with the next state change: wait for it.
        wanted.current.add(firstMissing(set, count))
        return
      }
      draw([firstMissing(set, count)])
    })
    return () => idle.cancel()
  }, [set, count, draw, live])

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

/**
 * The chunks to draw at once after a change: those near the view, at their
 * old place and round the new place of each of their lines. A block that was
 * drawn whole has no chunks, and each of its lines can be in the view.
 */
export function nearAfter(
  before: Chunks,
  after: Chunks,
  { near, reach }: { near: ReadonlySet<number>; reach: number },
  chunkOf: (line: number) => number,
): number[] {
  const old =
    before.shapes.length === 0
      ? [{ lo: 0, hi: before.lines.length - 1 }]
      : [...near].flatMap((chunk) => before.shapes[chunk] ?? [])
  if (old.length === 0) return []
  const places = newPlaces(
    before.lines,
    after.lines,
    Math.min(...old.map(({ lo }) => lo)),
    Math.max(...old.map(({ hi }) => hi)),
  )
  // New rows can come into the view next to a line that stays.
  const out = new Set(near)
  for (const chunk of new Set(places.map(chunkOf)))
    for (let far = -reach; far <= reach; far += 1) out.add(chunk + far)
  return [...out].filter((chunk) => chunk >= 0)
}
