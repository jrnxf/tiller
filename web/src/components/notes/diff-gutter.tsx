// The rows of a diff, with a gutter that takes diff notes (notes spec 5.4
// and 5.6, issue 05). Each line shows its number in the old and in the new
// file. The number column of a line is one button: a press picks the line,
// and a drag picks a range. The lines light up, and the note popover opens
// on release of a range, on a press of the +, or on a second press of the
// picked line, as on GitHub. Shift with a click or an arrow key extends the
// range. Escape closes the popover, then drops the range, and a press
// outside the rows drops it too. In the review the first press opens the
// popover, as the notes are why the owner is there. The gutter is one Tab
// stop: the arrow keys move between lines and sides, and Enter or Space opens
// the popover. The same rows show unified or split, and both give the anchor
// of the same `DiffLine` rows, so a note is the same in either view.
import { addDraftNote, diffLineRange } from "@jrnxf/tiller/chat/client"
import { MessageSquareIcon, PlusIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { CodeText } from "./code-text"
import {
  diffAnchorOf,
  isCodeLine,
  movedRows,
  nearestRow,
  noteMarks,
  rowsOfAnchor,
  type CodeLine,
  type DiffPlace,
  type NoteMark,
} from "./diff-anchor"
import { DiffSheet, keepAboveSheet, roomForSheet } from "./diff-sheet"
import {
  BREAK_HEIGHT,
  CHUNK_FROM,
  CHUNK_ROWS,
  keepChunks,
  ROW_HEIGHT,
  useDrawnChunks,
  type Chunks,
  type ChunkShape,
  type DrawnChunks,
} from "./diff-window"
import { NotePopover } from "./note-popover"
import { useDraftNotes } from "./note-tray"
import { createOpenNotes, type OpenNotes } from "./open-note"
import { appDrafts } from "@/api/thread-drafts"
import { useThreadActions } from "@/components/thread/thread-actions"
import { useIsPhone } from "@/hooks/use-media-query"
import { onGrowButton, setDrawerNote } from "@/lib/review-drawer"
import { cn } from "@/lib/utils"

import type { DiffLine } from "@jrnxf/tiller/chat/client"
import type { DiffAnchor } from "@jrnxf/tiller/chat/protocol"

import type { DiffLayout } from "./diff-layout"

/** A unified row, or the left (old) or right (new) cell of a split row. */
type Side = "u" | "l" | "r"

/** The picked rows: `a` where the press started, `b` where it is now. */
type Pick = { a: number; b: number }

/** A cell of the gutter: a line on a side. */
type Cell = { side: Side; index: number }

export type DiffRowsProps = {
  lines: readonly DiffLine[]
  layout: DiffLayout
  /** Where the diff comes from. With none, the rows take no notes. */
  place: DiffPlace | null
  /**
   * After a note is added. With `send`, the message goes too. With no
   * handler, the composer sends with `send` and takes the focus. With one,
   * the focus goes back to the line.
   */
  afterAdd?: (send: boolean) => void
  /**
   * The open field that these rows share with other rows. With none, they have
   * one of their own.
   */
  held?: OpenNotes
  /**
   * The path by which the open note names this file: for one step it is the
   * path from before a rename. Null when that path is another file now. With
   * none, it is the path of `place`.
   */
  noteAt?: string | null
  /** Why the rows under the open field are old ones, as a sentence. */
  over?: string | null
  /** The lines to show. `onTarget` gets their first row, or null with none. */
  target?: DiffAnchor | null
  onTarget?: (row: HTMLElement | null) => void
  /** The sheet of a pick opens at the bottom of a phone. */
  onSheet?: () => void
  /** A long diff draws its rows in chunks (`diff-window`). */
  windowed?: boolean
  /** The unified view has one column of numbers, as a phone needs. */
  oneNumber?: boolean
  /** The scroll box of the rows, for `windowed`. */
  scroller?: HTMLElement | null
}

/** The rows of a diff. They take notes on a thread page with a place. */
export function DiffRows(props: DiffRowsProps) {
  const threadId = useThreadActions()?.threadId
  if (props.place === null || threadId === undefined) {
    return (
      <RowsView
        lines={props.lines}
        layout={props.layout}
        gutter={null}
        windowed={props.windowed ?? false}
        oneNumber={props.oneNumber ?? false}
        scroller={props.scroller ?? null}
      />
    )
  }
  return <NotedRows {...props} place={props.place} threadId={threadId} />
}

// The parts of the rows that the gutter of a thread page drives.
type Gutter = {
  pick: Pick | null
  marks: ReadonlyMap<number, NoteMark>
  dragging: boolean
  phone: boolean
  /** The cell with the one Tab stop of the rows, as `<side>:<index>`. */
  tabCell: string | null
  /** The lines that draw at once in a long diff: the pick and the Tab stop. */
  pinned: readonly number[]
  /** The split side that shows the + of a picked line in both files. */
  plusSide: "l" | "r"
  cellRef: (key: string) => (element: HTMLElement | null) => void
  onPointerDown: (
    event: React.PointerEvent<HTMLButtonElement>,
    index: number,
    side: Side,
  ) => void
  onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => void
  onPointerEnd: (event: React.PointerEvent<HTMLButtonElement>) => void
  onClick: (
    event: React.MouseEvent<HTMLButtonElement>,
    index: number,
    side: Side,
  ) => void
  onKeyDown: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
    side: Side,
  ) => void
  /** A press on a row of a phone: a tap anywhere on the row picks it. */
  onRowPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  onRowPointerUp: (
    event: React.PointerEvent<HTMLElement>,
    index: number,
  ) => void
}

function within(pick: Pick | null, index: number): boolean {
  return (
    pick !== null &&
    index >= Math.min(pick.a, pick.b) &&
    index <= Math.max(pick.a, pick.b)
  )
}

/** "Line 2", "Line −2", "Lines 2-3", "Lines −2-3" or "Lines −4 to +3". */
function rangeName(
  lines: readonly DiffLine[],
  lo: number,
  hi: number,
  anchor: DiffAnchor,
): string {
  if (lo !== hi) return `Lines ${diffLineRange(anchor)}`
  // One line takes the form of a range: "−" marks a line of the old file.
  return `Line ${lines[lo]?.kind === "removed" ? "−" : ""}${anchor.end}`
}

/** The same name for an anchor with no rows here. */
function anchorName(on: DiffAnchor): string {
  const two = on.start !== on.end || (on.startSide ?? on.side) !== on.side
  if (two) return `Lines ${diffLineRange(on)}`
  return `Line ${on.side === "old" ? "−" : ""}${on.end}`
}

/** The next line of a file from `from`, one step in `step`, or `from`. */
function nextCodeLine(
  lines: readonly DiffLine[],
  from: number,
  step: 1 | -1,
): number {
  for (
    let index = from + step;
    index >= 0 && index < lines.length;
    index += step
  ) {
    if (isCodeLine(lines[index])) return index
  }
  return from
}

