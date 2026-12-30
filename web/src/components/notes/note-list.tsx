// The notes of a sent message (notes spec 5.7, after the send): a list in
// the owner's bubble, after the text. Each note shows its number (the `n`
// of the prompt text), the place, the copy in two lines at most, and the
// comment. A click on a note scrolls to its target and marks it for 2s.
// A note whose target is gone shows its full copy in place (rule 1).
import {
  noteCopy,
  noteKind,
  notePlace,
  type NoteKind,
  type ThreadEntry,
  type ThreadTurn,
} from "@jrnxf/tiller/chat/client"
import { knownAnchor, type Note } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { KIND_ICON, KIND_NAME } from "./note-tray"
import {
  markPending,
  rangeOfAnchor,
  textTargetOf,
  useTextTargetShown,
} from "./text-anchor"
import { useConversationScroller } from "@/components/ai/conversation"
import { useThreadView } from "@/components/thread/thread-view"
import { scrollMotion } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/** A note as the bubble shows it. */
export type BubbleNote = {
  id: string
  /** The `n` of the prompt text: the place of the note in its message + 1. */
  number: number
  kind: NoteKind
  place: string
  copy: string
  comment: string
  /**
   * The stored text that a click marks. Null when the target is gone (an
   * entry out of the loaded range), and for a kind with no target in the
   * app yet (a diff, a page, a kind that this reader does not know).
   */
  target: { seq: number; start: number; end: number } | null
}

/** The notes of a message, with the place and the target of each. */
export function bubbleNotes(
  notes: readonly Note[],
  entries: readonly ThreadEntry[],
  turns: readonly Pick<ThreadTurn, "id">[],
): BubbleNote[] {
  const loaded = new Set(entries.map((entry) => entry.seq))
  return notes.map((note, index) => {
    const on = knownAnchor(note.on)
    return {
      id: note.id,
      number: index + 1,
      kind: noteKind(note),
      place: notePlace(note, { entries, turns }),
      copy: noteCopy(note.on),
      comment: note.text,
      target:
        on?.kind === "text" && loaded.has(on.seq)
          ? { seq: on.seq, start: on.start, end: on.end }
          : null,
    }
  })
}

/** How long a target stays marked after the scroll to it stops. */
const MARK_MS = 2000

/** The time with no scroll event after which a scroll counts as stopped. */
const SCROLL_IDLE_MS = 150

// The mark of the last click. A second click ends it and starts its own.
let endMark: (() => void) | null = null

/**
 * Marks `range`, and clears the mark 2s after the scroll to it stops: a
 * slow scroll does not use up the time. A scroll that never starts counts
 * as stopped after `SCROLL_IDLE_MS`.
 */
function markFor2s(range: Range): void {
  endMark?.()
  const clear = markPending(range)
  let idle: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  // Only a scroll that moves the target counts: one of a view that holds
  // it, as the scroll view of the conversation. A scroll of a code block or
  // of the tray does not.
  const holder = range.commonAncestorContainer
  const onScroll = (event: Event) => {
    if (!(event.target instanceof Node) || !event.target.contains(holder)) {
      return
    }
    clearTimeout(idle)
    idle = setTimeout(stopped, SCROLL_IDLE_MS)
  }
  function stopped() {
    document.removeEventListener("scroll", onScroll, true)
    timer = setTimeout(end, MARK_MS)
  }
  function end() {
    clearTimeout(idle)
    clearTimeout(timer)
    document.removeEventListener("scroll", onScroll, true)
    clear()
    if (endMark === end) endMark = null
  }
  // A scroll event of the viewport does not bubble, so the listener captures.
  document.addEventListener("scroll", onScroll, true)
  idle = setTimeout(stopped, SCROLL_IDLE_MS)
  endMark = end
}

type ScrollToMessage = ReturnType<
  typeof useConversationScroller
>["scrollToMessage"]

