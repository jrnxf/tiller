// The note dock of the review (review screen spec 3.2.1): the notes of the
// draft and its message, under the files. Folded it is one row: the count of
// the notes, a chip for each one, "Add a message" and Send. Open it holds the
// composer of the thread, which it borrows (`composer-dock`), so there is one
// draft with one set of files. It is the last part of the column and takes its
// own room: it covers no line of a file.
import { notePlace } from "@jrnxf/tiller/chat/client"
import { ChevronDownIcon, MessageSquareIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { ICON_BUTTON } from "./parts"
import { NoteTray, useDraftNotes } from "@/components/notes/note-tray"
import {
  type ComposerDock,
  type ComposerState,
  useComposerDock,
  useComposerState,
} from "@/components/thread/composer-dock"
import { useThreadActions } from "@/components/thread/thread-actions"
import { useThreadView } from "@/components/thread/thread-context"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { keyAria, keyLabel, keyRow, matchesKey } from "@/lib/keys"
import { keysGoTo, useDrawer } from "@/lib/review-drawer"
import { openLayer } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

/** How long the row says that a message went. */
const SENT_MS = 2500

/** A receipt that comes sooner shows no "Sending…". */
const SENDING_AFTER_MS = 300

/** From this width the fold button stands beside the composer. */
const ROOMY_FROM = 880

export type ReviewDockProps = {
  threadId: string
  open: boolean
  onOpen: (open: boolean) => void
  /** The width of the review. */
  width: number
  /** The row has room for no chips, and its parts are for a thumb. */
  phone: boolean
  /** The dock is at the end of the screen, over the home bar of a phone. */
  atEnd: boolean
  /** Takes the focus when the part of the dock that had it goes. */
  rest: HTMLElement | null
  /** Goes back to the thread, where a question of the agent shows. */
  onThread: () => void
}

/**
 * The parts under the files: the dock, and a note that waits over it. The
 * toasts stand over both, because their buttons are in the same corner.
 */
export function ReviewFoot({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const box = ref.current
    if (box === null) return
    const page = document.documentElement.style
    const observer = new ResizeObserver(() =>
      page.setProperty("--toast-room", `${box.offsetHeight}px`),
    )
    observer.observe(box)
    return () => {
      observer.disconnect()
      page.removeProperty("--toast-room")
    }
  }, [])
  return (
    <div ref={ref} className="shrink-0">
      {children}
    </div>
  )
}

/**
 * The key of the review that sends the notes and the message, with a dock or
 * with the composer in the chat beside it.
 */