/**
 * The pick one line of a file up or down, with its span, or null when its
 * edge is the first or the last line.
 */
function movePick(
  lines: readonly DiffLine[],
  pick: Pick,
  step: 1 | -1,
): Pick | null {
  const lo = Math.min(pick.a, pick.b)
  const hi = Math.max(pick.a, pick.b)
  const edge = step === 1 ? hi : lo
  const to = nextCodeLine(lines, edge, step)
  if (to === edge) return null
  const rest = nextCodeLine(lines, step === 1 ? lo : hi, step)
  return step === 1 ? { a: rest, b: to } : { a: to, b: rest }
}

/** In the field of a note whose lines the diff does not have now. */
const GONE = "These lines are not in the diff now. Pick a line for the note."

/** Whether the line at `index` has a gutter cell on `side`. */
function hasCell(
  lines: readonly DiffLine[],
  index: number,
  side: Side,
): boolean {
  const line = lines[index]
  if (!isCodeLine(line)) return false
  if (side === "l") return line.kind !== "added"
  if (side === "r") return line.kind !== "removed"
  return true
}

/** The next cell on `side` from `from`, one step in `step`, or null. */
function nextOnSide(
  lines: readonly DiffLine[],
  from: number,
  side: Side,
  step: 1 | -1,
): number | null {
  for (
    let index = from + step;
    index >= 0 && index < lines.length;
    index += step
  ) {
    if (hasCell(lines, index, side)) return index
  }
  return null
}

/**
 * A row of the split view: the line of its old and its new cell (-1 for an
 * empty cell), or a line with no number across both.
 */
type SplitRow = { left: number; right: number } | { other: number }

/**
 * The rows of the split view. A run of removed lines and the run of added
 * lines after it pair row by row, as GitHub pairs them. The longer run has
 * empty cells.
 */
function splitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  for (let index = 0; index < lines.length;) {
    const line = lines[index]
    if (!isCodeLine(line)) {
      rows.push({ other: index })
      index++
      continue
    }
    if (line.kind === "same") {
      rows.push({ left: index, right: index })
      index++
      continue
    }
    const removed: number[] = []
    while (lines[index]?.kind === "removed") removed.push(index++)
    const added: number[] = []
    while (lines[index]?.kind === "added") added.push(index++)
    for (let at = 0; at < Math.max(removed.length, added.length); at++) {
      rows.push({ left: removed[at] ?? -1, right: added[at] ?? -1 })
    }
  }
  return rows
}

/** The cell across the split row of a cell, or of the nearest row with one. */
function across(
  rows: readonly SplitRow[],
  index: number,
  side: "l" | "r",
): Cell | null {
  const at = rows.findIndex(
    (row) => "left" in row && (side === "l" ? row.left : row.right) === index,
  )
  if (at === -1) return null
  for (let distance = 0; distance < rows.length; distance++) {
    for (const row of [rows[at - distance], rows[at + distance]]) {
      if (row === undefined || !("left" in row)) continue
      const target = side === "l" ? row.right : row.left
      if (target !== -1)
        return { side: side === "l" ? "r" : "l", index: target }
    }
  }
  return null
}

