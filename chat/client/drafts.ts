// The draft of each thread (thread screens spec 5.12, decision 0013): the
// text in the composer of a thread, and its notes (notes spec 5.7), stay
// when the owner goes back to the list and opens the thread again, and when
// the phone drops the page in the background. The store sits behind the
// storage port that the app gives: `localStorage` in the window, memory in
// tests.
import { z } from "zod"

import { noteSchema, type Note } from "../protocol"
import {
  addNote,
  editNote,
  removeNote,
  uniqueNotes,
  type MakeId,
  type NewNote,
} from "./composer"

import type { StoragePort } from "./threads"

/** The key of the drafts in the storage port: `{ text, notes }` by thread. */
export const DRAFTS_KEY = "tiller.thread.drafts.v2"

/** The store keeps the newest drafts only, so the store does not grow. */
const KEEP = 50

/** The draft of one thread: the text of the field and the notes of the tray. */
export type ThreadDraft = { text: string; notes: readonly Note[] }

const NO_NOTES: readonly Note[] = []
const EMPTY: ThreadDraft = { text: "", notes: NO_NOTES }

export type DraftStore = {
  /**
   * The draft of a thread. Empty when it has none. The same object comes
   * back until a write changes the store, so a React store hook can read it.
   */
  read(thread: string): ThreadDraft
  /**
   * Changes the draft of a thread: the fields that `change` names, and no
   * other. A draft with no text and no notes goes from the store.
   */
  write(thread: string, change: Partial<ThreadDraft>): void
  /**
   * Drops each draft whose id starts with `prefix`: an app that names the
   * machine in the id drops the drafts of one machine.
   */
  forget(prefix: string): void
  /**
   * Writes the drafts that storage refused, when it takes them now. Each
   * `write` does it too. A page calls it before it ends: the owner can have
   * made room, and no key press follows.
   */
  flush(): void
  /** Calls `listener` after each write of this page. Gives the unsubscribe. */
  subscribe(listener: () => void): () => void
}

const v2Schema = z.record(z.string(), z.unknown())
const v2EntrySchema = z.looseObject({
  text: z.string(),
  notes: z.array(z.unknown()),
})

/**
 * The notes of a stored draft that parse, each id once. A note that does
 * not parse drops alone, so the rest of the draft stays.
 */
function parseNotes(values: readonly unknown[]): readonly Note[] {
  const notes = values.flatMap((value) => {
    const parsed = noteSchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  return notes.length === 0 ? NO_NOTES : uniqueNotes(notes)
}

/**
 * The drafts of the v2 key. A draft that does not parse drops alone, so a
 * bad entry never takes the drafts of the other threads with it.
 */
function parseV2(raw: string): Record<string, ThreadDraft> {
  try {
    const parsed = v2Schema.safeParse(JSON.parse(raw))
    if (!parsed.success) return {}
    return Object.fromEntries(
      Object.entries(parsed.data).flatMap(([thread, value]) => {
        const draft = v2EntrySchema.safeParse(value)
        return draft.success
          ? [
              [
                thread,
                { text: draft.data.text, notes: parseNotes(draft.data.notes) },
              ],
            ]
          : []
      }),
    )
  } catch {
    return {}
  }
}

/**
 * The drafts in a storage port. Storage holds the truth, so a second window
 * sees each write, and a write changes the draft of its own thread only. A
 * port that throws (a private window, a full store) keeps the drafts that
 * it refused in the memory of this page.
 */
export function draftStore(storage: StoragePort): DraftStore {
  // The drafts that storage refused, by thread, each with the older draft
  // that storage had. A later write that storage takes removes the thread
  // from here.
  const unsaved = new Map<string, { draft: ThreadDraft; old: string }>()
  const listeners = new Set<() => void>()
  // The last parse, by the stored string, so a read with no write between
  // gives the same objects.
  let cache: {
    raw: string | null
    drafts: Record<string, ThreadDraft>
  } | null = null

  /** The drafts in storage. Null when the port throws (a private window). */
  function load(): Record<string, ThreadDraft> | null {
    let raw: string | null
    try {
      raw = storage.get(DRAFTS_KEY)
    } catch {
      return null
    }
    if (cache?.raw === raw) return cache.drafts
    const drafts = raw === null ? {} : parseV2(raw)
    cache = { raw, drafts }
    return drafts
  }

  /** Writes the draft of a thread to storage. False when storage refuses. */
  function save(thread: string, draft: ThreadDraft): boolean {
    // The newest copy, so the drafts of another window stay as they are.
    // The newest write goes last, so the oldest drafts drop first.
    const stored = load()
    if (stored === null) return false
    const kept = new Map(Object.entries(stored))
    kept.delete(thread)
    if (draft.text !== "" || draft.notes.length > 0) kept.set(thread, draft)
    const next = JSON.stringify(Object.fromEntries([...kept].slice(-KEEP)))
    try {
      storage.set(DRAFTS_KEY, next)
      // The storage of the window hides its refusal.
      return storage.get(DRAFTS_KEY) === next
    } catch {
      // The store is full: the draft stays in the memory of this page.
      return false
    }
  }

  const inStorage = (thread: string) =>
    JSON.stringify(load()?.[thread] ?? EMPTY)
  const read = (thread: string) =>
    unsaved.get(thread)?.draft ?? load()?.[thread] ?? EMPTY

  function flush() {
    for (const [thread, { draft, old }] of unsaved) {
      // Another window wrote a later draft there: this one stays in memory.
      if (inStorage(thread) === old && save(thread, draft)) {
        unsaved.delete(thread)
      }
    }
  }

  function write(thread: string, change: Partial<ThreadDraft>) {
    const before = read(thread)
    const draft: ThreadDraft = {
      text: change.text ?? before.text,
      notes: change.notes ?? before.notes,
    }
    if (save(thread, draft)) unsaved.delete(thread)
    else unsaved.set(thread, { draft, old: inStorage(thread) })
    flush()
    for (const listener of listeners) listener()
  }

  return {
    read,
    write,
    forget(prefix) {
      const threads = [...Object.keys(load() ?? {}), ...unsaved.keys()]
      for (const thread of new Set(threads)) {
        if (thread.startsWith(prefix)) write(thread, EMPTY)
      }
    },
    flush,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Adds a note to the tray of a thread (notes spec 5.6, Enter in the
 * popover). The store gives the note its id, unique in the draft. Gives
 * the note as the tray holds it.
 */
export function addDraftNote(
  store: DraftStore,
  thread: string,
  note: NewNote,
  makeId?: MakeId,
): Note {
  const notes = addNote(store.read(thread).notes, note, makeId)
  store.write(thread, { notes })
  // addNote puts the new note last.
  return notes.at(-1) ?? { id: "", ...note }
}

/** Changes the comment of a note in the tray of a thread. */
export function editDraftNote(
  store: DraftStore,
  thread: string,
  id: string,
  text: string,
): void {
  store.write(thread, { notes: editNote(store.read(thread).notes, id, text) })
}

/** Removes a note from the tray of a thread (the × of its chip). */
export function removeDraftNote(
  store: DraftStore,
  thread: string,
  id: string,
): void {
  store.write(thread, { notes: removeNote(store.read(thread).notes, id) })
}
