// The open field of a diff note: its lines and the words so far. The rows of a
// diff read it from here, so a new layout, a new diff or a screen that goes
// away does not take the words with it. A step holds one of its own. The
// review holds one for each thread, over all its files: it has one open field.
// It lives as long as the page. A note that is added goes to the drafts store.
import type { DiffLine } from "@jrnxf/tiller/chat/client"
import type { DiffAnchor } from "@jrnxf/tiller/chat/protocol"

export type OpenNote = {
  /** The path of the file. */
  file: string
  /** The rows that the owner picked from, `a` to `b` in either order. */
  lines: readonly DiffLine[]
  a: number
  b: number
  /** The picked lines as the note takes them. */
  on: DiffAnchor
  /** The field gave its place to another part. The words wait. */
  parked: boolean
}

/**
 * The path that has the lines of a note now. The note stays on its file while
 * the list has it: the agent can make another file at the first path after a
 * rename. That path is the way back for a rename that ended. Undefined when no
 * path is in the list.
 */
export function pathOfNote(
  note: Pick<OpenNote, "file" | "on">,
  at: (path: string) => string,
  has: (path: string) => boolean,
): string | undefined {
  return [at(note.file), note.file, at(note.on.file)].find(has)
}

/** The start and the end of the selection in the field. */
export type Caret = readonly [number, number]

function caretOf(field: HTMLTextAreaElement | null): Caret | null {
  return field !== null && field === document.activeElement
    ? [field.selectionStart, field.selectionEnd]
    : null
}

export type OpenNotes = ReturnType<typeof createOpenNotes>

export function createOpenNotes() {
  let note: OpenNote | null = null
  let words = ""
  /** The field on the page now. */
  let shown: (() => HTMLTextAreaElement | null) | null = null
  /** The caret of a field that left the page with the focus. */
  let left: Caret | null = null
  /** Set for a note that moved by itself, until its new field leaves. */
  let moved: { caret: Caret | null } | undefined
  const readers = new Set<() => void>()
  const set = (next: OpenNote | null) => {
    if (next === note) return
    left = null
    moved = undefined
    note = next
    if (next === null) words = ""
    for (const read of readers) read()
  }
  return {
    subscribe: (read: () => void) => {
      readers.add(read)
      return () => {
        readers.delete(read)
      }
    },
    read: () => note,
    set,
    /**
     * Another file has the lines now: a rename began or ended. The owner did
     * not ask for it, so the field takes the focus there only when it has it
     * here, or had it as its file left the page.
     */
    move: (file: string) => {
      if (note === null) return
      const none =
        document.activeElement === null ||
        document.activeElement === document.body
      const caret = shown === null ? (none ? left : null) : caretOf(shown())
      set({ ...note, file })
      moved = { caret }
    },
    /** The field is on the page. Call what it gives before the field leaves. */
    show: (field: () => HTMLTextAreaElement | null) => {
      shown = field
      const own = moved
      return () => {
        left = caretOf(field())
        // The field that leaves for a move goes before the new one reads this.
        if (moved === own) moved = undefined
        if (shown === field) shown = null
      }
    },
    /**
     * Where the field that opens takes the focus. Null for no focus: a field
     * that `came` back with its rows takes none, unless it moved there now.
     */
    caret: (came = false): Caret | null => {
      if (moved !== undefined) return moved.caret
      return came ? null : [words.length, words.length]
    },
    /** The note came to its file by itself, with a rename. */
    came: () => moved !== undefined,
    /** The words, as they are now. A key press tells no reader. */
    words: () => words,
    say: (next: string) => {
      words = next
    },
    /** The field goes and its words wait. A field with no words just goes. */
    park: () => {
      if (note === null) return
      set(words.trim() === "" ? null : { ...note, parked: true })
    },
  }
}

const threads = new Map<string, OpenNotes>()

/** The open field in the review of a thread. */
export function openNotesOf(threadId: string): OpenNotes {
  let own = threads.get(threadId)
  if (own === undefined) {
    own = createOpenNotes()
    threads.set(threadId, own)
  }
  return own
}
