// The scroll of the review (review screen spec 3.2 and 3.5): which file is
// at the top, and the place that stays when the page changes round it.
//
// - After a jump the file stays at the top until the owner scrolls, so a
//   diff above it that comes later does not move it.
// - After that, the browser keeps the row at the top of the view (scroll
//   anchoring). The live changes (issue 07) lean on the same rule.
// - Another layout, another wrap or another width keeps the place in the
//   file.
import * as React from "react"

import { nearestFile } from "@/api/review"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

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

export type ReviewScroll = {
  /** The file at the top of the view. */
  current: string | null
  /** Puts the header of a file at the top. False when no box has the path. */
  jump: (path: string) => boolean
  /** Goes back to the first file. */
  toStart: () => void
  /** The box of a file, or null when it leaves. */
  place: (path: string, box: HTMLElement | null) => void
  /** The box of a file, or null for a file that does not show. */
  boxOf: (path: string) => HTMLElement | null
}

export function useReviewScroll({
  scroller,
  order,
  filtered,
  layout,
  landed,
}: {
  scroller: HTMLElement | null
  /** The files in the order of the page. */
  order: readonly ChangedFile[]
  /** The rail has a filter. */
  filtered: boolean
  /** Changes when the rows take another shape: the layout, wrap, width. */
  layout: string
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
  const at = React.useRef<Place | null>(null)
  /** Where the filter took the owner from, until they go somewhere. */
  const home = React.useRef<Home | null>(null)
  const files = React.useRef(order)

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
        ? { path: place.path, px: place.px, held: false }
        : { path: pin.current, px: 0, held: true }
    const has = (path: string) => order.some((file) => file.path === path)
    const back = home.current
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
  }, [order, filtered, shown, scroller, look])

  const jump = React.useCallback(
    (path: string) => {
      const box = boxes.current.get(path)
      if (scroller === null || box === undefined) return false
      pin.current = path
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

  const place = React.useCallback((path: string, box: HTMLElement | null) => {
    if (box === null) boxes.current.delete(path)
    else boxes.current.set(path, box)
  }, [])

  const boxOf = React.useCallback(
    (path: string) => boxes.current.get(path) ?? null,
    [],
  )

  return { current: shown, jump, toStart, place, boxOf }
}
