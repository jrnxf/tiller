// The scroll of the review (review screen spec 3.2 and 3.5): which file is
// at the top, and the place that stays when the page changes round it.
//
// - After a jump the file stays at the top until the owner scrolls, so a
//   diff above it that comes later does not move it. When the file turns
//   out to be the old path of a renamed one, that one takes its place. An
//   edit that puts lines above the line at the top ends this too.
// - After that, the line at the top of the view stays. When the files
//   change, `hold` finds the line in the new rows (`keep-line.tsx`). When a
//   box only takes another height, the browser keeps it (scroll anchoring).
// - Another layout, another wrap or another width keeps the place in the
//   file.
import * as React from "react"

import { type FileRead, fileContent, nearestFile } from "@/api/review"
import { movedRows } from "@/components/notes/diff-anchor"
import { nearestRow } from "@/components/notes/diff-move"
import { layOutNear, lineBelow, lineTop } from "@/components/notes/diff-place"
import { type OpenNote, pathOfNote } from "@/components/notes/open-note"

import type { ChangedFile, DiffLine } from "@jrnxf/tiller/chat/client"

import type { Shown } from "./keep-line"

/** A box is at a part of a px, and the scroll is not. */
const SAME_PX = 2

/** The place in a file: how far down, as a part of it and in px. */
type Place = { path: string; part: number; px: number }

/** The place before the filter. `held`: a jump held the file at the top. */
type Home = { path: string; px: number; held: boolean }

/** A jump is instant (spec 3.10). */
export function moveTo(scroller: HTMLElement, top: number): void {
  scroller.scrollTo({ top, behavior: "instant" })
}

const NO_LINES: readonly DiffLine[] = []

/** The lines that a file shows, also those from before a failed read. */
function linesOf(
  { order }: Shown,
  path: string,
  read: FileRead,
): readonly DiffLine[] {
  const file = order.find((one) => one.path === path)
  if (file === undefined) return NO_LINES
  const content = fileContent(file, read)
  const shown = content.kind === "failed" ? content.last : content
  return shown?.kind === "text" ? shown.hunks.lines : NO_LINES
}

export type ReviewScroll = {
  /** The file at the top of the view. */
  current: string | null
  /** Puts the header of a file at the top. False when no box has the path. */
  jump: (path: string) => boolean
  /** Goes back to the first file. */
  toStart: () => void
  /**
   * Call it before the page takes new files or diffs. Gives what puts the
   * line at the top back after, or null when nothing has to stay.
   */
  hold: (before: Shown, after: Shown) => (() => void) | null
  /** The box of a file, or null when it leaves. */
  place: (path: string, box: HTMLElement | null) => void
  /** The box of a file, or null for a file that does not show. */
  boxOf: (path: string) => HTMLElement | null
}

