// Where a line of a diff goes when the diff changes: the place of the page
// follows its line, and not its row number. No React and no DOM.
import type { DiffLine } from "@jrnxf/tiller/chat/client"

/** The lines round a line that say which copy of it is the same one. */
const ROUND = 3

function sameRow(one: DiffLine | undefined, two: DiffLine | undefined) {
  if (one === undefined || two === undefined || one.kind !== two.kind)
    return false
  const text = "text" in one ? one.text : ""
  return text === ("text" in two ? two.text : "")
}

/**
 * Gives the new row of a row, or null when it is gone. A line that the diff
 * holds more than once goes to the copy with the same lines round it, and
 * then to the nearest.
 */
function rowMover(
  before: readonly DiffLine[],
  after: readonly DiffLine[],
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
    for (let at = 0; at < after.length; at += 1) {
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
    const known = before.filter((line) => sameRow(line, before[row])).length
    return copies === 1 && known === 1 ? best.at : null
  }
}

/**
 * The row at `index` or the nearest one that stays, with its new place. The
 * next rows win over the ones before. Null when no row near it stays.
 */
export function nearestRow(
  before: readonly DiffLine[],
  after: readonly DiffLine[],
  index: number,
  within = 200,
): { from: number; to: number } | null {
  const move = rowMover(before, after)
  for (let far = 0; far <= within; far += 1) {
    for (const from of [index + far, index - far]) {
      if (from < 0 || from >= before.length) continue
      const to = move(from)
      if (to !== null) return { from, to }
    }
  }
  return null
}