function NotedRows({
  lines,
  layout,
  place,
  afterAdd,
  held,
  noteAt = place.file,
  over = null,
  windowed,
  oneNumber,
  scroller,
  target = null,
  onTarget,
  onSheet,
  threadId,
}: DiffRowsProps & { place: DiffPlace; threadId: string }) {
  const actions = useThreadActions()
  const phone = useIsPhone()
  // The rows are the page of their own, as in the review: a press on a number
  // opens the field, so the next key writes the comment. In a step a press
  // picks alone.
  const writes = afterAdd !== undefined
  /** The field is a part of the review. */
  const ofReview = held !== undefined
  // The open field and its lines. It holds the rows that the owner picked
  // from: a later diff has the same lines at another place, or not at all.
  const [own] = React.useState(createOpenNotes)
  const field = held ?? own
  const mine = () => {
    const now = field.read()
    return now === null || now.parked || now.file !== noteAt ? null : now
  }
  const note = React.useSyncExternalStore(field.subscribe, mine)
  const open = note !== null
  // A field that is open from the start comes back: it takes no focus, unless
  // it had the focus in the file that the agent renamed.
  const [first] = React.useState(note)
  const range = React.useMemo(
    () =>
      note === null
        ? null
        : movedRows(
            note.lines,
            [Math.min(note.a, note.b), Math.max(note.a, note.b)],
            lines,
          ),
    [note, lines],
  )
  const lost = open && range === null
  // Old rows can have no line of the note, and no new rows come. The note is
  // then on the lines as the owner picked them.
  const kept = lost && over !== null ? note.on : null
  const gone = lost && kept === null
  // The picked rows while no field is open.
  const [bare, setBare] = React.useState<Pick | null>(null)
  // The open field takes the pick. So when the field parks or goes to another
  // file, no old pick stays here, and no sheet of it covers the waiting note.
  if (open && bare !== null) setBare(null)
  const pick = React.useMemo(() => {
    if (note === null) return bare
    if (range === null) return null
    const [from, to] = range
    return note.a <= note.b ? { a: from, b: to } : { a: to, b: from }
  }, [note, range, bare])
  // The pointer handlers read the pick of this event, not of the last render.
  const pickRef = React.useRef<Pick | null>(null)
  React.useLayoutEffect(() => {
    pickRef.current = pick
  }, [pick])
  /** Opens the field on the picked rows, or moves it there with its words. */
  function openOn(next: Pick | null) {
    if (next === null) return
    const on = diffAnchorOf(lines, next.a, next.b, place)
    if (on === null) return
    field.set({ file: place.file, lines, ...next, on, parked: false })
  }
  function choose(next: Pick | null) {
    pickRef.current = next
    if (next !== null && mine() !== null) openOn(next)
    else setBare(next)
  }
  /** Closes the field and drops its words. The rows stay picked. */
  function close() {
    setBare(pickRef.current)
    field.set(null)
  }
  const comment = React.useRef<HTMLTextAreaElement>(null)
  React.useLayoutEffect(
    () => (open ? field.show(() => comment.current) : undefined),
    [open, field],
  )
  /** The line of the note takes the focus from the popover. */
  const [toLine, setToLine] = React.useState(false)
  /** The field has words, and they go with the next pick. */
  const keepsWords = () => writes || field.words().trim() !== ""
  const [dragging, setDragging] = React.useState(false)
  // The cell of the last press or arrow key: it holds the Tab stop.
  const [active, setActive] = React.useState<Cell | null>(null)
  const drag = React.useRef<{
    plus: boolean
    side: Side
    /** A press on the + of a picked range keeps the range until it moves. */
    keep: Pick | null
    /** The press is on the line that is picked alone. */
    again: boolean
  } | null>(null)
  // Each row cell by `<side>:<index>`, the first cell of each row by
  // `lead:<index>`, and each gutter button by `button:<side>:<index>`: the
  // pointer finds the row under it, the popover opens at the start of the
  // row, and an arrow key moves the focus.
  const cells = React.useRef(new Map<string, HTMLElement>())
  // A long diff draws only the rows near the view: a cell that an arrow key
  // goes to may draw only with the next render. It takes the focus then.
  const focusNext = React.useRef<string | null>(null)
  const cellRef = React.useCallback(
    (key: string) => (element: HTMLElement | null) => {
      if (element === null) {
        cells.current.delete(key)
        return
      }
      cells.current.set(key, element)
      if (focusNext.current === key) {
        focusNext.current = null
        element.focus()
      }
    },
    [],
  )
  const rows = React.useMemo(() => splitRows(lines), [lines])

  // A new layout draws new cells. A picked range and its field stay.
  const [drawn, setDrawn] = React.useState(layout)
  if (drawn !== layout) {
    setDrawn(layout)
    setActive(null)
  }

  const sides: readonly Side[] = layout === "unified" ? ["u"] : ["l", "r"]
  let tab: Cell | null = null
  if (
    active !== null &&
    sides.includes(active.side) &&
    hasCell(lines, active.index, active.side)
  ) {
    tab = active
  } else {
    // No cell was used yet: the first cell of the rows.
    for (let index = 0; index < lines.length && tab === null; index++) {
      const side = sides.find((one) => hasCell(lines, index, one))
      if (side !== undefined) tab = { side, index }
    }
  }

  function focusCell(cell: Cell) {
    setActive(cell)
    const key = `button:${cell.side}:${cell.index}`
    const element = cells.current.get(key)
    if (element === undefined) focusNext.current = key
    else element.focus()
  }

  const notes = useDraftNotes(threadId)
  const marks = React.useMemo(
    () => noteMarks(lines, notes, place),
    [notes, lines, place],
  )

  // The first row of the lines to show. It draws with this render, also in a
  // long diff, as a pinned line.
  const near = note === null || !lost ? -1 : nearestRow(lines, note.on)
  const targetAt =
    target === null
      ? null
      : target === note?.on
        ? (range?.[0] ?? near)
        : (rowsOfAnchor(lines, target)?.[0] ?? -1)
  React.useLayoutEffect(() => {
    if (targetAt === null) return
    onTarget?.(cells.current.get(`lead:${targetAt}`) ?? null)
  }, [targetAt, onTarget])

  // While a range is picked and its popover is closed, Escape anywhere and a
  // press outside the rows drop it. The focus may be in the composer, as a
  // press on the gutter of a phone does not always move it.
  const picking = pick !== null
  // On a phone the pick shows in a sheet, and a press in the sheet keeps it.
  const sheet = React.useRef<HTMLDivElement | null>(null)
  const sheetOpen = phone && (pick !== null || lost) && !dragging
  React.useEffect(() => {
    if (sheetOpen) onSheet?.()
  }, [sheetOpen, onSheet])
  // While the sheet is open, the last rows can rise above it. The room stays
  // as the pick steps, so the rows do not jump.
  React.useEffect(() => {
    if (!sheetOpen) return
    let undo = () => {}
    const frame = requestAnimationFrame(() => {
      const row = cells.current.values().next()
      if (row.done !== true && sheet.current !== null) {
        undo = roomForSheet(row.value, sheet.current)
      }
    })
    return () => {
      cancelAnimationFrame(frame)
      undo()
    }
  }, [sheetOpen])
  // The picked rows stay above the sheet, also after a step of the pick or
  // a change of the height of the sheet. The owner can scroll away to read:
  // then only a new pick brings the rows back, and no change of the diff.
  const asked = note ?? bare
  React.useEffect(() => {
    if (!sheetOpen || asked === null) return
    let picked = asked !== first && !(open && field.came())
    const observer = new ResizeObserver(() => {
      const pick = pickRef.current
      if (pick === null) return
      const top = cells.current.get(`lead:${Math.min(pick.a, pick.b)}`)
      const bottom = cells.current.get(`lead:${Math.max(pick.a, pick.b)}`)
      if (top === undefined || bottom === undefined || sheet.current === null) {
        return
      }
      keepAboveSheet(top, bottom, sheet.current, picked)
      picked = false
    })
    // The sheet mounts with this render: it is there one frame later. The
    // observer runs once at the start, then at each change of its height.
    const frame = requestAnimationFrame(() => {
      if (sheet.current !== null) observer.observe(sheet.current)
    })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [sheetOpen, asked, first, open, field])
  // A tap on a row of a phone: where and when the press started.
  const tap = React.useRef<{ x: number; y: number; at: number } | null>(null)
  React.useEffect(() => {
    if (!picking || open) return
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return
      // The range goes before the dialog or the review around it closes.
      event.preventDefault()
      event.stopPropagation()
      setBare(null)
    }
    function onPress(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (sheet.current?.contains(target)) return
      for (const element of cells.current.values()) {
        if (element.contains(target)) return
      }
      setBare(null)
    }
    // The body comes before the document, where the dialogs and the review
    // listen, and after the parts of the app.
    document.body.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onPress, true)
    return () => {
      document.body.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onPress, true)
    }
  }, [picking, open])

  // The column under the pointer: a drag in a split view crosses from the
  // old file to the new one, as a range from a removed to an added line.
  function sideAtX(x: number, side: Side): Side {
    if (side === "u") return "u"
    for (const [key, element] of cells.current) {
      if (key.startsWith("r:")) {
        return x >= element.getBoundingClientRect().left ? "r" : "l"
      }
    }
    return side
  }

  function cellAtY(y: number, side: Side): number | null {
    const pool = [...cells.current]
      .flatMap(([key, element]) => {
        const [at, index] = key.split(":")
        return at === side ? [{ index: Number(index), element }] : []
      })
      .toSorted((one, two) => one.index - two.index)
    for (const cell of pool) {
      if (y < cell.element.getBoundingClientRect().bottom) return cell.index
    }
    return pool.at(-1)?.index ?? null
  }

  /** A press there moves the lines of the open field. It closes nothing. */
  const onGutter = (target: Node) =>
    [...cells.current].some(
      ([key, element]) => key.startsWith("button:") && element.contains(target),
    )

  const gutter: Gutter = {
    pick,
    marks,
    dragging,
    phone,
    tabCell: tab === null ? null : `${tab.side}:${tab.index}`,
    pinned: [pick?.a, pick?.b, tab?.index, targetAt, near].filter(
      (index): index is number => typeof index === "number" && index !== -1,
    ),
    plusSide: active?.side === "l" ? "l" : "r",
    cellRef,
    onPointerDown(event, index, side) {
      if (event.button !== 0) return
      // The field of the phone sheet is open: the pick and its comment stay.
      if (phone && open && !lost) return
      // No text selection: the press picks lines. It stops the focus move
      // too, so the focus goes to the gutter by hand, for Escape.
      event.preventDefault()
      // An open field that goes with the press keeps the focus.
      const goes = open && keepsWords()
      if (!goes) {
        event.currentTarget.focus({ preventScroll: true, focusVisible: false })
      }
      setActive({ side, index })
      const plus =
        event.target instanceof Element &&
        event.target.closest("[data-plus]") !== null
      const now = pickRef.current
      if (event.shiftKey && now !== null) {
        choose({ a: now.a, b: index })
        if (plus || open || (writes && !phone)) openOn(pickRef.current)
        return
      }
      const keep = plus && within(now, index) ? now : null
      const again = !plus && now !== null && now.a === index && now.b === index
      drag.current = { plus, side, keep, again }
      if (keep === null) {
        // Words in an open field go with the press to its new line.
        if (open && !goes) close()
        choose({ a: index, b: index })
      }
      setDragging(true)
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove(event) {
      const now = drag.current
      if (now === null) return
      const index = cellAtY(event.clientY, sideAtX(event.clientX, now.side))
      if (index === null) return
      if (now.keep !== null) {
        const end = Math.max(now.keep.a, now.keep.b)
        if (index === now.keep.b || index === end) return
        if (open && !keepsWords()) close()
        choose({ a: end, b: index })
        now.keep = null
        return
      }
      const current = pickRef.current
      if (current === null || current.b === index) return
      choose({ a: current.a, b: index })
    },
    onPointerEnd(event) {
      const now = drag.current
      if (now === null) return
      drag.current = null
      setDragging(false)
      const current = pickRef.current
      // On a phone the sheet of the pick opens on release by itself.
      if (
        !phone &&
        event.type === "pointerup" &&
        current !== null &&
        (writes || now.plus || now.again || current.a !== current.b)
      ) {
        openOn(current)
        // A field that came back by itself has no focus until this press.
        comment.current?.focus({ preventScroll: true })
      }
    },
    onRowPointerDown(event) {
      tap.current =
        phone && event.isPrimary
          ? { x: event.clientX, y: event.clientY, at: event.timeStamp }
          : null
    },
    onRowPointerUp(event, index) {
      const start = tap.current
      tap.current = null
      // The field of the sheet is open: a tap on a row keeps the pick.
      if (start === null || (open && !lost)) return
      // The gutter picks by itself, a move is a scroll, and a long press
      // selects text.
      const target = event.target
      if (target instanceof Element && target.closest("button") !== null) return
      const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y)
      if (moved > 8 || event.timeStamp - start.at > 500) return
      choose({ a: index, b: index })
      setActive({ side: "u", index })
    },
    onClick(event, index, side) {
      // A pointer press did its work in pointerdown. This is Enter or Space:
      // it picks the line, or keeps the range that holds it, and opens the
      // popover.
      if (event.detail !== 0) return
      const now = pickRef.current
      if (event.shiftKey && now !== null) choose({ a: now.a, b: index })
      else if (!within(now, index)) choose({ a: index, b: index })
      setActive({ side, index })
      openOn(pickRef.current)
    },
    onKeyDown(event, index, side) {
      const now = pickRef.current
      if (event.key === "Escape" && now !== null) {
        // The range goes before the dialog around it closes.
        event.stopPropagation()
        // The field is not the target of this key: its words wait.
        if (!open) choose(null)
        else if (held === undefined) close()
        else held.park()
        return
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const step =
        event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null
      if (event.shiftKey) {
        if (step === null) return
        event.preventDefault()
        // Shift with an arrow key moves the end of the range, and the focus
        // goes with it.
        const from = within(now, index) && now !== null ? now : null
        const start = from ?? { a: index, b: index }
        const end = nextCodeLine(lines, start.b, step)
        choose({ a: start.a, b: end })
        const other = side === "l" ? "r" : side === "r" ? "l" : "u"
        focusCell({
          side: hasCell(lines, end, side) ? side : other,
          index: end,
        })
        return
      }
      let to: Cell | null = null
      if (step !== null) {
        const next = nextOnSide(lines, index, side, step)
        to = next === null ? null : { side, index: next }
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (side === "u") return
        if ((event.key === "ArrowRight") === (side === "l")) {
          to = across(rows, index, side)
        }
      } else if (event.key === "Home" || event.key === "End") {
        const next =
          event.key === "Home"
            ? nextOnSide(lines, -1, side, 1)
            : nextOnSide(lines, lines.length, side, -1)
        to = next === null ? null : { side, index: next }
      } else {
        return
      }
      event.preventDefault()
      if (to !== null) focusCell(to)
    },
  }

  const lo = pick === null ? -1 : Math.min(pick.a, pick.b)
  const hi = pick === null ? -1 : Math.max(pick.a, pick.b)
  const anchor = React.useMemo(
    () => (pick === null ? kept : diffAnchorOf(lines, pick.a, pick.b, place)),
    [pick, kept, lines, place],
  )
  const sheetPick = React.useMemo(
    () =>
      lost
        ? {
            id: "gone",
            name: kept === null ? "New note" : anchorName(kept),
            file: place.file,
            quote: "",
            can: { up: false, down: false, next: false },
          }
        : pick === null || anchor === null || hi === -1
          ? null
          : {
              id: `${anchor.file}:${lo}-${hi}`,
              name: rangeName(lines, lo, hi, anchor),
              file: anchor.file,
              quote: quoteOf(lines, lo, hi),
              can: {
                up: movePick(lines, pick, -1) !== null,
                down: movePick(lines, pick, 1) !== null,
                next: nextCodeLine(lines, hi, 1) !== hi,
              },
            },
    [lost, kept, place, pick, anchor, lines, lo, hi],
  )
  // The popover opens under the last picked row, 4px in from the block.
  // The anchor reads the cell when the popover places itself, after the
  // cells of the pick exist. Another row, layout or diff is another anchor:
  // the popover places itself again for a new object alone.
  const under = lost ? near : hi
  const popoverAnchor = React.useMemo(() => {
    const row = () => cells.current.get(`lead:${under}`)
    return {
      drawn: { layout, lines },
      get contextElement() {
        return row()
      },
      getBoundingClientRect: () => {
        const box = row()?.getBoundingClientRect() ?? new DOMRect()
        // A field with no lines asks for a press on a number, so it stands
        // beside the numbers.
        const numbers = lost
          ? ["button:r:", "button:u:", "button:l:"]
              .map((key) => cells.current.get(`${key}${under}`))
              .find((cell) => cell !== undefined)
          : undefined
        const from = numbers?.getBoundingClientRect().right ?? box.x
        return new DOMRect(
          from + 3,
          box.y,
          Math.max(box.right - from - 3, 0),
          box.height - 2,
        )
      },
    }
  }, [under, layout, lines, lost])

  function add(text: string, send: boolean) {
    if (anchor === null) return
    // The popover gives the focus back as it closes, to where it was before.
    // It hears first that it must not.
    if (afterAdd !== undefined) flushSync(() => setToLine(true))
    // The tray and the composer read the store: flushSync renders them with
    // the note before the form sends, so the note goes with the message.
    flushSync(() => {
      addDraftNote(appDrafts, threadId, { text, on: anchor })
      field.set(null)
      setBare(null)
      setToLine(false)
    })
    if (afterAdd !== undefined) {
      // The line of the note takes the focus. The last press can be on another
      // line now: the agent put lines above it, and a focus there would scroll
      // the view away.
      const at = pick?.b ?? -1
      const has = (one: Side) => sides.includes(one) && hasCell(lines, at, one)
      const side = active && has(active.side) ? active.side : sides.find(has)
      const back = side === undefined ? tab : { side, index: at }
      if (back !== null) focusCell(back)
      afterAdd(send)
      return
    }
    const message = actions?.field.current
    if (send) message?.closest("form")?.requestSubmit()
    message?.focus()
  }

  return (
    <>
      <RowsView
        lines={lines}
        layout={layout}
        gutter={gutter}
        windowed={windowed ?? false}
        oneNumber={oneNumber ?? false}
        scroller={scroller ?? null}
      />
      {/* It stays mounted, so it slides out as it closes. */}
      {phone && (
        <DiffSheet
          open={sheetOpen && sheetPick !== null}
          pick={sheetPick}
          composing={open}
          onUp={() => {
            if (pick !== null) choose(movePick(lines, pick, -1) ?? pick)
          }}
          onDown={() => {
            if (pick !== null) choose(movePick(lines, pick, 1) ?? pick)
          }}
          onNext={() => {
            if (pick !== null) choose({ a: lo, b: nextCodeLine(lines, hi, 1) })
          }}
          words={field.words}
          onWords={field.say}
          caret={field.caret}
          came={field.came}
          fieldRef={comment}
          blocked={gone ? GONE : null}
          over={over}
          onCompose={(composing, text) => {
            if (composing) {
              openOn(pickRef.current)
              field.say(text)
            } else close()
          }}
          // The words that wait can be those of another note, so they stay.
          onClear={() => setBare(null)}
          onAdd={(text) => add(text, false)}
          sheetRef={sheet}
        />
      )}
      {!phone && note !== null && (
        <NotePopover
          anchor={popoverAnchor}
          header={
            <div className="flex min-w-0 items-baseline gap-2 text-xs">
              <b className="font-semibold whitespace-nowrap">
                {anchor === null
                  ? "New note"
                  : lost
                    ? anchorName(anchor)
                    : rangeName(lines, lo, hi, anchor)}
              </b>
              <span className="min-w-0 truncate font-mono meta-size text-muted-foreground">
                {note.on.file}
              </span>
            </div>
          }
          copy={lost ? "" : quoteOf(lines, lo, hi)}
          mode="add"
          text={field.words()}
          onText={field.say}
          blocked={gone ? GONE : null}
          over={over}
          caret={() => field.caret(note === first)}
          positionMethod="fixed"
          // Under the header of the review, and over its dock. The box of a
          // diff in the chat is too short for a popover.
          within={held === undefined ? null : scroller}
          fieldRef={comment}
          boxRef={ofReview ? setDrawerNote : undefined}
          returnsFocus={!toLine}
          onSubmit={add}
          keepsFor={(target) =>
            (writes && onGutter(target)) || (ofReview && onGrowButton(target))
          }
          onClose={close}
          {...(held === undefined ? {} : { onAway: held.park })}
        />
      )}
    </>
  )
}

