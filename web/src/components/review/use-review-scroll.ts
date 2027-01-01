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
// - Another layout, another wrap or another width keeps that line too, at
//   the same place in the view.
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

/**
 * How long a scroll after a new shape counts as one of the browser: WebKit
 * corrects the page in the next frames, and it can take another line. A frame
 * of a large diff can be longer than the time, so the frames count too.
 */
const SETTLES_MS = 100
const SETTLES_FRAMES = 2

/** The place in a file: how far down, as a part of it and in px. */
type Place = { path: string; part: number; px: number }

/** The place before the filter. `held`: a jump held the file at the top. */
type Home = { path: string; px: number; held: boolean }

/** A line, or a file with no line that shows, and its place in the view. */
type Spot = { path: string; line: number | null; top: number }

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
  /** The same for another shape of the rows: the layout, wrap or width. */
  holdShape: (shown: Shown) => (() => void) | null
  /** The box of a file, or null when it leaves. */
  place: (path: string, box: HTMLElement | null) => void
  /** The box of a file, or null for a file that does not show. */
  boxOf: (path: string) => HTMLElement | null
}

export function useReviewScroll({
  scroller,
  order,
  at: pathNow,
  noted,
  filtered,
  sticks,
  landed,
  current,
  setCurrent,
}: {
  scroller: HTMLElement | null
  /** The files in the order of the page. */
  order: readonly ChangedFile[]
  /** The path that stands for a path now, also after a second rename. */
  at: (path: string) => string
  /** The note of the open field, or null. */
  noted: () => OpenNote | null
  /** The rail has a filter. */
  filtered: boolean
  /** The header of a file stays at the top of the view. */
  sticks: boolean
  /** A jump ended. */
  landed: () => void
  /** The file at the top of the view, as the screen holds it. */
  current: string | null
  setCurrent: (path: string | null) => void
}): ReviewScroll {
  const [known, setKnown] = React.useState(order)
  let shown = current
  // A filter with no hit leaves an empty page. The place holds until then.
  if (order.length > 0 && (known !== order || shown === null)) {
    // A file that left gives its place to the nearest one that stays.
    shown = nearestFile(known, order, pathNow(current ?? ""))
    setKnown(order)
    setCurrent(shown)
  }

  const boxes = React.useRef(new Map<string, HTMLElement>())
  /** The file of the last jump, until the owner scrolls. */
  const pin = React.useRef<string | null>(null)
  const at = React.useRef<Place | null>(null)
  /** Where the filter took the owner from, until they go somewhere. */
  const home = React.useRef<Home | null>(null)
  const files = React.useRef(order)
  /** The line that stays through new shapes, until the owner scrolls. */
  const spot = React.useRef<Spot | null>(null)
  /** The last new shape: its time, the width of the view, the frames since. */
  const shaped = React.useRef({ time: 0, width: 0, frames: 0, next: 0 })
  const settle = React.useCallback(() => {
    if (scroller === null) return
    cancelAnimationFrame(shaped.current.next)
    const now = { time: performance.now(), width: scroller.clientWidth }
    shaped.current = { ...now, frames: 0, next: 0 }
    const count = () => {
      shaped.current.frames += 1
      if (shaped.current.frames < SETTLES_FRAMES)
        shaped.current.next = requestAnimationFrame(count)
    }
    shaped.current.next = requestAnimationFrame(count)
  }, [scroller])
  /**
   * The rows still take their new shape. A drag of the edge gives them a new
   * width before React hears of it, so this reads the width of the view.
   */
  const settles = React.useCallback(() => {
    if (scroller?.clientWidth !== shaped.current.width) settle()
    const { time, frames } = shaped.current
    return frames < SETTLES_FRAMES || performance.now() - time < SETTLES_MS
  }, [scroller, settle])

  /**
   * How far the held line is from its place. Null with none, or when its
   * file is gone.
   */
  const spotOff = React.useCallback(() => {
    const box = boxes.current.get(spot.current?.path ?? "")
    if (scroller === null || spot.current === null || box === undefined)
      return null
    const { line, top } = spot.current
    const now =
      (line === null ? null : lineTop(box, line)) ??
      box.getBoundingClientRect().top
    return now - scroller.getBoundingClientRect().top - top
  }, [scroller])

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
    [scroller, setCurrent],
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
    const here: Home =
      pin.current === null
        ? { path: pathNow(place.path), px: place.px, held: false }
        : { path: pathNow(pin.current), px: 0, held: true }
    const has = (path: string) => order.some((file) => file.path === path)
    const back = home.current && {
      ...home.current,
      path: pathNow(home.current.path),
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
  }, [order, pathNow, filtered, shown, scroller, look, setCurrent])

  const jump = React.useCallback(
    (path: string) => {
      const box = boxes.current.get(path)
      if (scroller === null || box === undefined) return false
      pin.current = path
      spot.current = null
      home.current = null
      setCurrent(path)
      moveTo(scroller, box.offsetTop)
      look()
      landed()
      return true
    },
    [scroller, look, landed, setCurrent],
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
      // The scroll of a hold leaves the line where it was.
      const far = spotOff()
      if (far === null) spot.current = null
      else if (Math.abs(far) > SAME_PX) {
        if (settles()) moveTo(scroller, scroller.scrollTop + far)
        else spot.current = null
      }
      look()
    }
    const anchors = CSS.supports("overflow-anchor", "auto")
    // Runs after a layout and before its paint, so no frame shows the move.
    const sizes = new ResizeObserver(() => {
      settles()
      const pinned = boxes.current.get(pin.current ?? "")
      // The chunks far above a held line take their new height in a later
      // frame, and WebKit does not correct the page for all of them.
      const far = spotOff()
      if (pinned !== undefined) moveTo(scroller, pinned.offsetTop)
      else if (far !== null) {
        if (Math.abs(far) >= 1) {
          settle()
          moveTo(scroller, scroller.scrollTop + far)
        }
      } else if (!anchors && at.current !== null) {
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
  }, [scroller, look, spotOff, settle, settles])

  /**
   * Puts the line back that was at the top before the first of a series of
   * new shapes. The same line answers each of them until the owner scrolls,
   * so the way there and back ends at the same place.
   */
  const holdShape = React.useCallback(
    (shown: Shown) => {
      if (scroller === null) return null
      const base = scroller.getBoundingClientRect().top
      /** The line of the open note in the view, or else the one at the top. */
      function lineNow(): Spot | null {
        if (scroller === null || scroller.scrollTop <= 0) return null
        const { order, reads } = shown
        const note = noted()
        const own = boxes.current.get(note?.file ?? "")
        if (note !== null && own !== undefined) {
          const range = [
            Math.min(note.a, note.b),
            Math.max(note.a, note.b),
          ] as const
          const lines = linesOf(shown, note.file, reads.get(note.file))
          const line = movedRows(note.lines, range, lines)?.[1]
          const top = line === undefined ? null : lineTop(own, line)
          if (
            line !== undefined &&
            top !== null &&
            top >= base &&
            top < base + scroller.clientHeight
          )
            return { path: note.file, line, top: top - base }
        }
        for (const { path } of order) {
          const box = boxes.current.get(path)
          const rect = box?.getBoundingClientRect()
          if (
            box === undefined ||
            rect === undefined ||
            rect.bottom <= base + 1
          )
            continue
          const head = box.firstElementChild?.getBoundingClientRect().height
          const edge = base + (sticks ? (head ?? 0) : 0)
          if (rect.bottom <= edge + 1) continue
          const line = lineBelow(box, edge)
          const top = line === null ? null : lineTop(box, line)
          return top === null
            ? { path, line: null, top: rect.top - base }
            : { path, line, top: top - base }
        }
        return null
      }
      const pinned = pin.current
      if (pinned === null) spot.current ??= lineNow()
      const held = spot.current
      const path = pinned ?? held?.path
      if (path === undefined) return null
      return () => {
        const box = boxes.current.get(path)
        if (box === undefined) return
        if (pinned !== null) moveTo(scroller, box.offsetTop)
        else if (held !== null) {
          settle()
          if (held.line !== null)
            layOutNear(box, held.line, scroller.clientHeight)
          const top =
            (held.line === null ? null : lineTop(box, held.line)) ??
            box.getBoundingClientRect().top
          moveTo(scroller, scroller.scrollTop + top - base - held.top)
        }
        look()
      }
    },
    [scroller, look, noted, settle, sticks],
  )

  /**
   * The part of a px that the last `hold` could not scroll. A scroll goes by
   * whole px, so without it each change of a series moves the line a little.
   */
  const rest = React.useRef({ top: -1, px: 0 })
  const hold = React.useCallback(
    (before: Shown, after: Shown) => {
      if (scroller === null) return null
      // New files can come in the middle of a drag of the edge. The rows have
      // their new width then, and the held line is not back yet.
      const off = spotOff()
      if (off !== null && settles()) moveTo(scroller, scroller.scrollTop + off)
      spot.current = null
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
      // The view goes with a renamed file, and with the lines of the open note:
      // they go to that file, or back to the old one.
      const note = noted()
      const goes =
        note !== null && note.file === path
          ? noteNow(note)
          : pathNow(path ?? "")
      const box = boxes.current.get(path ?? "")
      const line = box === undefined ? null : lineBelow(box, edge)
      // A folded file shows nothing that the owner reads, so the view stays
      // where it is when that file takes another place.
      const follows =
        goes !== path &&
        after.order.some((one) => one.path === goes) &&
        (line !== null || note?.file === path || pin.current === path)
      // At the start of the page there is no line above the view, unless the
      // files there are folded: a change can open them again. A rename can take
      // the first file to another place.
      if (
        written === null &&
        scroller.scrollTop <= 0 &&
        path === before.order[0]?.path &&
        !(follows && goes !== after.order[0]?.path)
      )
        return () => look(after.order)
      // The file of the last jump is a renamed one now: that one takes its
      // place at the top.
      const joined = pathNow(pin.current ?? "")
      if (
        written === null &&
        joined !== (pin.current ?? "") &&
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
      if (path === undefined || box === undefined) return null
      const lines = linesOf(before, path, before.reads.get(path))
      const own = spotIn(path, line)
      const start = box.getBoundingClientRect().top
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
    [scroller, look, spotOff, settles, sticks, pathNow, noted],
  )

  const place = React.useCallback((path: string, box: HTMLElement | null) => {
    if (box === null) boxes.current.delete(path)
    else boxes.current.set(path, box)
  }, [])

  const boxOf = React.useCallback(
    (path: string) => boxes.current.get(path) ?? null,
    [],
  )

  return { current: shown, jump, toStart, hold, holdShape, place, boxOf }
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
