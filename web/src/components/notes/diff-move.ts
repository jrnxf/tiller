// Where a line of a diff goes when the diff changes: the place of the page
// follows its line, and not its row number. No React and no DOM.
import type { DiffLine } from "@jrnxf/tiller/chat/client"

/** The lines round a line that say which copy of it is the same one. */
const ROUND = 3

const textOf = (line: DiffLine | undefined) =>
  line !== undefined && "text" in line ? line.text : ""

/** The same kind and text. The numbers of the line can differ. */
export function sameLine(one: DiffLine | undefined, two: DiffLine | undefined) {
  if (one === undefined || two === undefined || one.kind !== two.kind)
    return false
  return textOf(one) === textOf(two)
}

/** A line of a file that is deleted, or is a renamed one now, has a new kind. */
const sameText = (one: DiffLine | undefined, two: DiffLine | undefined) =>
  one !== undefined &&
  two !== undefined &&
  "text" in one &&
  "text" in two &&
  one.text === two.text

/** The rows of each text. */
type Places = Map<string, number[]>

function placesOf(lines: readonly DiffLine[]): Places {
  const places: Places = new Map()
  for (const [at, line] of lines.entries()) {
    const text = textOf(line)
    const rows = places.get(text)
    if (rows === undefined) places.set(text, [at])
    else rows.push(at)
  }
  return places
}

/**
 * Gives the new row of a row, or null when it is gone. A line that the diff
 * holds more than once goes to the copy with the same lines round it, and
 * then to the nearest.
 */
function rowMover(
  before: readonly DiffLine[],
  after: readonly DiffLine[],
  sameRow: (one: DiffLine | undefined, two: DiffLine | undefined) => boolean,
): (row: number) => number | null {
  const most = Math.min(before.length, after.length)
  let head = 0
  while (head < most && sameRow(before[head], after[head])) head += 1
  let tail = 0
  while (
    tail < most - head &&
    sameRow(before[before.length - 1 - tail], after[after.length - 1 - tail])
  )
    tail += 1

  // A change with two far parts asks for many rows, and each one would read
  // the whole diff. So the rows are found by their text.
  let places: { before: Places; after: Places } | null = null
  const byText = () =>
    (places ??= { before: placesOf(before), after: placesOf(after) })

  const round = (row: number, at: number) => {
    let count = 0
    for (const way of [-1, 1])
      for (let far = way; Math.abs(far) <= ROUND; far += way) {
        if (!sameRow(before[row + far], after[at + far])) break
        count += 1
      }
    return count
  }

  return (row) => {
    if (row < head) return row
    if (row >= before.length - tail) return row + after.length - before.length
    let best: { at: number; score: number; far: number } | null = null
    let copies = 0
    const text = textOf(before[row])
    for (const at of byText().after.get(text) ?? []) {
      if (!sameRow(before[row], after[at])) continue
      copies += 1
      const score = round(row, at)
      const far = Math.abs(at - row)
      if (
        best === null ||
        score > best.score ||
        (score === best.score && far < best.far)
      )
        best = { at, score, far }
    }
    if (best === null) return null
    if (best.score > 0) return best.at
    // Nothing round it is the same. A `}` can then be another one.
    const known = (byText().before.get(text) ?? []).filter((at) =>
      sameRow(before[at], before[row]),
    )
    return copies === 1 && known.length === 1 ? best.at : null
  }
}

/**
 * The row at `index` or the nearest one that stays, with its new place. The
 * next rows win over the ones before. With no such row, a row with the same
 * text and another kind counts. Null when no row near it stays.
 */
export function nearestRow(
  before: readonly DiffLine[],
  after: readonly DiffLine[],
  index: number,
  within = 200,
): { from: number; to: number } | null {
  return (
    nearest(rowMover(before, after, sameLine), before.length, index, within) ??
    nearest(rowMover(before, after, sameText), before.length, index, within)
  )
}

/**
 * The new places of a run of rows: of each row that stays, and of the
 * nearest one that stays to the first and to the last row.
 */
export function newPlaces(
  before: readonly DiffLine[],
  after: readonly DiffLine[],
  first: number,
  last: number,
): number[] {
  const move = rowMover(before, after, sameLine)
  const out: number[] = []
  for (let row = first; row <= last; row += 1) {
    const to = move(row)
    if (to !== null) out.push(to)
  }
  for (const edge of [first, last]) {
    const near = nearestRow(before, after, edge)
    if (near !== null) out.push(near.to)
  }
  return out
}

function nearest(
  move: (row: number) => number | null,
  rows: number,
  index: number,
  within: number,
) {
  for (let far = 0; far <= within; far += 1) {
    for (const from of [index + far, index - far]) {
      if (from < 0 || from >= rows) continue
      const to = move(from)
      if (to !== null) return { from, to }
    }
  }
  return null
}
