// The place of a line of `DiffRows` on the page. The rows carry
// `data-line`, and a chunk of a long diff carries `data-chunk`
// (`diff-window`). Only this file reads them, for the part that keeps a line
// where it is.
import { CHUNK_ROWS } from "./diff-window"

/** The first element of a list, from the top, that ends below `y`. */
function firstBelow(list: ArrayLike<Element>, y: number): Element | undefined {
  let low = 0
  let high = list.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((list[middle]?.getBoundingClientRect().bottom ?? 0) > y + 1)
      high = middle
    else low = middle + 1
  }
  return list[low]
}

/** The first line of the rows in `box` that shows below `y`. */
export function lineBelow(box: Element, y: number): number | null {
  const chunks = box.querySelectorAll("[data-chunk]")
  const chunk = chunks.length === 0 ? box : firstBelow(chunks, y)
  if (chunk === undefined) return null
  const row = firstBelow(chunk.querySelectorAll("[data-line]"), y)
  return row === undefined ? null : Number((row as HTMLElement).dataset.line)
}

/** The top of a line in the window, or null when its rows are not here. */
export function lineTop(box: Element, line: number): number | null {
  const row = box.querySelector(`[data-line="${line}"]`)
  if (row !== null) return row.getBoundingClientRect().top
  // A chunk that has not drawn its rows holds its lines as plain text. In
  // the unified layout its row numbers are the line numbers.
  const chunk = box.querySelector(
    `[data-chunk="${Math.floor(line / CHUNK_ROWS)}"]`,
  )
  if (chunk === null) return null
  const { top, height } = chunk.getBoundingClientRect()
  return top + (height * (line % CHUNK_ROWS)) / CHUNK_ROWS
}

/** The chunks that `layOutNear` lays out, each with the frame that ends it. */
const laidOut = new WeakMap<HTMLElement, number>()

/**
 * How many views above a line the chunks lay out. Chromium lays out a chunk
 * that it skips well before the chunk comes into the view. Above the view,
 * each wrapped line of such a chunk then moves the line in the next frame.
 */
const VIEWS_ABOVE = 2

const topOf = (one: Element) => one.getBoundingClientRect().top

/**
 * Lays out the chunks round a line of a view that is `view` px high. The
 * browser skips a new chunk until its next frame, and gives it a height that
 * knows no wrapped line. The page would end too early then, and a scroll near
 * its end would stop short.
 */
export function layOutNear(box: Element, line: number, view: number): void {
  const chunks = box.querySelectorAll<HTMLElement>("[data-chunk]")
  // In the split layout a row can hold two lines, so the row says its chunk.
  const row = box.querySelector(`[data-line="${line}"]`)
  const chunk = row?.closest<HTMLElement>("[data-chunk]")?.dataset.chunk
  const own = Math.min(
    chunk === undefined ? Math.floor(line / CHUNK_ROWS) : Number(chunk),
    chunks.length - 1,
  )
  const first = chunks[own]
  if (first === undefined) return
  layOut(first)
  // Each step of the layout can move the page, so a distance comes from two
  // places that are read together.
  const inChunk = topOf(row ?? first) - topOf(first)
  let below = first.getBoundingClientRect().height - inChunk
  for (let at = own + 1; at < chunks.length && below <= view; at += 1) {
    layOut(chunks[at])
    below += chunks[at]?.getBoundingClientRect().height ?? 0
  }
  let above = inChunk
  for (let at = own - 1; at >= 0 && above < view * VIEWS_ABOVE; at -= 1) {
    layOut(chunks[at])
    above += chunks[at]?.getBoundingClientRect().height ?? 0
  }
}

function layOut(chunk: HTMLElement | undefined): void {
  if (chunk === undefined) return
  cancelAnimationFrame(laidOut.get(chunk) ?? 0)
  chunk.style.contentVisibility = "visible"
  // The browser keeps the height at the end of the next frame.
  const next = (run: () => void) =>
    laidOut.set(chunk, requestAnimationFrame(run))
  next(() => next(() => chunk.style.removeProperty("content-visibility")))
}
