import {
  knownAnchor,
  NOTE_LIMITS,
  type DiffAnchor,
  type Note,
} from "@jrnxf/tiller/chat/protocol"
// The diff anchor (notes spec 5.4): a range of lines of a diff, named by
// true line numbers of the files, with a side for each end, as GitHub
// (`start_side`, `side`) and GitLab (a `type` for each end) do. The range
// comes from rows of the `DiffLine` model, not from rows of a view, so a
// unified and a split view give the same anchor.
import { diffArrays } from "diff"

import type { DiffLine } from "@jrnxf/tiller/chat/client"

type Side = "old" | "new"

/** A line of a file in a diff: a context, an added or a removed line. */
export type CodeLine = Extract<DiffLine, { kind: "same" | "added" | "removed" }>

export function isCodeLine(line: DiffLine | undefined): line is CodeLine {
  return (
    line?.kind === "same" || line?.kind === "added" || line?.kind === "removed"
  )
}

/** The number of a line in the file of one side, or null. */
export function numberOn(
  line: DiffLine | undefined,
  side: Side,
): number | null {
  switch (line?.kind) {
    case "same":
      return side === "new" ? line.line : line.oldLine
    case "added":
      return side === "new" ? line.line : null
    case "removed":
      return side === "old" ? line.oldLine : null
    default:
      return null
  }
}

/**
 * The side of an end of a range. An added line is a line of the new file,
 * and a removed line of the old file. A context line is in both, so it takes
 * the side of the other end: a range then has two sides only when it goes
 * from a removed line to an added line, or back.
 */
function sideOf(line: CodeLine, other: CodeLine): Side {
  if (line.kind === "added") return "new"
  if (line.kind === "removed") return "old"
  return other.kind === "removed" ? "old" : "new"
}

/**
 * The number of the line at `index` on `side`. A line with no number there
 * (a line after a cut) takes the nearest known number of that side, the
 * earlier one on a tie.
 */
function nearestNumber(
  lines: readonly DiffLine[],
  index: number,
  side: Side,
): number | null {
  for (let distance = 0; distance < lines.length; distance++) {
    const before = numberOn(lines[index - distance], side)
    if (before !== null) return before
    const after = numberOn(lines[index + distance], side)
    if (after !== null) return after
  }
  return null
}

/** A row of the model as diff text, with its + or - mark. */
function diffText(line: DiffLine): string {
  switch (line.kind) {
    case "same":
      return ` ${line.text}`
    case "added":
      return `+${line.text}`
    case "removed":
      return `-${line.text}`
    case "note":
      return `\\ ${line.text}`
    case "gap":
    case "cut":
      return "..."
  }
}

/** The rows as diff text, cut at a whole line to the cap of the anchor. */
function capped(rows: readonly string[]): string {
  const text = rows.join("\n")
  const cap = NOTE_LIMITS.diffLines
  if (text.length <= cap) return text
  const end = text.lastIndexOf("\n", cap)
  return text.slice(0, end > 0 ? end : cap)
}

/** Where a diff comes from: the paths of its two files and its source. */
export type DiffPlace = {
  /** The path of the new file. */
  file: string
  /** The path of the old file. It differs for a renamed file. */
  oldFile: string
  source: DiffAnchor["source"]
}

/**
 * The anchor of the rows `from` to `to` of a diff, in either order. Null
 * when an end is no line of a file, or when no line of a side has a number
 * (an edit of a snippet).
 */
export function diffAnchorOf(
  lines: readonly DiffLine[],
  from: number,
  to: number,
  place: DiffPlace,
): DiffAnchor | null {
  const first = Math.min(from, to)
  const last = Math.max(from, to)
  const top = lines[first]
  const bottom = lines[last]
  if (!isCodeLine(top) || !isCodeLine(bottom)) return null
  const side = sideOf(bottom, top)
  const startSide = sideOf(top, bottom)
  const start = nearestNumber(lines, first, startSide)
  const end = nearestNumber(lines, last, side)
  if (start === null || end === null) return null
  return {
    kind: "diff",
    // A renamed file: the path on the side of the end line.
    file: side === "new" ? place.file : place.oldFile,
    side,
    ...(startSide === side ? {} : { startSide }),
    start,
    end,
    source: place.source,
    lines: capped(lines.slice(first, last + 1).map(diffText)),
  }
}

