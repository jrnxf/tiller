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

/** The tray: nothing when the draft has no note. */
export function NoteTray({
  notes,
  placeOf,
  onRemove,
  className,
}: NoteTrayProps) {
  if (notes.length === 0) return null
  return (
    <ul
      data-slot="note-tray"
      aria-label="Notes"
      // Two rows of chips, then the tray scrolls: 2 × 24px + a 6px gap.
      className={cn(
        "flex max-h-13.5 basis-full scroll-fade-y flex-wrap gap-1.5 overflow-y-auto",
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
}: {
  note: Note
  number: number
  place: string
  onRemove: NoteTrayProps["onRemove"]
}) {
  const kind = noteKind(note)
  const Icon = KIND_ICON[kind]
  const gist = noteGist(note)
  const actions = useThreadActions()
  // The chip that opened the popover, while it is open.
  const [editing, setEditing] = React.useState<HTMLElement | null>(null)
  return (
    <li
      data-slot="note-chip"
      data-kind={kind}
      className="flex h-6 max-w-full min-w-0 items-center rounded-md border bg-background text-xs"
    >
      <button
        type="button"
        title={`${place}${gist === "" ? "" : ` · ${gist}`}`}
        aria-label={`${KIND_NAME[kind]} ${number}: ${place}. Edit the note`}
        aria-haspopup="dialog"
        aria-expanded={editing !== null}
        onClick={(event) => setEditing(event.currentTarget)}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pr-1 pl-1.5 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="font-medium text-muted-foreground num">{number}</span>
        <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span
          className={cn(
            "max-w-40 shrink-0 truncate",
            // A file or a selector shows as code. "Answer, turn 3" is words.
            (kind === "diff" || kind === "page") && "font-mono",
          )}
        >
          {place}
        </span>
        {gist !== "" && (
          <span className="max-w-48 min-w-0 truncate text-muted-foreground">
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
          onSubmit={(text, send) => {
            // The composer reads the store: flushSync renders it with the
            // new comment before the form sends.
            flushSync(() =>
              editDraftNote(appDrafts, actions.threadId, note.id, text),
            )
            setEditing(null)
            if (send) actions.field.current?.closest("form")?.requestSubmit()
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </li>
  )
}
