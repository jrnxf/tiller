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
import { openLayer } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

/** How long the row says that a message went. */
const SENT_MS = 2500

/** From this width the fold button stands beside the composer. */
const ROOMY_FROM = 880

export type ReviewDockProps = {
  threadId: string
  open: boolean
  onOpen: (open: boolean) => void
  /** The width of the review. */
  width: number
  /** The chips have room in the row. */
  beside: boolean
  /** Takes the focus when the part of the dock that had it goes. */
  rest: HTMLElement | null
  /** Goes back to the thread, where a question of the agent shows. */
  onThread: () => void
}

export function ReviewDock(props: ReviewDockProps) {
  const dock = useComposerDock()
  const ref = React.useRef<HTMLDivElement>(null)
  // The toasts stand over the dock: Send is in their corner.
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
  }, [ref])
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
        <Row beside={props.beside} />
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
  beside,
  rest,
  onThread,
}: ReviewDockProps & {
  dock: ComposerDock
  box: React.RefObject<HTMLDivElement | null>
}) {
  const state = useComposerState(dock)
  const field = useThreadActions()?.field
  const slot = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(
    () => (slot.current === null ? undefined : dock.lend(slot.current)),
    [dock],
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
  const [sent, setSent] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (sent === null) return
    const timer = setTimeout(() => setSent(null), SENT_MS)
    return () => clearTimeout(timer)
  }, [sent])
  React.useEffect(
    () =>
      dock.onSent((place) => {
        // Whether the machine has it already is not known here.
        setSent(place === "queue" ? "Queued for the next turn." : "Sent.")
        onOpen(false)
        if (box.current?.contains(document.activeElement) === true) {
          rest?.focus({ preventScroll: true })
        }
        keepFocus()
      }),
    [dock, onOpen, box, rest, keepFocus],
  )
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return
      if (!matchesKey(event, "review-send")) return
      if (document.querySelector(openLayer) !== null) return
      event.preventDefault()
      dock.submit()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [dock])

  // A message that did not go opens the dock: its reason and what to do about
  // it are in the composer. The focus stays where it is.
  const { trouble } = state
  const known = React.useRef(trouble)
  React.useEffect(() => {
    if (known.current === trouble) return
    known.current = trouble
    if (trouble === null) return
    box.current?.toggleAttribute("data-slides", false)
    onOpen(true)
  }, [trouble, onOpen, box])

  const composes = open && !state.question
  return (
    <>
      <span role="status" className="sr-only">
        {sent}
      </span>
      {state.question ? (
        <Row beside={beside}>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            The agent asks a question.
          </span>
          <Button
            size={beside ? "sm" : "touch"}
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
            beside={beside}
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
            "absolute top-1.5 right-2.5 after:absolute after:-inset-2",
          )}
        >
          <ChevronDownIcon className="size-3.5" />
        </button>
      )}
    </>
  )
}

/** A row of the folded dock, over the home bar of a phone. */
function Row({
  beside,
  children,
}: {
  beside: boolean
  children?: React.ReactNode
}) {
  return (
    <div data-slot="review-dock-row" data-narrow={beside ? undefined : ""}>
      <div
        className={cn(
          "relative flex items-center gap-2 pr-3 pl-4",
          beside ? "h-12" : "h-14",
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** The text of the row: what waits for the owner, or what the draft holds. */
function wordOf(state: ComposerState, sent: string | null): string {
  if (state.trouble !== null) return state.trouble
  if (sent !== null && state.waiting === 0) return sent
  if (state.off !== null && state.off !== "") return state.off
  const files =
    state.files === 0
      ? ""
      : `${state.files} ${state.files === 1 ? "file" : "files"}`
  const text = state.text.trim()
  if (text !== "" || files !== "") {
    return [text, files].filter((part) => part !== "").join(" · ")
  }
  if (state.waiting > 0) {
    return `${state.waiting} ${state.waiting === 1 ? "message waits" : "messages wait"} to send`
  }
  return "Add a message"
}

/** The folded dock. A press on any free part of it opens the composer. */
function DockRow({
  dock,
  state,
  threadId,
  beside,
  sent,
  onOpen,
  keepFocus,
}: {
  dock: ComposerDock
  state: ComposerState
  threadId: string
  beside: boolean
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
    <Row beside={beside}>
      {!beside && (
        <MessageSquareIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
      {count > 0 && (
        <span
          className={cn(
            "shrink-0 num",
            beside ? "text-xs text-muted-foreground" : "text-sm",
          )}
        >
          {count} {count === 1 ? "note" : "notes"}
        </span>
      )}
      {beside && (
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
        onClick={(event) => onOpen(event.detail > 0)}
        onFocus={(event) => {
          // A Tab to it opens it. A press does so on its click.
          if (event.currentTarget.matches(":focus-visible")) onOpen(false)
        }}
        className={cn(
          "h-7 min-w-24 flex-1 rounded-lg px-2 text-left text-muted-foreground outline-none after:absolute after:inset-0 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
          beside ? "text-xs" : "text-sm",
        )}
      >
        <span
          className={cn(
            "block truncate",
            state.trouble !== null && "text-destructive",
          )}
        >
          {wordOf(state, sent)}
        </span>
      </button>
      {holds && state.send !== null && (
        <Button
          size={beside ? "sm" : "touch"}
          disabled={!state.ready}
          aria-keyshortcuts={keyAria(key)}
          className="relative z-10"
          onClick={dock.submit}
        >
          {state.pending && <Spinner className="size-3" />}
          {state.send}
          {beside && (
            <span aria-hidden className="opacity-60">
              {keyLabel(key)}
            </span>
          )}
        </Button>
      )}
    </Row>
  )
}
