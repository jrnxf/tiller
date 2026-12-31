// The drawer that holds the review on a wide window (review screen spec 3.1).
// It stands at the right side of the app, beside the chat, and it can grow
// over the whole app. The shell, the thread view and the review read this
// store, because each of them gives way to the drawer. A phone has no drawer.
import * as React from "react"

import { isPhoneNow, reducedMotion } from "@/hooks/use-media-query"
import { CHAT_MIN, readWidth, type Side, writeWidth } from "@/lib/side-width"

export const DRAWER: Side = {
  key: "tiller:review-drawer-width",
  initial: 720,
  min: 480,
  max: Number.POSITIVE_INFINITY,
}

/**
 * The least room for the chat and the drawer side by side. With less, the
 * drawer covers the app.
 */
export const BESIDE_FROM = CHAT_MIN + DRAWER.min

/**
 * Ends a move whose `transitionend` does not come: a move to the place where
 * the drawer is already. The slide takes 340ms, and its first frame can be
 * late.
 */
const MOVE_ENDS_MS = 900

/** The part of the window that got the last press or focus. */
type Part = "review" | "chat"

type Kept = {
  /** The thread of the open review, or null with no drawer. */
  thread: string | null
  /** The width that the shell leaves for the chat and the drawer. */
  room: number
  /** The width that the owner gave the drawer. */
  picked: number
  /** The owner made it cover the app. */
  expanded: boolean
  /** A press of the pointer moves it now. */
  moving: boolean
  /** It is on its way out. The review is closed for each other part. */
  leaving: boolean
  /** It slides in when it mounts. */
  enters: boolean
  part: Part
  /** Counts each call for the file that the open review is at already. */
  asks: number
}

export type DrawerState = Kept & {
  /** The chat and the drawer have room side by side. */
  fits: boolean
  /** The drawer covers the app. */
  full: boolean
  /** The review has the layout of the whole app, also on its way out. */
  wide: boolean
  /** The drawer takes room beside the chat, also under a full one. */
  beside: boolean
}

const REST = {
  thread: null,
  expanded: false,
  moving: false,
  leaving: false,
  enters: false,
  part: "review",
} satisfies Partial<Kept>

function derive(kept: Kept): DrawerState {
  const fits = kept.room >= BESIDE_FROM
  const open = kept.thread !== null && !kept.leaving
  return {
    ...kept,
    fits,
    full: open && (kept.expanded || !fits),
    wide: kept.expanded || !fits,
    beside: open && fits,
  }
}

let state = derive({
  ...REST,
  room: 0,
  picked: readWidth(DRAWER),
  asks: 0,
})
/**
 * What had the focus before an open drawer last covered the app or gave it
 * back.
 */
let from: Element | null = null
let closes: (() => void) | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let holds = 0
const readers = new Set<() => void>()

/** The width that shows: the chat keeps its least width. */
const shownWidth = (picked: number, { fits, room } = state) =>
  Math.min(picked, fits ? room - CHAT_MIN : Math.max(DRAWER.min, room))

/** The boxes that `DrawerSized` draws. */
const sized = new Set<HTMLElement>()

/** Gives the width of each step of a drag to a box. Gives what ends it. */
export function sizeByDrawer(box: HTMLElement) {
  sized.add(box)
  return () => {
    sized.delete(box)
  }
}

function set(next: Partial<Kept>) {
  const was = state
  state = derive({ ...state, ...next })
  // A review that opens over the app takes the focus to its files.
  if (was.full !== state.full)
    from = was.thread === state.thread ? document.activeElement : null
  for (const read of readers) read()
}

function subscribe(read: () => void) {
  readers.add(read)
  return () => {
    readers.delete(read)
  }
}

/** A value of the drawer. `select` gives a plain value, or a kept object. */
export function useDrawer<T>(select: (state: DrawerState) => T): T {
  return React.useSyncExternalStore(subscribe, () => select(state))
}

export const drawerNow = (): DrawerState => state

export const focusBeforeFull = (): Element | null => from

/**
 * Which part takes a key while the review stands beside the chat: the one that
 * got the last press or focus. So a letter never goes to both. Null with no
 * drawer: a phone, or no open review.
 */
export function keysGoTo(): Part | null {
  if (state.thread === null || state.leaving) return null
  return state.full ? "review" : state.part
}

// --- The parts of the shell ---------------------------------------------------

let host: HTMLElement | null = null
let frame: HTMLElement | null = null

let note: HTMLElement | null = null
let grow: HTMLElement | null = null

/** The box that the drawer draws into, beside the app and not in it. */
export function setDrawerHost(box: HTMLElement | null) {
  host = box
  for (const read of readers) read()
}
export const useDrawerHost = () =>
  React.useSyncExternalStore(subscribe, () => host)
