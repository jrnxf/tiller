// What the thread view knows, for the parts in its slots (the panel, and
// later parts): the log it follows and the source that serves it. A slot
// reads it here, so it opens no second stream of the thread.
import * as React from "react"

import type { ThreadLog, ThreadTurn } from "@jrnxf/tiller/chat/client"
import type { SourceInfo } from "@jrnxf/tiller/chat/protocol"

export type ThreadViewContext = {
  log: ThreadLog
  /** The source that serves the view, for "This Mac". */
  info: SourceInfo | null
  /** The time now on the clock of the runner, as the view ticks it. */
  now: number
  /** The turns of the view, for the steps that Spent counts. */
  turns: readonly ThreadTurn[]
  /**
   * Scrolls the conversation to its end, for a send from the panel. It
   * returns a call that puts the place back, for a refused send.
   */
  toEnd: () => () => void
}

const Context = React.createContext<ThreadViewContext | null>(null)

export const ThreadViewProvider = Context.Provider

/**
 * Where the thread panel shows: beside the conversation, or in the more
 * sheet of the phone (spec 5.12).
 */
export const PanelPlaceContext = React.createContext<"side" | "sheet">("side")

/**
 * The entry that the view opens at, from a hit of the log search: its `seq`,
 * the draft id when it is a message that the owner sent into a turn, the
 * words of the search, and the ref of the part that shows it. Null for a view that opens at no entry.
 */
export type OpenPlace = {
  seq: number
  steer: string | null
  words: string | undefined
  part: React.RefObject<HTMLDivElement | null>
}

export const OpenPlaceContext = React.createContext<OpenPlace | null>(null)

/** The ref for a part that shows the entry of `OpenPlaceContext`. */
export function usePlaceRef(
  shows: (place: OpenPlace) => boolean,
): React.RefObject<HTMLDivElement | null> | undefined {
  const place = React.useContext(OpenPlaceContext)
  return place !== null && shows(place) ? place.part : undefined
}

/** The log of the thread view around the caller, or null outside one. */
export function useThreadView(): ThreadViewContext | null {
  return React.useContext(Context)
}

/**
 * Whether the panel of a thread shows. The owner's pick of each thread wins,
 * kept in the storage of the browser. With no pick, the panel shows only
 * when it has something to show (`fallback`): a turn that ended after it
 * changed files or linked a pull request. So a new thread opens with no
 * panel, as T3 Code, Cursor and Zed open with no changes view. The view
 * stores that the thread has work, so its skeleton on the next visit opens
 * the panel before the log comes, with no jump. Storage that fails (a
 * private window) keeps the pick for this page only.
 */
export function usePanelOpen(
  thread: string | undefined,
  fallback = false,
): [boolean, () => void] {
  const key = thread === undefined ? null : `tiller.thread-panel.${thread}`
  const workKey =
    thread === undefined ? null : `tiller.thread-panel-work.${thread}`
  const read = React.useCallback((): boolean | null => {
    if (key === null) return null
    try {
      const pick = localStorage.getItem(key)
      return pick === "open" ? true : pick === "closed" ? false : null
    } catch {
      return null
    }
  }, [key])
  const readWork = React.useCallback((): boolean => {
    if (workKey === null) return false
    try {
      return localStorage.getItem(workKey) === "1"
    } catch {
      return false
    }
  }, [workKey])
  const [pick, setPick] = React.useState(read)
  const [storedWork, setStoredWork] = React.useState(readWork)
  // A new thread in the same view reads its own pick.
  const [shownKey, setShownKey] = React.useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setPick(read())
    setStoredWork(readWork())
  }
  React.useEffect(() => {
    if (!fallback || workKey === null) return
    try {
      localStorage.setItem(workKey, "1")
    } catch {
      // The skeleton of the next visit opens with no panel.
    }
  }, [fallback, workKey])
  const open = pick ?? (fallback || storedWork)
  const toggle = React.useCallback(() => {
    const next = !open
    setPick(next)
    if (key === null) return
    try {
      localStorage.setItem(key, next ? "open" : "closed")
    } catch {
      // The pick holds for this page only.
    }
  }, [key, open])
  return [open, toggle]
}
