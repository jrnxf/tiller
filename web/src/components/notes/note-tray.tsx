// The tray of a draft (notes spec 5.7): a row of chips above the field of
// the composer, one for each note of the draft. A chip shows its number, an
// icon of its kind, the place, and the first words of the comment or of
// the copy. A click on the chip opens its popover to edit (issue 04). An ×
// removes it. The tray wraps to a second row, then scrolls.
import {
  editDraftNote,
  noteCopy,
  noteGist,
  noteKind,
  type NoteKind,
} from "@jrnxf/tiller/chat/client"
import { knownAnchor } from "@jrnxf/tiller/chat/protocol"
import {
  FileDiffIcon,
  MousePointerClickIcon,
  StickyNoteIcon,
  TextQuoteIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import { NotePlace } from "./note-place"
import { NotePopover } from "./note-popover"
import { appDrafts } from "@/api/thread-drafts"
import { useThreadActions } from "@/components/thread/thread-actions"
import { cn } from "@/lib/utils"

import type { Note } from "@jrnxf/tiller/chat/protocol"

const NO_NOTES: readonly Note[] = []

/**
 * The notes of the draft of a thread, from the drafts store. A part that
 * adds a note (the popover of issue 04) and the composer read the same
 * list, so each one sees the change of the other.
 */
export function useDraftNotes(threadId: string): readonly Note[] {
  return React.useSyncExternalStore(
    appDrafts.subscribe,
    () => appDrafts.read(threadId).notes,
    () => NO_NOTES,
  )
}

export type NoteTrayProps = {
  /** The notes of the draft, in order. A chip shows its place + 1. */
  notes: readonly Note[]
  /** Where a note points: `main.ts:12-18`, "Answer, turn 3", `#pricing h2`. */
  placeOf: (note: Note) => string
  /** The × of a chip: removes the note from the draft. */
  onRemove: (note: Note) => void
  /** A press on a chip also shows the target of its note. */
  onShow?: (note: Note) => void
  /** One row that scrolls to the side. */
  compact?: boolean
  className?: string
}

/** The icon of each kind of note: the tray and the bubble show the same. */
export const KIND_ICON: Record<NoteKind, typeof TextQuoteIcon> = {
  text: TextQuoteIcon,
  diff: FileDiffIcon,
  page: MousePointerClickIcon,
  other: StickyNoteIcon,
}

export const KIND_NAME: Record<NoteKind, string> = {
  text: "Text note",
  diff: "Diff note",
  page: "Page note",
  other: "Note",
}

/** The copy of the target of a note, for the first line of its popover. */
function copyOf(note: Note): string {
  const on = knownAnchor(note.on)
  switch (on?.kind) {
    case "text":
      return on.quote
    case "diff":
      return on.lines.replaceAll(/^[+ -]/gm, "")
    case "page":
      return on.quote ?? on.label ?? on.selector
    case undefined:
      return noteCopy(note.on)
  }
}

/** The time that a browser takes from the end of a press to its click. */
const CLICK_MS = 100

/**
 * Holds the width of each chip while a press is down. A press outside saves
 * the note that is open, and its chip then gets wider: the × under the
 * pointer would move away before the click.
 */
function holdWidths(event: React.PointerEvent<HTMLUListElement>) {
  const tray = event.currentTarget
  // The popover of a chip is a child in React, but not on the page.
  if (!(event.target instanceof Node) || !tray.contains(event.target)) return
  const chips = [...tray.children].filter((chip) => chip instanceof HTMLElement)
  const widths = chips.map((chip) => chip.getBoundingClientRect().width)
  for (const [index, chip] of chips.entries())
    chip.style.width = `${widths[index]}px`
  const ended = new AbortController()
  const end = () => {
    ended.abort()
    setTimeout(() => {
      for (const chip of chips) chip.style.width = ""
    }, CLICK_MS)
  }
  // On the window: the press can end outside the tray.
  window.addEventListener("pointerup", end, { signal: ended.signal })
  window.addEventListener("pointercancel", end, { signal: ended.signal })
}

/** The tray: nothing when the draft has no note. */
export function NoteTray({
  notes,
  placeOf,
  onRemove,
  onShow,
  compact = false,
  className,
}: NoteTrayProps) {
  if (notes.length === 0) return null
  return (
    <ul
      data-slot="note-tray"
      aria-label="Notes"
      onPointerDownCapture={holdWidths}
      // Two rows of chips, then the tray scrolls: 2 × 24px + a 6px gap.
      className={cn(
        "flex gap-1.5",
        compact
          ? "scroll-fade-x overflow-x-auto"
          : "max-h-13.5 basis-full scroll-fade-y flex-wrap overflow-y-auto",
        className,
      )}
    >
      {notes.map((note, index) => (
        <NoteChip
          key={note.id}
          note={note}
          number={index + 1}
          place={placeOf(note)}
          onRemove={onRemove}
          onShow={onShow}
          compact={compact}
        />
      ))}
    </ul>
  )
}

function NoteChip({
  note,
  number,
  place,
  onRemove,
  onShow,
  compact,
}: {
  note: Note
  number: number
  place: string
  onRemove: NoteTrayProps["onRemove"]
  onShow: NoteTrayProps["onShow"]
  compact: boolean
}) {
  const kind = noteKind(note)
  const Icon = KIND_ICON[kind]
  const gist = noteGist(note)
  const actions = useThreadActions()
  // The chip that opened the popover, while it is open.
  const [editing, setEditing] = React.useState<HTMLElement | null>(null)
  // The words of the open editor. The chip can go with its row, as when the
  // dock opens or the review closes: the change is saved then.
  const threadId = actions?.threadId
  const changed = React.useRef<string | null>(null)
  React.useEffect(
    () => () => {
      if (changed.current === null || threadId === undefined) return
      editDraftNote(appDrafts, threadId, note.id, changed.current)
      changed.current = null
    },
    [threadId, note.id],
  )
  const close = () => {
    changed.current = null
    setEditing(null)
  }
  return (
    <li
      data-slot="note-chip"
      data-kind={kind}
      className={cn(
        "flex h-6 items-center rounded-md border bg-background text-xs",
        compact ? "shrink-0" : "max-w-full min-w-0",
      )}
    >
      <button
        type="button"
        title={`${place}${gist === "" ? "" : ` · ${gist}`}`}
        aria-label={`${KIND_NAME[kind]} ${number}: ${place}. Edit the note`}
        aria-haspopup="dialog"
        aria-expanded={editing !== null}
        onClick={(event) => {
          setEditing(event.currentTarget)
          onShow?.(note)
        }}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pr-1 pl-1.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="font-medium text-muted-foreground num">{number}</span>
        <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <NotePlace
          kind={kind}
          place={place}
          nameClass={kind === "diff" ? "max-w-36" : "max-w-40"}
        />
        {gist !== "" && (
          <span className="max-w-48 min-w-0 shrink-[999] truncate text-muted-foreground">
            {gist}
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={`Remove note ${number}`}
        title="Remove the note"
        onClick={() => onRemove(note)}
        className="flex size-6 shrink-0 items-center justify-center rounded-r-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <XIcon className="size-3" />
      </button>
      {editing !== null && actions !== null && (
        <NotePopover
          anchor={editing}
          side="top"
          copy={copyOf(note)}
          mode="edit"
          text={note.text}
          onText={(text) => {
            changed.current = text
          }}
          onSubmit={(text, send) => {
            // The composer reads the store: flushSync renders it with the
            // new comment before the form sends.
            flushSync(() =>
              editDraftNote(appDrafts, actions.threadId, note.id, text),
            )
            close()
            if (send) actions.field.current?.closest("form")?.requestSubmit()
          }}
          onClose={close}
        />
      )}
    </li>
  )
}