/**
 * The rows of a diff that an anchor covers: from the first row whose number
 * on the start side is `start`, to the last row whose number on the end side
 * is `end`. Null when the diff has no such rows.
 */
export function rowsOfAnchor(
  lines: readonly DiffLine[],
  on: DiffAnchor,
): [number, number] | null {
  const first = lines.findIndex(
    (line) => numberOn(line, on.startSide ?? on.side) === on.start,
  )
  if (first === -1) return null
  const last = lines.findLastIndex((line) => numberOn(line, on.side) === on.end)
  return last < first ? null : [first, last]
}

/** A diff of two diffs stops after so many changed rows: it blocks the page. */
const MOVED_MOST = 2000

/** The lines on each side of a range that say which copy is the same one. */
const ROUND_MOST = 50

/** A block that moved has at least so many lines with words round the range. */
const ROUND_LEAST = 2

/**
 * The rows `from` to `to` of a diff, as a later diff of the file has them.
 * Null when one of the lines is gone. The lines keep their place among the
 * lines around them, so of two equal lines the right one comes back. When
 * their block went to another place, the copy with the same lines round it
 * is the right one. A range on one file reads the lines of that file: a
 * context line that turns into an added line is the same line there.
 */
export function movedRows(
  before: readonly DiffLine[],
  [from, to]: readonly [number, number],
  after: readonly DiffLine[],
): [number, number] | null {
  if (before === after) return [from, to]
  const upper = before[from]
  const lower = before[to]
  if (!isCodeLine(upper) || !isCodeLine(lower)) return null
  const side = sideOf(lower, upper)
  const one = sideOf(upper, lower) === side
  /** The rows of the range's file, by index, with the text to compare. */
  const rowsOf = (lines: readonly DiffLine[]) =>
    lines.flatMap((line, index) => {
      if (!isCodeLine(line)) return []
      if (!one) return [{ index, text: diffText(line) }]
      return line.kind === (side === "new" ? "removed" : "added")
        ? []
        : [{ index, text: line.text }]
    })
  const old = rowsOf(before)
  const now = rowsOf(after)
  const parts = diffArrays(
    old.map(({ text }) => text),
    now.map(({ text }) => text),
    { maxEditLength: MOVED_MOST },
  )
  if (parts === undefined) return null
  /** By place in `old` and `now`, and back. */
  const moved = new Map<number, number>()
  const back = new Map<number, number>()
  let oldAt = 0
  let nowAt = 0
  for (const { added, removed, value } of parts) {
    if (!added && !removed) {
      for (let step = 0; step < value.length; step++) {
        moved.set(oldAt + step, nowAt + step)
        back.set(nowAt + step, oldAt + step)
      }
    }
    if (!added) oldAt += value.length
    if (!removed) nowAt += value.length
  }
  const first = old.findIndex(({ index }) => index === from)
  const last = old.findIndex(({ index }) => index === to)
  const range = old.slice(first, last + 1)

  /** The lines with words that are the same round two ranges. */
  const round = (oldFirst: number, oldLast: number, lo: number, hi: number) => {
    let count = 0
    for (const [one, two, way] of [
      [oldFirst, lo, -1],
      [oldLast, hi, 1],
    ] as const)
      for (let far = way; Math.abs(far) <= ROUND_MOST; far += way) {
        const text = old[one + far]?.text
        if (text === undefined || text !== now[two + far]?.text) break
        if (/[\p{L}\p{N}]/u.test(text)) count += 1
      }
    return count
  }

  const lo = moved.get(first)
  const hi = moved.get(last)
  let best: [number, number] | null =
    lo !== undefined &&
    hi !== undefined &&
    range.every((_, step) => moved.has(first + step))
      ? [lo, hi]
      : null
  let most =
    best === null
      ? ROUND_LEAST - 1
      : Math.max(ROUND_LEAST - 1, round(first, last, ...best))
  const [start] = range
  for (const [at, row] of now.entries()) {
    if (row.text !== start?.text || at === lo) continue
    if (range.some(({ text }, step) => now[at + step]?.text !== text)) continue
    const end = at + range.length - 1
    const score = round(first, last, at, end)
    if (score <= most) continue
    // The copy is another line that stayed, with as many lines round it.
    const other = back.get(at)
    if (
      other !== undefined &&
      round(other, other + range.length - 1, at, end) >= score
    )
      continue
    best = [at, end]
    most = score
  }
  const top = now[best?.[0] ?? -1]
  const bottom = now[best?.[1] ?? -1]
  return top === undefined || bottom === undefined
    ? null
    : [top.index, bottom.index]
}

