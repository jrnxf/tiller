// A target of text notes (notes spec 5.3 and 5.6): the element of one
// stored text, as an answer. A selection in it shows an "Add note" button
// by the end of the selection. The button opens the note popover. The
// notes of the tray on this text stay marked.
//
// A long press on a phone selects text as in any page. The button shows
// under the selection, so the menu of the system above it stays clear. A
// web page cannot add an item to that menu.
import { Popover } from "@base-ui/react/popover"
import { addDraftNote } from "@jrnxf/tiller/chat/client"
import { knownAnchor, type TextAnchor } from "@jrnxf/tiller/chat/protocol"
import { MessageSquarePlusIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { NotePopover } from "./note-popover"
import { useDraftNotes } from "./note-tray"
import {
  addTarget,
  endOfRange,
  markNotes,
  markPending,
  NOTE_UI,
  rangeOfAnchor,
  selectedIn,
  subscribeSelection,
  type Selected,
} from "./text-anchor"
import { appDrafts } from "@/api/thread-drafts"
import { useThreadActions } from "@/components/thread/thread-actions"
import { KEYLESS } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

// The marks paint with the note color. A highlight takes its style from
// the element its text sits in, so the rule reaches every element of the
// target. Tailwind reads the class names as written, so they spell out
// NOTE_MARK and PENDING_MARK.
const markStyles =
  "[&_*::highlight(tiller-note)]:bg-note [&_*::highlight(tiller-note-pending)]:bg-note"

export type NoteTargetProps = {
  /** The seq of the entry whose stored text this shows. */
  seq: number
  /** The stored text of the entry. */
  source: string
  children: React.ReactNode
  className?: string
}

/**
 * The element of a stored text that takes text notes. Outside a thread page
 * it shows its children alone.
 */
export function NoteTarget(props: NoteTargetProps) {
  const threadId = useThreadActions()?.threadId
  if (threadId === undefined) {
    return <div className={props.className}>{props.children}</div>
  }
  return <ThreadNoteTarget {...props} threadId={threadId} />
}

function ThreadNoteTarget({
  seq,
  source,
  children,
  className,
  threadId,
}: NoteTargetProps & { threadId: string }) {
  const actions = useThreadActions()
  // The element in state, not in a ref: the button and the popover read it
  // as they render.
  const [root, setRoot] = React.useState<HTMLDivElement | null>(null)
  React.useEffect(() => {
    if (root === null) return
    return addTarget({ root, seq, source })
  }, [root, seq, source])
  const selected = React.useSyncExternalStore(
    subscribeSelection,
    () => (root === null ? null : selectedIn(root)),
    () => null,
  )
  // The selection of the open popover. The field takes the focus, and with
  // it the selection of the page, so the popover keeps its own copy.
  const [open, setOpen] = React.useState<Selected | null>(null)
  React.useLayoutEffect(() => {
    if (open === null) return
    return markPending(open.range)
  }, [open])
  const popoverAnchor = React.useMemo(
    () =>
      open === null || root === null ? null : endOfRange(open.range, root),
    [open, root],
  )

  const notes = useDraftNotes(threadId)
  const anchors = React.useMemo(
    () =>
      notes.flatMap((note) => {
        const on = knownAnchor(note.on)
        return on?.kind === "text" && on.seq === seq ? [on] : []
      }),
    [notes, seq],
  )
  React.useLayoutEffect(() => {
    if (root === null) return
    const ranges = anchors.flatMap(
      (on) => rangeOfAnchor(root, on.start, on.end) ?? [],
    )
    markNotes(root, ranges)
    return () => markNotes(root, [])
  }, [anchors, root])

  function add(on: TextAnchor, text: string, send: boolean) {
    // The tray and the composer read the store: flushSync renders them with
    // the note before the form sends, so the note goes with the message.
    flushSync(() => addDraftNote(appDrafts, threadId, { text, on }))
    setOpen(null)
    document.getSelection()?.removeAllRanges()
    const field = actions?.field.current
    if (send) field?.closest("form")?.requestSubmit()
    field?.focus()
  }

  return (
    <div
      ref={setRoot}
      data-slot="note-target"
      className={cn(markStyles, className)}
    >
      {children}
      {selected !== null && open === null && root !== null && (
        <AddNoteButton
          selected={selected}
          context={root}
          onOpen={() => setOpen(selected)}
        />
      )}
      {open !== null && popoverAnchor !== null && (
        <NotePopover
          anchor={popoverAnchor}
          copy={open.anchor.quote}
          mode="add"
          onSubmit={(text, send) => add(open.anchor, text, send)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}

const coarsePointer =
  typeof window === "undefined"
    ? { matches: false }
    : window.matchMedia("(pointer: coarse)")

function subscribeCoarse(listener: () => void): () => void {
  if (!("addEventListener" in coarsePointer)) return () => undefined
  coarsePointer.addEventListener("change", listener)
  return () => coarsePointer.removeEventListener("change", listener)
}

/** The "Add note" button by the end of a selection. */
function AddNoteButton({
  selected,
  context,
  onOpen,
}: {
  selected: Selected
  context: Element
  onOpen: () => void
}) {
  const anchor = React.useMemo(
    () => endOfRange(selected.range, context),
    [selected.range, context],
  )
  // On a phone the end handle of the selection hangs under the line: the
  // button sits below it, so a drag of the handle does not hit the button.
  const coarse = React.useSyncExternalStore(
    subscribeCoarse,
    () => coarsePointer.matches,
    () => false,
  )
  return (
    // The button keeps the focus where it is, so the selection stays: the
    // popup takes no focus, and a press on it does not clear the selection.
    <Popover.Root open modal={false}>
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side="bottom"
          align="end"
          sideOffset={coarse ? 22 : 6}
          collisionPadding={8}
          className="isolate z-50"
        >
          <Popover.Popup
            {...{ [NOTE_UI]: "", [KEYLESS]: "" }}
            initialFocus={false}
            finalFocus={false}
            className="rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
          >
            <button
              type="button"
              data-slot="add-note"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onOpen}
              className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <MessageSquarePlusIcon aria-hidden className="size-3.5" />
              Add note
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
