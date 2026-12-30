// The scroll of the review (review screen spec 3.2 and 3.5): which file is
// at the top, and the place that stays when the page changes round it.
//
// - After a jump the file stays at the top until the owner scrolls, so a
//   diff above it that comes later does not move it. When the file turns
//   out to be the old path of a renamed one, that one takes its place.
// - After that, the line at the top of the view stays. When the files
//   change, `hold` finds the line in the new rows (`keep-line.tsx`). When a
//   box only takes another height, the browser keeps it (scroll anchoring).
// - Another layout, another wrap or another width keeps the place in the
//   file.
import * as React from "react"

import { type FileRead, fileContent, nearestFile } from "@/api/review"
import { nearestRow } from "@/components/notes/diff-move"
import { lineBelow, lineTop } from "@/components/notes/diff-place"

import type { ChangedFile, DiffLine } from "@jrnxf/tiller/chat/client"

import type { Shown } from "./keep-line"

/** A box is at a part of a px, and the scroll is not. */
const SAME_PX = 2

/** The place in a file: how far down, as a part of it and in px. */
type Place = { path: string; part: number; px: number }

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
}

export function useReviewScroll({
  scroller,
  order,
  moved,
  layout,
  landed,
}: {
  scroller: HTMLElement | null
  /** The files in the order of the page. */
  order: readonly ChangedFile[]
  /** The new path of each old path that has no box now. */
  moved: ReadonlyMap<string, string>
  /** Changes when the rows take another shape: the layout, wrap, width. */
  layout: string
  /** A jump ended. */
  landed: () => void
}): ReviewScroll {
  const [current, setCurrent] = React.useState<string | null>(null)
  const [known, setKnown] = React.useState(order)
  let shown = current
  if (known !== order || (shown === null && order.length > 0)) {
    // A file that left gives its place to the nearest one that stays.
    shown = nearestFile(known, order, current ?? "")
    setKnown(order)
    setCurrent(shown)
  }

  const boxes = React.useRef(new Map<string, HTMLElement>())
  /** The file of the last jump, until the owner scrolls. */
  const pin = React.useRef<string | null>(null)
  const at = React.useRef<Place | null>(null)
  const files = React.useRef(order)
  React.useLayoutEffect(() => {
    files.current = order
  })

  /** Reads the file at the top of the view, and the place in it. */
  const look = React.useCallback(() => {
    if (scroller === null) return
    const top = scroller.scrollTop
    // The boxes go down the page in this order, so a few reads find it.
    let low = 0
    let high = files.current.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      const box = boxes.current.get(files.current[middle]?.path ?? "")
      if (box === undefined || box.offsetTop > top + 1) high = middle - 1
      else low = middle
    }
    const path = files.current[low]?.path
    const box = path === undefined ? undefined : boxes.current.get(path)
    if (path === undefined || box === undefined) return
    const px = top - box.offsetTop
    at.current = { path, px, part: px / Math.max(1, box.offsetHeight) }
    if (pin.current === null) setCurrent(path)
  }, [scroller])

  const jump = React.useCallback(
    (path: string) => {
      const box = boxes.current.get(path)
      if (scroller === null || box === undefined) return false
      pin.current = path
      setCurrent(path)
      moveTo(scroller, box.offsetTop)
      look()
      landed()
      return true
    },
    [scroller, look, landed],
  )

  React.useLayoutEffect(() => {
    const to = moved.get(pin.current ?? "")
    if (to !== undefined) jump(to)
  }, [moved, jump])

  const toStart = React.useCallback(() => {
    if (scroller === null) return
    pin.current = null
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
      const pinned = boxes.current.get(pin.current ?? "")
      if (
        pinned === undefined ||
        Math.abs(scroller.scrollTop - pinned.offsetTop) > SAME_PX
      )
        pin.current = null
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

  const hold = React.useCallback(
    (before: Shown, after: Shown) => {
      // After a jump the header of the file holds its place (`sizes`). At
      // the start of the page, the start stays.
      if (scroller === null || pin.current !== null || scroller.scrollTop <= 0)
        return null
      const top = scroller.getBoundingClientRect().top
      // The line under the header that sticks. Its file can be the next one.
      let path: string | undefined
      let edge = top
      for (const { path: one } of before.order) {
        const rect = boxes.current.get(one)?.getBoundingClientRect()
        const head = boxes.current.get(one)?.firstElementChild
        if (rect === undefined || rect.bottom <= top + 1) continue
        edge = top + (head?.getBoundingClientRect().height ?? 0)
        path = one
        if (rect.bottom > edge + 1) break
      }
      const box = boxes.current.get(path ?? "")
      if (path === undefined || box === undefined) return null
      const lines = linesOf(before, path, before.reads.get(path))
      const line = lineBelow(box, edge)
      const to = line === null ? null : nearestLine(line)
      const from = to === null ? null : lineTop(box, to.from)
      const start = box.getBoundingClientRect().top
      const next = nearestFile(before.order, after.order, path)
      return () => {
        if (next === null) return
        const now = boxes.current.get(next)
        if (now === undefined) return
        const line = to === null ? null : lineTop(now, to.to)
        const moved =
          next !== path
            ? now.getBoundingClientRect().top - top
            : line !== null && from !== null
              ? line - from
              : now.getBoundingClientRect().top - start
        if (Math.abs(moved) >= 0.5) moveTo(scroller, scroller.scrollTop + moved)
        look()
      }

      function nearestLine(index: number) {
        const next = path === undefined ? undefined : after.reads.get(path)
        const now = linesOf(after, path ?? "", next)
        if (now === lines) return { from: index, to: index }
        return nearestRow(lines, now, index)
      }
    },
    [scroller, look],
  )

  const place = React.useCallback((path: string, box: HTMLElement | null) => {
    if (box === null) boxes.current.delete(path)
    else boxes.current.set(path, box)
  }, [])

  return { current: shown, jump, toStart, hold, place }
}