export function useReviewScroll({
  scroller,
  order,
  moved,
  at: pathNow,
  noted,
  notedIn,
  filtered,
  layout,
  sticks,
  landed,
}: {
  scroller: HTMLElement | null
  /** The files in the order of the page. */
  order: readonly ChangedFile[]
  /** The new path of each old path that has no box now. */
  moved: ReadonlyMap<string, string>
  /** The path that stands for a path now, also after a second rename. */
  at: (path: string) => string
  /** The note of the open field, or null. */
  noted: () => OpenNote | null
  /** The path of the file that has that field on the page. */
  notedIn: string | null
  /** The rail has a filter. */
  filtered: boolean
  /** Changes when the rows take another shape: the layout, wrap, width. */
  layout: string
  /** The header of a file stays at the top of the view. */
  sticks: boolean
  /** A jump ended. */
  landed: () => void
}): ReviewScroll {
  const [current, setCurrent] = React.useState<string | null>(null)
  const [known, setKnown] = React.useState(order)
  let shown = current
  // A filter with no hit leaves an empty page. The place holds until then.
  if (order.length > 0 && (known !== order || shown === null)) {
    // A file that left gives its place to the nearest one that stays.
    shown = nearestFile(known, order, current ?? "")
    setKnown(order)
    setCurrent(shown)
  }

  const boxes = React.useRef(new Map<string, HTMLElement>())
  /** The file of the last jump, until the owner scrolls. */
  const pin = React.useRef<string | null>(null)
  /**
   * The file that the owner went to. The page also holds a file that took the
   * place of one that left, and that one follows no rename.
   */
  const goal = React.useRef<string | null>(null)
  const at = React.useRef<Place | null>(null)
  /** Where the filter took the owner from, until they go somewhere. */
  const home = React.useRef<Home | null>(null)
  const files = React.useRef(order)

  /** Reads the file at the top of the view, and the place in it. */
  const look = React.useCallback(
    (order = files.current) => {
      if (scroller === null) return
      const top = scroller.scrollTop
      // The boxes go down the page in this order, so a few reads find it.
      let low = 0
      let high = order.length - 1
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        const box = boxes.current.get(order[middle]?.path ?? "")
        if (box === undefined || box.offsetTop > top + 1) high = middle - 1
        else low = middle
      }
      const path = order[low]?.path
      const box = path === undefined ? undefined : boxes.current.get(path)
      if (path === undefined || box === undefined) return
      const px = top - box.offsetTop
      at.current = { path, px, part: px / Math.max(1, box.offsetHeight) }
      if (pin.current === null) setCurrent(path)
    },
    [scroller],
  )

  // The list has other files now: a filter, or "Hide viewed". The file at the
  // top keeps its place. When it left, the header of the nearest one goes to
  // the top, not a line in its middle. A filter goes to its first hit then,
  // and back when the file shows again.
  React.useLayoutEffect(() => {
    const was = files.current
    files.current = order
    const place = at.current
    if (scroller === null || shown === null || was === order || place === null)
      return
    const go = ({ path, px, held }: Home) => {
      const box = boxes.current.get(path)
      if (box === undefined) return
      pin.current = held ? path : null
      setCurrent(path)
      moveTo(scroller, box.offsetTop + (held ? 0 : px))
      look()
    }
    // A jump to the old path of a renamed file goes on to the new one.
    const now = (path: string) =>
      path === goal.current ? (moved.get(path) ?? path) : path
    const here: Home =
      pin.current === null
        ? { path: place.path, px: place.px, held: false }
        : { path: now(pin.current), px: 0, held: true }
    const has = (path: string) => order.some((file) => file.path === path)
    const back = home.current && {
      ...home.current,
      path: now(home.current.path),
    }
    if (back !== null && has(back.path)) {
      home.current = null
      go(back)
    } else if (filtered && (back !== null || !has(here.path))) {
      home.current ??= here
      const [hit] = order
      if (hit !== undefined) go({ path: hit.path, px: 0, held: true })
    } else {
      home.current = null
      go(
        was.length > 0 && has(here.path)
          ? here
          : { path: shown, px: 0, held: true },
      )
    }
  }, [order, moved, filtered, shown, scroller, look])

  const jump = React.useCallback(
    (path: string) => {
      const box = boxes.current.get(path)
      if (scroller === null || box === undefined) return false
      pin.current = path
      goal.current = path
      home.current = null
      setCurrent(path)
      moveTo(scroller, box.offsetTop)
      look()
      landed()
      return true
    },
    [scroller, look, landed],
  )

  const toStart = React.useCallback(() => {
    if (scroller === null) return
    pin.current = null
    home.current = null
    moveTo(scroller, 0)
    look()
    landed()
  }, [scroller, look, landed])

  React.useEffect(() => {
    if (scroller === null) return
    // A jump that still holds has its header at the top in each frame, so
    // another place means that the owner scrolled: with the wheel, a finger,
    // a key, the scrollbar, or a Tab to a control further down.
    const onScroll = () => {
      // A filter with no hit empties the page, and that is no scroll.
      if (files.current.length === 0) return
      const pinned = boxes.current.get(pin.current ?? "")
      if (
        pinned === undefined ||
        Math.abs(scroller.scrollTop - pinned.offsetTop) > SAME_PX
      ) {
        pin.current = null
        home.current = null
      }
      look()
    }
    const anchors = CSS.supports("overflow-anchor", "auto")
    // Runs after a layout and before its paint, so no frame shows the move.
    const sizes = new ResizeObserver(() => {
      const pinned = boxes.current.get(pin.current ?? "")
      if (pinned !== undefined) moveTo(scroller, pinned.offsetTop)
      else if (!anchors && at.current !== null) {
        const box = boxes.current.get(at.current.path)
        if (box !== undefined) moveTo(scroller, box.offsetTop + at.current.px)
      }
      look()
    })
    for (const child of scroller.children) sizes.observe(child)
    scroller.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      sizes.disconnect()
      scroller.removeEventListener("scroll", onScroll)
    }
  }, [scroller, look])

  // The rows have another shape now, and `at` still holds the place of
  // before.
  const shape = React.useRef(layout)
  React.useLayoutEffect(() => {
    if (shape.current === layout) return
    shape.current = layout
    const was = at.current
    if (scroller === null || was === null) return
    const box = boxes.current.get(pin.current ?? was.path)
    if (box === undefined) return
    moveTo(
      scroller,
      box.offsetTop +
        (pin.current === null ? Math.round(was.part * box.offsetHeight) : 0),
    )
    look()
  }, [layout, scroller, look])

  /**
   * The part of a px that the last `hold` could not scroll. A scroll goes by
   * whole px, so without it each change of a series moves the line a little.
   */
  const rest = React.useRef({ top: -1, px: 0 })
  /** Puts the line of the last `hold` back again, until the next frame. */
  const again = React.useRef<(() => void) | null>(null)
  const find = React.useCallback(
    (before: Shown, after: Shown) => {
      if (scroller === null) return null
      // The owner filters or marks: the effect on `order` finds the place.
      if (
        before.order !== after.order &&
        before.reads === after.reads &&
        before.all === after.all
      )
        return null
      const top = scroller.getBoundingClientRect().top
      // The line under the header that sticks. Its file can be the next one.
      let path: string | undefined
      let edge = top
      for (const { path: one } of before.order) {
        const rect = boxes.current.get(one)?.getBoundingClientRect()
        const head = boxes.current.get(one)?.firstElementChild
        if (rect === undefined || rect.bottom <= top + 1) continue
        edge = top + (sticks ? (head?.getBoundingClientRect().height ?? 0) : 0)
        path = one
        if (rect.bottom > edge + 1) break
      }
      // The owner writes a note on a line in the view: that line stays.
      const written = writtenLine()
      // At the start of the page there is no line above the view, unless the
      // files there are folded: a change can open them again.
      if (
        written === null &&
        scroller.scrollTop <= 0 &&
        path === before.order[0]?.path
      )
        return null
      // The file of the last jump is a renamed one now: that one takes its
      // place at the top.
      const joined =
        pin.current !== null && pin.current === goal.current
          ? moved.get(pin.current)
          : undefined
      if (
        written === null &&
        joined !== undefined &&
        after.order.some((one) => one.path === joined)
      )
        return () => {
          const now = boxes.current.get(joined)
          if (now === undefined) return
          pin.current = joined
          moveTo(scroller, now.offsetTop)
          look(after.order)
        }
      const owed = rest.current.top === scroller.scrollTop ? rest.current.px : 0
      const box = boxes.current.get(path ?? "")
      if (path === undefined || box === undefined) return null
      const lines = linesOf(before, path, before.reads.get(path))
      const line = lineBelow(box, edge)
      const own = spotIn(path, line)
      const start = box.getBoundingClientRect().top
      // The lines of the open note go to the renamed file, or back to the old
      // one, and the view goes with them. A phone shows that file alone, so the
      // view follows it with no note too.
      const note = noted()
      const goes =
        note?.file === path ? noteNow(note) : sticks ? path : pathNow(path)
      const follows =
        goes !== path && after.order.some((one) => one.path === goes)
      const goesSpot = follows ? spotIn(goes, line) : null
      // How far the view is from the file of the last jump. Null with none.
      const past = () => {
        const pinned = boxes.current.get(pin.current ?? "")
        return pinned === undefined
          ? null
          : scroller.scrollTop - pinned.offsetTop
      }
      const was = past()
      return () => {
        const here = new Set(after.order.map((one) => one.path))
        if (before.order.some((one) => !here.has(one.path))) anchorOff(scroller)
        const line = written?.() ?? goesSpot?.() ?? own()
        const stays = after.order.some((one) => one.path === path)
        const next =
          follows && !stays
            ? goes
            : nearestFile(before.order, after.order, path)
        const now = next === null ? undefined : boxes.current.get(next)
        if (now === undefined) return
        // With no diff yet, a renamed file keeps the place of the old one.
        const far =
          line !== null
            ? line + owed
            : next === path || (follows && next === goes)
              ? now.getBoundingClientRect().top - start + owed
              : now.getBoundingClientRect().top - top
        const old = scroller.scrollTop
        if (Math.abs(far) >= 0.5) moveTo(scroller, old + far)
        const left = far - (scroller.scrollTop - old)
        rest.current = {
          top: scroller.scrollTop,
          px: Math.abs(left) < 1 ? left : 0,
        }
        // The line went away from the header that the jump holds, or that file
        // left. The line is what the owner reads, so the jump ends here.
        const is = past()
        if (is === null || was === null || Math.abs(is - was) > SAME_PX)
          pin.current = null
        // The effect on `order` runs after this, and finds the page in place.
        look(after.order)
      }

      /** Gives how far the line went, or null when it does not show there. */
      function spotIn(file: string, index: number | null) {
        const now = linesOf(after, file, after.reads.get(file))
        const to =
          index === null
            ? null
            : now === lines
              ? { from: index, to: index }
              : nearestRow(lines, now, index)
        const from =
          to === null || box === undefined ? null : lineTop(box, to.from)
        return to === null || from === null
          ? () => null
          : wentTo(file, to.to, from)
      }

      function noteNow(note: OpenNote) {
        const now = after.order.map((one) => one.path)
        return (
          pathOfNote(note, pathNow, (one) => now.includes(one)) ?? note.file
        )
      }

      /**
       * Gives how far the line of the open note went, also to another file.
       * Null when the line is not in the view, or is gone.
       */
      function writtenLine() {
        const note = noted()
        const box = boxes.current.get(note?.file ?? "")
        if (note === null || box === undefined || scroller === null) return null
        const range = [
          Math.min(note.a, note.b),
          Math.max(note.a, note.b),
        ] as const
        const lines = linesOf(before, note.file, before.reads.get(note.file))
        const row = movedRows(note.lines, range, lines)?.[1]
        const from = row === undefined ? null : lineTop(box, row)
        const end = scroller.getBoundingClientRect().bottom
        if (row === undefined || from === null || from < edge || from >= end)
          return null
        const file = noteNow(note)
        const now = linesOf(after, file, after.reads.get(file))
        // The field finds its lines in the same way, so both go to one copy.
        const to = now === lines ? row : movedRows(note.lines, range, now)?.[1]
        return to === undefined ? null : wentTo(file, to, from)
      }

      function wentTo(file: string, line: number, from: number) {
        return () => {
          const next = boxes.current.get(file)
          if (next === undefined || scroller === null) return null
          layOutNear(next, line, scroller.clientHeight)
          const top = lineTop(next, line)
          return top === null ? null : top - from
        }
      }
    },
    [scroller, look, sticks, moved, pathNow, noted],
  )

  const hold = React.useCallback(
    (before: Shown, after: Shown) => {
      const putBack = find(before, after)
      again.current = putBack
      // The next frame shows the line, and the owner can scroll after it.
      requestAnimationFrame(() => {
        if (again.current === putBack) again.current = null
      })
      return putBack
    },
    [find],
  )
  // The open field went to the box of a renamed file. That box is new, and it
  // draws the rows of the note only now. Before, they were plain text in one
  // block, which cannot say where a line under long lines stands.
  const wasIn = React.useRef(notedIn)
  React.useLayoutEffect(() => {
    if (wasIn.current === notedIn) return
    wasIn.current = notedIn
    again.current?.()
  }, [notedIn])

  const place = React.useCallback((path: string, box: HTMLElement | null) => {
    if (box === null) boxes.current.delete(path)
    else boxes.current.set(path, box)
  }, [])

  const boxOf = React.useCallback(
    (path: string) => boxes.current.get(path) ?? null,
    [],
  )

  return { current: shown, jump, toStart, hold, place, boxOf }
}

/** The scrollers with no anchor, each with the frame that ends it. */
const anchorless = new WeakMap<HTMLElement, number>()

/**
 * Stops the scroll anchor of the browser until the new rows are on the page.
 * When a file leaves the page (a rename takes it), WebKit moves the page for
 * it a second time, after the `hold`. In each other change the anchor stays:
 * it corrects the chunks far above that grow in the next frames.
 */
function anchorOff(scroller: HTMLElement) {
  cancelAnimationFrame(anchorless.get(scroller) ?? 0)
  scroller.style.overflowAnchor = "none"
  const next = (run: () => void) =>
    anchorless.set(scroller, requestAnimationFrame(run))
  next(() => next(() => scroller.style.removeProperty("overflow-anchor")))
}
