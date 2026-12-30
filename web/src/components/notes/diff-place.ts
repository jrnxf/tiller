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