/** The first picked line, with " …" when the range holds more lines. */
function quoteOf(lines: readonly DiffLine[], lo: number, hi: number): string {
  const top = lines[lo]
  const text = isCodeLine(top) ? top.text.trim() : ""
  return hi > lo ? `${text} …` : text
}

const rowBase =
  "relative -mx-2.5 grid min-h-lh gap-x-3 px-2.5 after:absolute after:start-1 after:top-0 after:select-none"

const TONE: Record<CodeLine["kind"], string> = {
  same: "after:text-muted-foreground",
  removed: "bg-destructive/10 after:text-destructive after:content-['−']",
  added: "bg-pass-fill/10 after:text-pass after:content-['+']",
}

const breakClass =
  "my-1.5 border-y border-dashed bg-subtle py-1 font-sans text-muted-foreground"

/**
 * The width of the number columns for the highest number of the diff: a
 * column with no +, and a column that holds the + too.
 */
function numberWidths(lines: readonly DiffLine[]): {
  bare: string
  plus: string
} {
  let top = 0
  for (const line of lines) {
    if (!isCodeLine(line)) continue
    top = Math.max(top, line.kind === "removed" ? 0 : (line.line ?? 0))
    top = Math.max(top, line.kind === "added" ? 0 : (line.oldLine ?? 0))
  }
  const digits = String(top).length
  // Three digits fit the 24px column of the design.
  if (digits <= 3) return { bare: "1.5rem", plus: "2.875rem" }
  return { bare: `${digits}ch`, plus: `calc(${digits}ch + 1.375rem)` }
}