/**
 * The row nearest to where the end of an anchor was. A diff with no line on
 * that side (the file is a new one now) gives the row by the numbers of the
 * other side. -1 with no line at all.
 */
export function nearestRow(lines: readonly DiffLine[], on: DiffAnchor): number {
  let best = -1
  for (const side of [on.side, on.side === "old" ? "new" : "old"] as const) {
    let least = Infinity
    for (const [index, line] of lines.entries()) {
      const number = numberOn(line, side)
      if (number === null || Math.abs(number - on.end) >= least) continue
      best = index
      least = Math.abs(number - on.end)
    }
    if (best !== -1) return best
  }
  return best
}

/** What the notes of a draft do to a row, on the old and on the new side. */
export type NoteMark = {
  left: boolean
  right: boolean
  /** The notes that start on the row. */
  startsLeft: number
  startsRight: number
}

/**
 * True when the rows show what a note is on. A step never changes. A diff
 * against a commit does, also with the same commit, so the rows must still
 * read as the copy of the note: another text on the same numbers takes no
 * mark.
 */
function isOn(
  lines: readonly DiffLine[],
  [first, last]: readonly [number, number],
  on: DiffAnchor,
  place: DiffPlace,
): boolean {
  if (on.file !== place.file && on.file !== place.oldFile) return false
  if ("seq" in on.source && "seq" in place.source) {
    return on.source.seq === place.source.seq
  }
  return (
    "commit" in on.source &&
    "commit" in place.source &&
    capped(lines.slice(first, last + 1).map(diffText)) === on.lines
  )
}

/**
 * The rows that the notes of a draft mark, by index. A note on one file marks
 * that side alone. A note from one file to the other marks each row on the
 * sides that it has.
 */
export function noteMarks(
  lines: readonly DiffLine[],
  notes: readonly Note[],
  place: DiffPlace,
): ReadonlyMap<number, NoteMark> {
  const marks = new Map<number, NoteMark>()
  for (const note of notes) {
    const on = knownAnchor(note.on)
    if (on?.kind !== "diff") continue
    const range = rowsOfAnchor(lines, on)
    if (range === null || !isOn(lines, range, on, place)) continue
    const both = on.startSide !== undefined && on.startSide !== on.side
    const left = both || on.side === "old"
    const right = both || on.side === "new"
    for (let index = range[0]; index <= range[1]; index++) {
      const mark = marks.get(index) ?? {
        left: false,
        right: false,
        startsLeft: 0,
        startsRight: 0,
      }
      const kind = lines[index]?.kind
      if (index === range[0]) {
        if ((on.startSide ?? on.side) === "old") mark.startsLeft += 1
        else mark.startsRight += 1
      }
      mark.left ||= left && kind !== "added"
      mark.right ||= right && kind !== "removed"
      marks.set(index, mark)
    }
  }
  return marks
}

/**
 * The first line of the copy of a diff note: the two paths when a rename
 * changed the path, or else the first selected line.
 */
export function diffCopy(on: DiffAnchor, place: DiffPlace): string {
  if (place.oldFile !== place.file) return `${place.oldFile} → ${place.file}`
  return on.lines.split("\n", 1)[0]?.slice(1) ?? ""
}
