// The place of the one composer of a thread (review screen spec 3.2.1). The
// composer holds the draft files, the messages on their way and the picks in
// its own state, so it never unmounts, and a second one would not know them.
// It draws into one box, the host, through a portal. The host stands in the
// thread view, and the note dock of the review borrows it: the same composer
// then stands in the dock, with its files and its caret.
import * as React from "react"

import type { Note } from "@jrnxf/tiller/chat/protocol"

/** What the folded dock shows of the composer. */
export type ComposerState = {
  /** A question of the agent stands in the place of the composer. */
  question: boolean
  text: string
  /** The count of the draft files. */
  files: number
  /** The word on Send now, or null when nothing can send. */
  send: string | null
  /** Send takes a press now. */
  ready: boolean
  /** An upload holds the send. */
  pending: boolean
  /** Why nothing can send: the thread is off, or its machine is. */
  off: string | null
  /** Why the last send, pick or upload did not go. */
  trouble: string | null
  /** The messages that wait on this device for the machine. */
  waiting: number
}

/**
 * How a send ended: the machine took it as the next turn or in its queue, it
 * waits on this device for the machine, or it did not go.
 */
export type SendEnd = "taken" | "queued" | "held" | "refused"

/** What the dock asks of the composer. */
type ComposerActs = {
  /** Sends the draft as the Send button of the composer does. */
  submit: () => void
  /** Takes a note from the draft, as the × of the tray does. */
  removeNote: (note: Note) => void
}

export type ComposerDock = ReturnType<typeof createComposerDock>

const NONE: ComposerState = {
  question: false,
  text: "",
  files: 0,
  send: null,
  ready: false,
  pending: false,
  off: null,
  trouble: null,
  waiting: 0,
}

function sameState(a: ComposerState, b: ComposerState): boolean {
  return (Object.keys(a) as (keyof ComposerState)[]).every(
    (key) => a[key] === b[key],
  )
}

export function createComposerDock() {
  const host = document.createElement("div")
  host.className = "contents"
  let home: HTMLElement | null = null
  let lent = false
  let state = NONE
  let acts: ComposerActs | null = null
  let shows: ((note: Note) => void) | null = null
  const readers = new Set<() => void>()
  const sends = new Set<(end: Promise<SendEnd>) => void>()
  const tell = () => {
    for (const read of readers) read()
  }
  return {
    /** The box that the composer draws into. */
    host,
    /** The ref of the place in the thread view. */
    home: (box: HTMLElement | null) => {
      home = box
      if (box !== null && !lent) box.append(host)
    },
    /**
     * Moves the composer into a slot. The place in the thread view keeps its
     * height, so nothing there moves. Gives the way back.
     */
    lend: (slot: HTMLElement) => {
      const place = home
      const height = host.firstElementChild?.getBoundingClientRect().height ?? 0
      if (place !== null) {
        place.style.cssText = `display: block; flex-shrink: 0; height: ${height}px`
      }
      lent = true
      slot.append(host)
      tell()
      return () => {
        lent = false
        if (place !== null) place.style.cssText = ""
        home?.append(host)
        tell()
      }
    },
    isLent: () => lent,
    subscribe: (read: () => void) => {
      readers.add(read)
      return () => {
        readers.delete(read)
      }
    },
    state: () => state,
    /** The composer says what it holds. */
    report: (next: ComposerState) => {
      if (sameState(state, next)) return
      state = next
      tell()
    },
    /** The composer gives its acts. */
    serve: (next: ComposerActs) => {
      acts = next
      return () => {
        if (acts === next) acts = null
      }
    },
    submit: () => acts?.submit(),
    removeNote: (note: Note) => acts?.removeNote(note),
    /** The draft left the composer. `end` comes with the receipt. */
    sent: (end: Promise<SendEnd>) => {
      for (const told of sends) told(end)
    },
    onSent: (told: (end: Promise<SendEnd>) => void) => {
      sends.add(told)
      return () => {
        sends.delete(told)
      }
    },
    /** A press on a chip of the tray, for the review to go to its lines. */
    show: (note: Note) => shows?.(note),
    onShow: (next: (note: Note) => void) => {
      shows = next
      return () => {
        if (shows === next) shows = null
      }
    },
  }
}

export const ComposerDockContext = React.createContext<ComposerDock | null>(
  null,
)

/** The place of the composer of the thread view, or null with no view. */
export function useComposerDock(): ComposerDock | null {
  return React.useContext(ComposerDockContext)
}

const nothing = () => () => {}

/** True while a dock has the composer. */
export function useIsLent(dock: ComposerDock | null): boolean {
  return React.useSyncExternalStore(
    dock?.subscribe ?? nothing,
    dock?.isLent ?? (() => false),
  )
}

/** What the composer holds now. */
export function useComposerState(dock: ComposerDock | null): ComposerState {
  return React.useSyncExternalStore(
    dock?.subscribe ?? nothing,
    dock?.state ?? (() => NONE),
  )
}
