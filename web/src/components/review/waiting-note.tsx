// A note that is not added yet and has no place for its field: its file left
// the list or is folded, or the owner opened another note. The words wait in
// a row over the dock, so none of them is lost with no word about it.
import { addDraftNote, diffLineRange } from "@jrnxf/tiller/chat/client"

import { appDrafts } from "@/api/thread-drafts"
import { NotePlace } from "@/components/notes/note-place"
import { Button } from "@/components/ui/button"
import { useIsPhone } from "@/hooks/use-media-query"

import type { OpenNote } from "@/components/notes/open-note"

export function WaitingNote({
  threadId,
  note,
  words,
  onShow,
  onDone,
}: {
  threadId: string
  note: OpenNote
  words: string
  /** Opens the field at the lines. Null when the review has no such lines. */
  onShow: (() => void) | null
  /** The note is added or dropped. */
  onDone: () => void
}) {
  const size = useIsPhone() ? "touch" : "sm"
  const { on } = note
  const place = `${on.file.slice(on.file.lastIndexOf("/") + 1)}:${diffLineRange(on)}`
  return (
    <div
      role="group"
      aria-label="Note that is not added"
      data-slot="review-waiting-note"
      className="flex min-h-12 shrink-0 items-center gap-2 border-t bg-note py-1.5 pr-3 pl-4 text-xs max-md:flex-wrap"
    >
      <p
        role="status"
        className="flex min-w-0 flex-1 items-center gap-2 max-md:basis-full"
      >
        <span className="shrink-0 font-medium">Note not added</span>
        <NotePlace kind="diff" place={place} nameClass="max-w-36" />
        <span className="min-w-0 truncate text-muted-foreground" title={words}>
          {words}
        </span>
      </p>
      <span className="ml-auto flex shrink-0 gap-2">
        <Button type="button" variant="ghost" size={size} onClick={onDone}>
          Discard
        </Button>
        {onShow === null ? (
          // The lines are not here now. The note keeps the copy of them, as a
          // note of the draft does when its lines change.
          <Button
            type="button"
            size={size}
            onClick={() => {
              addDraftNote(appDrafts, threadId, { text: words, on })
              onDone()
            }}
          >
            Add note
          </Button>
        ) : (
          <Button type="button" variant="outline" size={size} onClick={onShow}>
            Continue
          </Button>
        )}
      </span>
    </div>
  )
}