/** The text of a line that has no number: a gap, a cut or a remark. */
function breakText(line: DiffLine): React.ReactNode {
  switch (line.kind) {
    case "gap":
      return (
        <>
          <span aria-hidden>⋯</span>
          <span className="sr-only">Lines with no change</span>
        </>
      )
    case "cut":
      return "The middle of the diff is cut here."
    case "note":
      return line.text
    default:
      return null
  }
}

/** A number column of a line: its width, its number, and room for the +. */
type Column = { width: string; number: number | null; plus: boolean }

/** One element for each row: React draws it once and then skips it. */
const PLUS = <PlusIcon className="size-3" />

/** A number column with its number, and the + when it has room. */
function columnSpan(column: Column, plus: React.ReactNode, key: number) {
  return (
    <span
      key={key}
      data-slot="code-block-line-number"
      style={{ "--number-w": column.width } as React.CSSProperties}
      className={cn(
        "relative flex w-(--number-w) items-start justify-end",
        column.plus && "pr-5.5",
      )}
    >
      {column.number}
      {column.plus && plus}
    </span>
  )
}

/** The name of the gutter button of a line, for a screen reader. */
function cellName(line: CodeLine, side: Side): string {
  if (line.kind === "removed") return `Line ${line.oldLine ?? ""}, removed`
  if (line.kind === "added") return `Line ${line.line ?? ""}, added`
  if (side === "l") return `Old line ${line.oldLine ?? ""}`
  return `Line ${line.line ?? line.oldLine ?? ""}`
}