export function useSendKey(dock: ComposerDock | null) {
  React.useEffect(() => {
    if (dock === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return
      if (!matchesKey(event, "review-send") || keysGoTo() === "chat") return
      if (document.querySelector(openLayer) !== null) return
      event.preventDefault()
      dock.submit()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [dock])
}

export function ReviewDock(props: ReviewDockProps) {
  const dock = useComposerDock()
  const ref = React.useRef<HTMLDivElement>(null)
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Notes and message"
      data-slot="review-dock"
      data-panel="review-dock"
      className="relative z-20 shrink-0 border-t bg-background"
    >
      {/* The thread is on its way: the row has its height already. */}
      {dock === null ? (
        <Row phone={props.phone} atEnd={props.atEnd} />
      ) : (
        <Dock {...props} dock={dock} box={ref} />
      )}
    </div>
  )
}

function Dock({
  box,
  dock,
  threadId,
  open,
  onOpen,
  width,
  phone,
  atEnd,
  rest,
  onThread,
}: ReviewDockProps & {
  dock: ComposerDock
  box: React.RefObject<HTMLDivElement | null>
}) {
  const state = useComposerState(dock)
  const field = useThreadActions()?.field
  const slot = React.useRef<HTMLDivElement>(null)
  // The chat keeps its composer until it is out of view: the row needs only
  // its state.
  const moving = useDrawer((drawer) => drawer.moving)
  const waits = moving && !open
  React.useLayoutEffect(
    () =>
      waits || slot.current === null ? undefined : dock.lend(slot.current),
    [dock, waits],
  )

  // A part that goes takes the focus with it. The files get it.
  const keepFocus = React.useCallback(() => {
    requestAnimationFrame(() => {
      const at = document.activeElement
      if (at === null || at === document.body) {
        rest?.focus({ preventScroll: true })
      }
    })
  }, [rest])

  const show = (pointer: boolean) => {
    box.current?.toggleAttribute("data-slides", pointer)
    flushSync(() => onOpen(true))
    field?.current?.focus()
  }

  // Before the editor, which takes each Escape. A list or a popover of the
  // composer closes first. The composer is no child of the dock for React, so
  // the page gives the key.
  React.useEffect(() => {
    const part = box.current
    if (!open || part === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return
      if (document.querySelector(openLayer) !== null) return
      event.preventDefault()
      event.stopPropagation()
      flushSync(() => onOpen(false))
      rest?.focus({ preventScroll: true })
    }
    part.addEventListener("keydown", onKey, true)
    return () => part.removeEventListener("keydown", onKey, true)
  }, [open, box, onOpen, rest])

  // --- The send ---------------------------------------------------------------
  // What the row says of the newest send. Empty while a receipt can still come
  // at once. Null when there is nothing to say.
  const [sent, setSent] = React.useState<string | null>(null)
  const newest = React.useRef(0)
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  /** Says a word now, and the next one after a time. */
  const say = React.useCallback(
    (now: string | null, next?: { word: string | null; after: number }) => {
      clearTimeout(timer.current)
      setSent(now)
      if (next === undefined) return
      timer.current = setTimeout(() => setSent(next.word), next.after)
    },
    [],
  )
  React.useEffect(
    () => () => {
      newest.current += 1
      clearTimeout(timer.current)
    },
    [],
  )
  /** The reason and what to do about it are in the composer. */
  const showTrouble = React.useCallback(() => {
    box.current?.toggleAttribute("data-slides", false)
    onOpen(true)
  }, [box, onOpen])
  React.useEffect(
    () =>
      dock.onSent((end) => {
        const own = ++newest.current
        say("", { word: "Sending…", after: SENDING_AFTER_MS })
        void end.then((how) => {
          if (own !== newest.current) return
          if (how === "taken" || how === "queued") {
            say(how === "queued" ? "Queued for the next turn." : "Sent.", {
              word: null,
              after: SENT_MS,
            })
            return
          }
          // A message that waits for the machine has its own word in the row.
          say(null)
          // The reason can be the same as last time, so it is no new trouble.
          if (how === "refused") showTrouble()
        })
        onOpen(false)
        if (box.current?.contains(document.activeElement) === true) {
          rest?.focus({ preventScroll: true })
        }
        keepFocus()
      }),
    [dock, onOpen, box, rest, keepFocus, say, showTrouble],
  )
  // A message that did not go opens the dock. The focus stays where it is.
  const { trouble } = state
  const known = React.useRef(trouble)
  React.useEffect(() => {
    if (known.current === trouble) return
    known.current = trouble
    if (trouble === null) return
    // oxlint-disable-next-line react/set-state-in-effect -- the composer tells of a refusal by its state alone, and it ends the word of an older send
    say(null)
    showTrouble()
  }, [trouble, say, showTrouble])

  const composes = open && !state.question
  return (
    <>
      <span role="status" className="sr-only">
        {sent ?? waitsWord(state)}
      </span>
      {state.question ? (
        <Row phone={phone} atEnd={atEnd}>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            The agent asks a question.
          </span>
          <Button
            size={phone ? "touch" : "sm"}
            variant="outline"
            onClick={onThread}
          >
            Answer in the thread
          </Button>
        </Row>
      ) : (
        !open && (
          <DockRow
            dock={dock}
            state={state}
            threadId={threadId}
            phone={phone}
            atEnd={atEnd}
            sent={sent}
            onOpen={show}
            keepFocus={keepFocus}
          />
        )
      )}
      <div
        ref={slot}
        hidden={!composes}
        data-slot="review-dock-composer"
        className={width >= ROOMY_FROM ? "pt-3" : "pt-9"}
      />
      {composes && (
        <button
          type="button"
          aria-label="Fold the message"
          title="Fold (Esc)"
          onClick={() => {
            onOpen(false)
            keepFocus()
          }}
          className={cn(
            ICON_BUTTON,
            // A thumb needs more room than the mark.
            "absolute top-1.5 right-2.5 after:absolute after:-inset-2.5",
          )}
        >
          <ChevronDownIcon className="size-3.5" />
        </button>
      )}
    </>
  )
}

/** A row of the folded dock. */
function Row({
  phone,
  atEnd,
  children,
}: {
  phone: boolean
  atEnd: boolean
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="review-dock-row"
      data-narrow={phone && atEnd ? "" : undefined}
    >
      <div
        className={cn(
          "relative flex items-center gap-2 pr-3 pl-4",
          phone ? "h-14" : "h-12",
        )}
      >
        {children}
      </div>
    </div>
  )
}

function waitsWord({ waiting }: ComposerState): string {
  if (waiting === 0) return ""
  return `${waiting} ${waiting === 1 ? "message waits" : "messages wait"} to send`
}

/**
 * The text of the row: how the newest send goes, what waits for the owner, or
 * what the draft holds. An older refusal shows again after the word of a send.
 */
function wordOf(state: ComposerState, sent: string | null): string {
  if (sent !== null) return sent
  if (state.trouble !== null) return state.trouble
  if (state.off !== null && state.off !== "") return state.off
  const files =
    state.files === 0
      ? ""
      : `${state.files} ${state.files === 1 ? "file" : "files"}`
  const text = state.text.trim()
  if (text !== "" || files !== "") {
    return [text, files].filter((part) => part !== "").join(" · ")
  }
  return waitsWord(state) || "Add a message"
}

/** The folded dock. A press on any free part of it opens the composer. */
function DockRow({
  dock,
  state,
  threadId,
  phone,
  atEnd,
  sent,
  onOpen,
  keepFocus,
}: {
  dock: ComposerDock
  state: ComposerState
  threadId: string
  phone: boolean
  atEnd: boolean
  sent: string | null
  onOpen: (pointer: boolean) => void
  keepFocus: () => void
}) {
  const notes = useDraftNotes(threadId)
  const view = useThreadView()
  const lists = { entries: view?.log.entries ?? [], turns: view?.turns ?? [] }
  const key = keyRow("review-send").chord
  const count = notes.length
  const holds = count > 0 || state.files > 0 || state.text.trim() !== ""
  return (
    <Row phone={phone} atEnd={atEnd}>
      {phone && (
        <MessageSquareIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
      {count > 0 && (
        <span
          className={cn(
            "shrink-0 num",
            phone ? "text-sm" : "text-xs text-muted-foreground",
          )}
        >
          {count} {count === 1 ? "note" : "notes"}
        </span>
      )}
      {!phone && (
        <NoteTray
          compact
          notes={notes}
          placeOf={(note) => notePlace(note, lists)}
          onRemove={(note) => {
            dock.removeNote(note)
            keepFocus()
          }}
          onShow={dock.show}
          className="z-10 min-w-0"
        />
      )}
      <button
        type="button"
        data-slot="review-dock-open"
        aria-expanded={false}
        onClick={(event) => {
          // The second press of a double press on Send lands here.
          if (event.detail < 2) onOpen(event.detail > 0)
        }}
        onFocus={(event) => {
          // A Tab to it opens it. A press does so on its click.
          if (event.currentTarget.matches(":focus-visible")) onOpen(false)
        }}
        className={cn(
          "h-7 min-w-24 flex-1 rounded-lg px-2 text-left text-muted-foreground outline-none after:absolute after:inset-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
          phone ? "text-sm" : "text-xs",
        )}
      >
        <span
          className={cn(
            "block truncate",
            sent === null && state.trouble !== null && "text-destructive",
          )}
        >
          {wordOf(state, sent)}
        </span>
      </button>
      {holds && state.send !== null && (
        <Button
          size={phone ? "touch" : "sm"}
          disabled={!state.ready}
          aria-keyshortcuts={keyAria(key)}
          className="relative z-10"
          onClick={dock.submit}
        >
          {state.pending && <Spinner className="size-3" />}
          {state.send}
          {!phone && (
            <span aria-hidden className="opacity-60">
              {keyLabel(key)}
            </span>
          )}
        </Button>
      )}
    </Row>
  )
}
