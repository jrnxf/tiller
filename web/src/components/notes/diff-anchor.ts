import { NOTE_LIMITS, type DiffAnchor } from "@jrnxf/tiller/chat/protocol"

// The diff anchor (notes spec 5.4): a range of lines of a diff, named by
// true line numbers of the files, with a side for each end, as GitHub
// (`start_side`, `side`) and GitLab (a `type` for each end) do. The range
// comes from rows of the `DiffLine` model, not from rows of a view, so a
// unified and a split view give the same anchor.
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

/**
 * The first line of the copy of a diff note: the two paths when a rename
 * changed the path, or else the first selected line.
 */
export function diffCopy(on: DiffAnchor, place: DiffPlace): string {
  if (place.oldFile !== place.file) return `${place.oldFile} → ${place.file}`
  return on.lines.split("\n", 1)[0]?.slice(1) ?? ""
}