/** The notes that start on a line, on the side that a cell shows. */
function notesAt(gutter: Gutter | null, index: number, side: Side): number {
  const mark = gutter?.marks.get(index)
  if (mark === undefined) return 0
  return (
    (side === "r" ? 0 : mark.startsLeft) + (side === "l" ? 0 : mark.startsRight)
  )
}

/**
 * The count of the notes that start on a line, at the right end of its row.
 * It stays in view when a long line scrolls to the side.
 */
function NoteBadge({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 flex h-lh items-center justify-end px-2 select-none"
    >
      <span
        data-slot="note-badge"
        className="sticky right-2 flex h-4 items-center gap-1 rounded border border-note-line bg-background px-1 font-sans text-xs leading-none text-note-foreground num"
      >
        <MessageSquareIcon className="size-2.5" />
        {count}
      </span>
    </span>
  )
}

/** The longest code line of a diff, by its count of characters. */
function longestText(lines: readonly DiffLine[]): string {
  let longest = ""
  for (const line of lines) {
    if (isCodeLine(line) && line.text.length > longest.length) {
      longest = line.text
    }
  }
  return longest
}

/** The split row of each line, for a line that has one. */
function rowOfLine(rows: readonly SplitRow[]): Map<number, number> {
  const map = new Map<number, number>()
  for (const [at, row] of rows.entries()) {
    if ("other" in row) map.set(row.other, at)
    else {
      if (row.left !== -1) map.set(row.left, at)
      if (row.right !== -1) map.set(row.right, at)
    }
  }
  return map
}

const PLAIN_TONE: Record<string, string> = {
  same: "",
  removed: "bg-destructive/10",
  added: "bg-pass-fill/10",
}

/** The text of a line, or nothing for a line with no code. */
function textAt(lines: readonly DiffLine[], index: number): string {
  const line = lines[index]
  return isCodeLine(line) ? line.text : ""
}

/** The chunks of a long diff: lines in a unified view, rows in a split one. */
function chunksOf(
  lines: readonly DiffLine[],
  rows: readonly SplitRow[],
  split: boolean,
): ChunkShape[] {
  const count = split ? rows.length : lines.length
  const out: ChunkShape[] = []
  for (let from = 0; from < count; from += CHUNK_ROWS) {
    const shape = {
      height: 0,
      lo: Infinity,
      hi: -1,
      rows: new Array<readonly number[]>(),
    }
    for (let at = from; at < Math.min(from + CHUNK_ROWS, count); at += 1) {
      const row = rows[at]
      const cells = split
        ? row === undefined
          ? []
          : "other" in row
            ? [row.other]
            : [row.left, row.right]
        : [at]
      shape.rows.push(cells)
      const isBreak = split
        ? row !== undefined && "other" in row
        : !isCodeLine(lines[at])
      shape.height += isBreak ? BREAK_HEIGHT : ROW_HEIGHT
      for (const index of cells) {
        if (index === -1) continue
        shape.lo = Math.min(shape.lo, index)
        shape.hi = Math.max(shape.hi, index)
      }
    }
    out.push(shape)
  }
  return out
}

/**
 * The parts of the gutter that a chunk shows, as text: a chunk draws again
 * only when its text changes.
 */
function chunkSig(
  gutter: Gutter | null,
  lo: number,
  hi: number,
  pickLo: number,
  pickHi: number,
  plusAt: number,
): string {
  if (gutter === null) return ""
  const parts = [gutter.dragging ? "d" : ""]
  const from = Math.max(pickLo, lo)
  const to = Math.min(pickHi, hi)
  if (pickLo !== -1 && from <= to) parts.push(`p${from}-${to}`)
  if (plusAt >= lo && plusAt <= hi) parts.push(`+${plusAt}${gutter.plusSide}`)
  const tab = gutter.tabCell
  const tabAt = tab === null ? -1 : Number(tab.slice(tab.indexOf(":") + 1))
  if (tabAt >= lo && tabAt <= hi) parts.push(`t${tab}`)
  for (const [index, mark] of gutter.marks) {
    if (index < lo || index > hi) continue
    parts.push(
      `m${index}${mark.left ? "l" : ""}${mark.right ? "r" : ""}${mark.startsLeft}-${mark.startsRight}`,
    )
  }
  return parts.join(" ")
}

type ChunkProps = {
  chunk: number
  /** The same object while the chunk shows the same lines. */
  shape: ChunkShape
  split: boolean
  drawn: boolean
  sig: string
  base: object
  observe: DrawnChunks["observe"]
  render: (full: boolean) => React.ReactNode
}

/**
 * A chunk of rows. The browser skips its layout while it is out of view.
 * It draws again only when its props other than `render` change.
 */
const Chunk = React.memo(
  function Chunk({ chunk, shape, split, drawn, observe, render }: ChunkProps) {
    return (
      <span
        ref={(element) => observe(chunk, element)}
        data-chunk={chunk}
        style={{ "--chunk-h": `${shape.height}px` } as React.CSSProperties}
        className={cn(
          "-mx-2.5 grid px-2.5 [contain-intrinsic-height:auto_var(--chunk-h)] [content-visibility:auto]",
          split
            ? "min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-5"
            : "content-start",
        )}
      >
        {render(drawn)}
      </span>
    )
  },
  (a, b) =>
    a.chunk === b.chunk &&
    a.shape === b.shape &&
    a.split === b.split &&
    a.drawn === b.drawn &&
    a.sig === b.sig &&
    a.base === b.base &&
    a.observe === b.observe,
)