/**
 * Scrolls the stored text of a target to the middle of the view and marks
 * it for 2s. The scroll goes through the scroller of the conversation, so a
 * view that follows the end lets go of it: a resize during the scroll does
 * not pull the view back to the end. False when the page does not show the
 * target.
 */
function goToTarget(
  target: NonNullable<BubbleNote["target"]>,
  scrollToMessage: ScrollToMessage,
): boolean {
  const shown = textTargetOf(target.seq)
  const range =
    shown === undefined
      ? null
      : rangeOfAnchor(shown.root, target.start, target.end)
  if (shown === undefined || range === null) return false
  const behavior = scrollMotion()
  const item = shown.root.closest<HTMLElement>("[data-message-id]")
  const id = item?.dataset.messageId
  let moved = false
  if (item !== null && id !== undefined) {
    // The scroller centers the item. The margin moves that stop by the
    // offset of the range in the item, so the range lands in the middle.
    const box = item.getBoundingClientRect()
    const words = range.getBoundingClientRect()
    moved = scrollToMessage(id, {
      align: "center",
      behavior,
      scrollMargin: box.top - words.top + (box.height - words.height) / 2,
    })
  }
  if (!moved) {
    const element = range.startContainer.parentElement ?? shown.root
    element.scrollIntoView({ block: "center", behavior })
  }
  markFor2s(range)
  return true
}

/** The list of the notes of a sent message. Nothing with no notes. */
export function NoteList({
  notes,
  className,
}: {
  notes: readonly Note[]
  className?: string
}) {
  const { log, turns } = useThreadView()
  const { scrollToMessage } = useConversationScroller()
  const rows = React.useMemo(
    () => bubbleNotes(notes, log.entries, turns),
    [notes, log.entries, turns],
  )
  if (rows.length === 0) return null
  return (
    <ol
      data-slot="note-list"
      aria-label="Notes"
      className={cn(
        "flex flex-col gap-1.5 text-xs/4.5 whitespace-normal",
        className,
      )}
    >
      {rows.map((row) => (
        <NoteRow key={row.id} row={row} scrollToMessage={scrollToMessage} />
      ))}
    </ol>
  )
}

function NoteRow({
  row,
  scrollToMessage,
}: {
  row: BubbleNote
  scrollToMessage: ScrollToMessage
}) {
  const Icon = KIND_ICON[row.kind]
  const { target } = row
  // The page shows the target: not a fold that is closed, not a gone entry.
  const shown = useTextTargetShown(target?.seq ?? null)
  // A click that found no range on the page shows the full copy. The button
  // stays, so the focus stays on it and a later click tries again.
  const [open, setOpen] = React.useState(false)
  const full = open || target === null || !shown
  const code = row.kind === "diff" || row.kind === "page"
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="font-medium text-muted-foreground num">
          <span className="sr-only">{KIND_NAME[row.kind]} </span>
          {row.number}
        </span>
        <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 truncate", code && "font-mono")}>
          {row.place}
        </span>
      </span>
      {row.copy !== "" && (
        <span
          data-slot="note-copy"
          className={cn(
            "border-l-2 border-note-line pl-2 text-muted-foreground",
            row.kind === "diff"
              ? "font-mono whitespace-pre-wrap"
              : "whitespace-pre-line",
            !full && "line-clamp-2",
          )}
        >
          {row.copy}
        </span>
      )}
      {row.comment !== "" && (
        <span className="whitespace-pre-wrap text-foreground">
          {row.comment}
        </span>
      )}
    </>
  )
  const className =
    "flex w-full min-w-0 flex-col gap-1 rounded-md border bg-background px-2 py-1.5 text-left"
  return (
    <li data-slot="note-row" data-kind={row.kind}>
      {target !== null && shown ? (
        <button
          type="button"
          title="Show the place in the thread"
          onClick={() => setOpen(!goToTarget(target, scrollToMessage))}
          className={cn(
            className,
            "outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50",
          )}
        >
          {body}
        </button>
      ) : (
        <div className={className}>{body}</div>
      )}
    </li>
  )
}