/** The ref of the popover of an open note, which the page holds and not `host`. */
export function setDrawerNote(box: HTMLElement) {
  note = box
  return () => {
    if (note === box) note = null
  }
}
/** The ref of the button that grows the drawer. */
export function setGrowButton(button: HTMLElement | null) {
  grow = button
  return () => {
    if (grow === button) grow = null
  }
}
export const onGrowButton = (element: Node) => Boolean(grow?.contains(element))
/** In the review, or in the popover of its open note. */
export const inDrawer = (element: Node | null) =>
  Boolean(host?.contains(element) || note?.contains(element))

/** The app: the sidebar and the page. */
export function setAppFrame(box: HTMLElement | null) {
  frame = box
}

/** The ref of the column of the page. Its width is the room of the drawer. */
export function measureRoom(column: HTMLElement | null) {
  if (column === null) return
  const read = () => {
    const room = column.clientWidth
    if (room !== state.room) set({ room })
  }
  read()
  const sizes = new ResizeObserver(read)
  sizes.observe(column)
  return () => sizes.disconnect()
}

// --- The width ----------------------------------------------------------------

export const drawerWidth = () => shownWidth(state.picked)
/** The largest width that a drag can give. */
export const drawerMax = () => Math.max(DRAWER.min, state.room - CHAT_MIN)
/** The width that a drag shows now. Null with no drag. */
let dragged: number | null = null
function showWidth(width: number) {
  for (const box of sized) box.style.setProperty("--drawer-width", `${width}px`)
}
/** A drag moves the edge with no render. */
export function dragDrawer(width: number) {
  dragged = Math.round(Math.min(Math.max(width, DRAWER.min), drawerMax()))
  showWidth(dragged)
}
/** The end of a drag. */
export function dropDrawer() {
  if (dragged !== null) keepDrawer(dragged)
}
export function keepDrawer(width: number) {
  dragged = null
  writeWidth(DRAWER, width)
  set({ picked: width })
  // React writes only a value that changed, and a drag wrote past it.
  showWidth(drawerWidth())
}

// --- The moves ----------------------------------------------------------------

/** Starts the time of a move again. */
function move() {
  clearTimeout(timer)
  timer = setTimeout(endMove, MOVE_ENDS_MS)
}

/** The drawer is at its place. */
export function endMove() {
  clearTimeout(timer)
  const close = closes
  closes = null
  set({ moving: false, enters: false })
  close?.()
}

/** A press of the pointer moves the drawer. A key moves nothing. */
export const isPointer = (event: Event | undefined): boolean =>
  event instanceof MouseEvent && event.detail > 0

/** The next review slides in, when a press of the pointer opens it. */
export function enterDrawer() {
  if (isPhoneNow() || !isPointer(window.event) || reducedMotion()) return
  set({ enters: true, moving: true })
  move()
}

/**
 * A call for a place in the open review, also in one that is on its way out.
 * `again`: the address has the file already, so only this count tells.
 */
export function askDrawer(again: boolean) {
  if (state.leaving) expandDrawer(state.expanded, isPointer(window.event))
  set({ asks: state.asks + (again ? 1 : 0), part: "review" })
}

/** Covers the app, or gives the app back. */
export function expandDrawer(expanded: boolean, pointer: boolean) {
  const moving = pointer && !reducedMotion()
  clearTimeout(timer)
  closes = null
  set({ expanded, moving, leaving: false, enters: false })
  if (moving) move()
}

/** Slides the drawer out, then closes the review. */
export function leaveDrawer(pointer: boolean, close: () => void) {
  if (state.thread === null || !pointer || reducedMotion()) {
    clearTimeout(timer)
    closes = null
    close()
    return
  }
  closes = close
  set({ leaving: true, moving: true, enters: false })
  move()
}

/**
 * The review of a thread is on the page. Gives what ends it. The review of a
 * thread that loads gives its place to the full one in one step, so the state
 * goes only when no review takes the drawer again.
 */
export function holdDrawer(thread: string) {
  holds += 1
  if (state.thread !== thread)
    set({ thread, expanded: false, leaving: false, part: "review" })
  const listening = new AbortController()
  const { signal } = listening
  const onPart = ({ target }: Event) => {
    if (!(target instanceof Node)) return
    // Another popup of either part is in neither box, so it changes nothing.
    const part = inDrawer(target)
      ? "review"
      : frame?.contains(target)
        ? "chat"
        : state.part
    if (part !== state.part) set({ part })
  }
  window.addEventListener("pointerdown", onPart, { capture: true, signal })
  window.addEventListener("focusin", onPart, { capture: true, signal })
  return () => {
    listening.abort()
    holds -= 1
    queueMicrotask(() => {
      if (holds > 0) return
      clearTimeout(timer)
      closes = null
      set(REST)
    })
  }
}