function RowsView({
  lines,
  layout,
  gutter,
  windowed,
  oneNumber,
  scroller,
}: {
  lines: readonly DiffLine[]
  layout: DiffLayout
  gutter: Gutter | null
  windowed: boolean
  oneNumber: boolean
  scroller: HTMLElement | null
}) {
  const unifiedCols = oneNumber
    ? "grid-cols-[auto_1fr]"
    : "grid-cols-[auto_auto_1fr]"
  const { bare, plus: plusWidth } = React.useMemo(
    () => numberWidths(lines),
    [lines],
  )
  // The same object while the numbers keep their count of digits.
  const widths = React.useMemo(
    () => ({ bare, plus: plusWidth }),
    [bare, plusWidth],
  )
  const rows = React.useMemo(() => splitRows(lines), [lines])
  const split = layout === "split"
  const rowOf = React.useMemo(
    () => (split ? rowOfLine(rows) : null),
    [split, rows],
  )
  // The handlers of a row read the gutter of the last render: a chunk that
  // did not draw again still calls the current gutter.
  const live = React.useRef(gutter)
  React.useLayoutEffect(() => {
    live.current = gutter
  })
  const count = split ? rows.length : lines.length
  // The scroll box comes after the first render: the chunks do not wait
  // for it, or the first render draws each row.
  const chunked = windowed && count >= CHUNK_FROM
  const made = React.useMemo<Chunks>(
    () => ({ shapes: chunked ? chunksOf(lines, rows, split) : [], lines }),
    [chunked, lines, rows, split],
  )
  const [kept, setKept] = React.useState({ made, chunks: made })
  let { chunks } = kept
  if (kept.made !== made) {
    chunks = keepChunks(chunks, made)
    setKept({ made, chunks })
  }
  const chunkOf = (index: number) =>
    Math.floor(
      (rowOf === null ? index : (rowOf.get(index) ?? -CHUNK_ROWS)) / CHUNK_ROWS,
    )
  const forced = chunked ? (gutter?.pinned ?? []).map(chunkOf) : []
  const drawn = useDrawnChunks({
    chunks,
    chunkOf,
    scroller: chunked ? (scroller ?? null) : null,
    forced,
    rows: count,
    reset: layout,
  })
  const plain = gutter === null
  const base = React.useMemo(
    () => ({ layout, widths, plain, oneNumber }),
    [layout, widths, plain, oneNumber],
  )
  const longest = React.useMemo(
    () => (chunked && !split ? longestText(lines) : ""),
    [chunked, split, lines],
  )
  const lo = gutter?.pick ? Math.min(gutter.pick.a, gutter.pick.b) : -1
  const hi = gutter?.pick ? Math.max(gutter.pick.a, gutter.pick.b) : -1
  // The + of the picked range: at the moving end while a drag goes, else
  // on the last line.
  const plusAt =
    gutter?.pick == null ? -1 : gutter.dragging ? gutter.pick.b : hi
  const picked = (index: number) => index >= lo && index <= hi

  // The number columns of a line. On a thread page they are one button,
  // with the + at the end of the last column.
  function numbers(index: number, side: Side, columns: readonly Column[]) {
    const line = lines[index]
    if (gutter === null || !isCodeLine(line)) {
      return columns.map((column, at) => (
        <span
          key={at}
          data-slot="code-block-line-number"
          style={{ "--number-w": column.width } as React.CSSProperties}
          className={cn(
            "flex w-(--number-w) items-start justify-end text-muted-foreground tabular-nums select-none",
            column.plus && "pr-5.5",
          )}
        >
          {column.number}
        </span>
      ))
    }
    const on = picked(index)
    const count = notesAt(gutter, index, side)
    const key = `${side}:${index}`
    const other = side === "l" ? "r" : "l"
    // A line in both files of a split view shows the + of its pick on one
    // side only.
    const showPlus =
      index === plusAt &&
      (side === "u" ||
        !hasCell(lines, index, other) ||
        side === gutter.plusSide)
    const plus = (
      <span
        data-plus
        aria-hidden
        className={cn(
          "absolute top-px right-0 z-10 size-4.5 items-center justify-center rounded-sm bg-primary text-primary-foreground shadow-sm ring-1 ring-background hover:scale-110",
          // A hidden + has no box: with `opacity-0`, each row of a long diff
          // paid for its layout and its layer in a scroll.
          showPlus ? "flex" : "hidden",
          // The + shows on the row under the pointer and on the focused
          // line, but not while a drag goes.
          !showPlus &&
            !gutter.dragging &&
            "group-hover/row:flex group-focus-visible/cell:flex",
        )}
      >
        {PLUS}
      </span>
    )
    return (
      <button
        type="button"
        ref={gutter.cellRef(`button:${key}`)}
        tabIndex={gutter.tabCell === key ? 0 : -1}
        aria-label={
          count === 0
            ? cellName(line, side)
            : `${cellName(line, side)}, ${count} ${count === 1 ? "note" : "notes"}`
        }
        aria-pressed={on}
        aria-haspopup="dialog"
        onPointerDown={(event) =>
          live.current?.onPointerDown(event, index, side)
        }
        onPointerMove={(event) => live.current?.onPointerMove(event)}
        onPointerUp={(event) => live.current?.onPointerEnd(event)}
        onPointerCancel={(event) => live.current?.onPointerEnd(event)}
        onClick={(event) => live.current?.onClick(event, index, side)}
        onKeyDown={(event) => live.current?.onKeyDown(event, index, side)}
        className={cn(
          "group/cell flex cursor-pointer touch-none rounded-sm tabular-nums outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50",
          // Each column has its own width, so a flex row gives the same
          // place as a subgrid and costs less layout.
          columns.length > 1 && "col-span-2 gap-x-3",
          on
            ? "font-medium text-note-foreground"
            : "text-muted-foreground hover:text-foreground",
          gutter.dragging && "cursor-row-resize",
        )}
      >
        {columns.map((column, at) => columnSpan(column, plus, at))}
      </button>
    )
  }

  const textClass =
    "min-w-0 in-data-wrap:whitespace-pre-wrap in-data-wrap:wrap-anywhere"

  function unifiedRow(line: DiffLine | undefined, index: number) {
    if (line === undefined) return null
    if (!isCodeLine(line)) {
      return (
        <span
          key={index}
          ref={gutter?.cellRef(`lead:${index}`)}
          data-line={index}
          className={cn(rowBase, unifiedCols, breakClass)}
        >
          <span
            style={{ "--number-w": widths.bare } as React.CSSProperties}
            className="w-(--number-w)"
          />
          {!oneNumber && (
            <span
              style={{ "--number-w": widths.plus } as React.CSSProperties}
              className="w-(--number-w)"
            />
          )}
          <span className="min-w-0">{breakText(line)}</span>
        </span>
      )
    }
    const on = picked(index)
    const ref = gutter?.cellRef
    return (
      <span
        key={index}
        ref={
          ref === undefined
            ? undefined
            : (element) => {
                ref(`u:${index}`)(element)
                ref(`lead:${index}`)(element)
              }
        }
        data-slot="code-block-line"
        data-variant={line.kind}
        data-side="u"
        data-line={index}
        onPointerDown={
          gutter === null
            ? undefined
            : (event) => live.current?.onRowPointerDown(event)
        }
        onPointerUp={
          gutter === null
            ? undefined
            : (event) => live.current?.onRowPointerUp(event, index)
        }
        className={cn(
          "group/row",
          rowBase,
          unifiedCols,
          TONE[line.kind],
          gutter?.marks.has(index) && "bg-note!",
          on &&
            "bg-note! before:absolute before:inset-y-0 before:start-0 before:w-0.5 before:bg-note-line",
          gutter?.dragging && "select-none",
        )}
      >
        {numbers(
          index,
          "u",
          oneNumber
            ? [
                {
                  width: widths.bare,
                  number: line.kind === "removed" ? line.oldLine : line.line,
                  plus: false,
                },
              ]
            : [
                {
                  width: widths.bare,
                  number: line.kind === "added" ? null : line.oldLine,
                  plus: false,
                },
                {
                  width: widths.plus,
                  number: line.kind === "removed" ? null : line.line,
                  plus: true,
                },
              ],
        )}
        <span
          data-slot="code-block-line-content"
          className={cn(textClass, "whitespace-pre")}
        >
          <CodeText text={line.text} />
        </span>
        <NoteBadge count={notesAt(gutter, index, "u")} />
      </span>
    )
  }

  function cell(index: number, side: "l" | "r", leadOf: readonly number[]) {
    const ref = gutter?.cellRef
    const leadRef =
      side === "l" && ref !== undefined
        ? (element: HTMLElement | null) => {
            for (const lead of leadOf) ref(`lead:${lead}`)(element)
          }
        : undefined
    const line = lines[index]
    if (!isCodeLine(line)) {
      return (
        <span ref={leadRef} className={cn(rowBase, "grid-cols-[auto_1fr]")} />
      )
    }
    const on = picked(index)
    return (
      <span
        ref={
          ref === undefined
            ? undefined
            : (element) => {
                ref(`${side}:${index}`)(element)
                leadRef?.(element)
              }
        }
        data-side={side}
        data-line={index}
        className={cn(
          "group/row",
          rowBase,
          "grid-cols-[auto_1fr]",
          line.kind !== "same" && TONE[line.kind],
          (gutter?.marks.get(index)?.[side === "l" ? "left" : "right"] || on) &&
            "bg-note!",
          gutter?.dragging && "select-none",
        )}
      >
        {numbers(index, side, [
          {
            // Each side has a +, so a removed line with no partner takes a
            // note too.
            width: widths.plus,
            number:
              side === "l"
                ? line.kind === "added"
                  ? null
                  : line.oldLine
                : line.kind === "removed"
                  ? null
                  : line.line,
            plus: true,
          },
        ])}
        <span
          data-slot="code-block-line-content"
          className={cn(textClass, "truncate whitespace-pre")}
        >
          <CodeText text={line.text} />
        </span>
        <NoteBadge count={notesAt(gutter, index, side)} />
      </span>
    )
  }

  function splitRow(row: SplitRow | undefined) {
    if (row === undefined) return null
    if ("other" in row) {
      return (
        <span
          key={`o${row.other}`}
          ref={gutter?.cellRef(`lead:${row.other}`)}
          data-line={row.other}
          className={cn(rowBase, "col-span-full", breakClass)}
        >
          {breakText(lines[row.other] ?? { kind: "gap" })}
        </span>
      )
    }
    const leads = [row.left, row.right].filter((index) => index !== -1)
    return (
      <React.Fragment key={`${row.left}:${row.right}`}>
        {cell(row.left, "l", leads)}
        {cell(row.right, "r", leads)}
      </React.Fragment>
    )
  }

  const splitGrid =
    "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-5"

  // The plain text of the code lines in a chunk that has not drawn its
  // rows: one block for each run of lines of one kind, with the tint of
  // the kind. Find in page and a selection see each line.
  function plainRun(
    at: number,
    texts: readonly string[],
    kind: string,
    pad: string,
  ) {
    return (
      <span
        key={`p${at}`}
        style={
          {
            "--plain-pad": pad,
            "--plain-lines": texts.length,
          } as React.CSSProperties
        }
        className={cn(
          "-mx-2.5 block min-h-[calc(var(--plain-lines)*1lh)] px-2.5 ps-(--plain-pad)",
          PLAIN_TONE[kind],
          textClass,
          split ? "overflow-hidden whitespace-pre" : "whitespace-pre",
        )}
      >
        {texts.join("\n")}
      </span>
    )
  }

  function plainUnified(from: number, to: number) {
    const out: React.ReactNode[] = []
    const pad = oneNumber
      ? `calc(${widths.bare} + 1.375rem)`
      : `calc(${widths.bare} + ${widths.plus} + 2.125rem)`
    let at = from
    while (at < to) {
      const line = lines[at]
      if (!isCodeLine(line)) {
        out.push(unifiedRow(line, at))
        at += 1
        continue
      }
      const texts: string[] = []
      const start = at
      for (
        let next = lines[at];
        at < to && isCodeLine(next) && next.kind === line.kind;
        next = lines[at]
      ) {
        texts.push(next.text)
        at += 1
      }
      out.push(plainRun(start, texts, line.kind, pad))
    }
    return out
  }

  function plainSplit(from: number, to: number) {
    const out: React.ReactNode[] = []
    const pad = `calc(${widths.plus} + 1.375rem)`
    let at = from
    while (at < to) {
      const row = rows[at]
      if (row === undefined) break
      if ("other" in row) {
        out.push(splitRow(row))
        at += 1
        continue
      }
      const left: string[] = []
      const right: string[] = []
      const start = at
      for (
        let next = rows[at];
        at < to && next !== undefined && !("other" in next);
        next = rows[at]
      ) {
        left.push(textAt(lines, next.left))
        right.push(textAt(lines, next.right))
        at += 1
      }
      out.push(plainRun(start, left, "same", pad))
      out.push(plainRun(-start - 1, right, "same", pad))
    }
    return out
  }

  if (chunked) {
    // A hidden row with the longest line gives the block the width of the
    // widest row: a chunk that the browser skips adds no width.
    return (
      <span className="col-span-full block">
        {!split && (
          <span
            aria-hidden
            className={cn(
              rowBase,
              "invisible h-0 min-h-0 overflow-hidden select-none",
              unifiedCols,
            )}
          >
            <span
              style={{ "--number-w": widths.bare } as React.CSSProperties}
              className="w-(--number-w)"
            />
            {!oneNumber && (
              <span
                style={{ "--number-w": widths.plus } as React.CSSProperties}
                className="w-(--number-w)"
              />
            )}
            <span className={cn(textClass, "whitespace-pre")}>{longest}</span>
          </span>
        )}
        {chunks.shapes.map((chunk, at) => {
          const from = at * CHUNK_ROWS
          const to = Math.min(from + CHUNK_ROWS, count)
          return (
            <Chunk
              key={at}
              chunk={at}
              shape={chunk}
              split={split}
              drawn={drawn.drawn(at)}
              sig={chunkSig(gutter, chunk.lo, chunk.hi, lo, hi, plusAt)}
              base={base}
              observe={drawn.observe}
              render={(full) => {
                if (split) {
                  return full
                    ? rows.slice(from, to).map((row) => splitRow(row))
                    : plainSplit(from, to)
                }
                return full
                  ? lines
                      .slice(from, to)
                      .map((line, index) => unifiedRow(line, from + index))
                  : plainUnified(from, to)
              }}
            />
          )
        })}
      </span>
    )
  }

  if (!split) return lines.map((line, index) => unifiedRow(line, index))

  return (
    <span className={cn("col-span-full", splitGrid)}>
      {rows.map((row) => splitRow(row))}
    </span>
  )
}
