// The unsent threads of this device (draft threads spec 4): what the new
// thread page held when the owner left it before the send. On screen, one is
// a "Draft". The fields sit behind the storage port that the app gives
// (`localStorage` in the window), and the bytes of the files behind a port of
// their own (IndexedDB).
//
// - Storage holds the truth. Each write reads the newest copy first, so a
//   second window keeps its drafts.
// - The bytes go in before the draft names them. So bytes with no draft are
//   not always garbage: a sweep drops only old ones.
import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
} from "idb"
import { z } from "zod"

import { branchPickSchema, type BranchPick } from "./branch-chip"

import type { RepositoryItem } from "./new-thread"
import type { StoragePort } from "./threads"

/** The key of the drafts in the storage port: an entry by its id. */
export const UNSENT_KEY = "tiller.threads.unsent.v1"

/** A discard can be undone for this long, also from another window. */
const DISCARD_MS = 60_000
/** Bytes that no draft names go after this time, and the mark of a sent draft. */
const ORPHAN_MS = 24 * 60 * 60 * 1000
/** A clear that the device refused goes again after this time. */
const CLEAR_AGAIN_MS = 2000

export type UnsentFile = {
  key: string
  name: string
  /** The media type. */
  type: string
  bytes: number
}

/** What the new thread page shows, as it shows it. */
export type UnsentFields = {
  text: string
  files: readonly UnsentFile[]
  /** The key of the machine on this device (`HOME`, or an added machine). */
  machine: string
  /** Null: the page had no folder to show. */
  folder: RepositoryItem | null
  /** The pick of the branch chip. Null: the page picks. */
  branch: BranchPick | null
  provider: string | null
  model: string | null
  effort: string | null
  mode: string | null
}

export type UnsentThread = UnsentFields & {
  id: string
  createdAt: number
  changedAt: number
}

export type UnsentStore = {
  /** The drafts to list: newest `createdAt` first. A stable snapshot. */
  list(): readonly UnsentThread[]
  /**
   * One draft, listed or not. Null: sent, discarded or never here. The same
   * object comes back until this draft changes.
   */
  read(id: string): UnsentThread | null
  /**
   * Makes or changes a draft. A draft with no text and no files goes from
   * the store, and a later write with the same id makes it again. So does a
   * write of other fields after a discard: a page stops its writes before it
   * calls one. After a `remove` no write makes it again, so a second window
   * brings no sent draft back.
   */
  write(id: string, fields: UnsentFields): void
  /**
   * The page has a draft open that had no row when it opened, so `list()`
   * leaves it out until the returned call. In memory: a reload lists it.
   */
  hide(id: string): () => void
  /** Keeps the bytes of a file. Rejects when the device cannot. */
  putFile(id: string, key: string, file: File): Promise<void>
  /**
   * The kept file, or null when the device has it no more. Rejects when the
   * device does not answer: the file can still be there.
   */
  file(id: string, key: string): Promise<File | null>
  /** Takes the draft out of the list. The call it gives puts it back. */
  discard(id: string): () => void
  /** The thread started: the draft and its files go for good. */
  remove(id: string): void
  /** True: the thread of the draft started, also from another window. */
  sent(id: string): boolean
  /**
   * Drops all: the machine removed this device. This page keeps nothing
   * after it, so a page that closes writes no draft back.
   */
  clear(): Promise<void>
  subscribe(listener: () => void): () => void
}

/** Where the bytes of the files live. */
export type UnsentBytes = {
  put(draft: string, key: string, file: File, at: number): Promise<void>
  get(draft: string, key: string): Promise<File | null>
  /** Drops each file that `gone` names. `at` is the time of its put. */
  drop(
    gone: (kept: { draft: string; key: string; at: number }) => boolean,
  ): Promise<void>
}

export type UnsentStoreOptions = {
  storage: StoragePort
  bytes: UnsentBytes
  /** Calls `changed` after another window wrote the storage. */
  follow?: (changed: () => void) => void
  now?: () => number
}

const entrySchema = z.object({
  text: z.string(),
  files: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      type: z.string(),
      bytes: z.number(),
    }),
  ),
  machine: z.string(),
  folder: z
    .object({
      folder: z.string(),
      repository: z.string().optional(),
      label: z.string(),
      none: z.literal(true).optional(),
    })
    .nullable(),
  // A draft of an older window has none.
  branch: branchPickSchema.nullable().default(null),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  mode: z.string().nullable(),
  createdAt: z.number(),
  changedAt: z.number(),
  /** When the owner discarded it. The entry stays for the undo. */
  discardedAt: z.number().optional(),
  /** When its thread started. The entry stays for a second window. */
  removedAt: z.number().optional(),
})

type Mark = { discardedAt?: number | undefined; removedAt?: number | undefined }

/** One entry, and its text in storage: the same text is the same draft. */
type Entry = {
  json: string
  thread: UnsentThread
  mark: Mark
}
/** A change that storage refused, and the text that it was to replace. */
type Refused = { entry: Entry | null; over: string | undefined }
type Entries = ReadonlyMap<string, Entry>

function entryOf(id: string, value: unknown): Entry | null {
  const parsed = entrySchema.safeParse(value)
  if (!parsed.success) return null
  const { discardedAt, removedAt, ...fields } = parsed.data
  return {
    json: JSON.stringify(parsed.data),
    thread: { id, ...fields },
    mark: { discardedAt, removedAt },
  }
}

/** The entry of a draft, as storage holds it. */
function entryFor(thread: UnsentThread, mark: Mark = {}): Entry {
  const { id, ...fields } = thread
  const json = JSON.stringify(entrySchema.parse({ ...fields, ...mark }))
  return { json, thread, mark }
}

/** Not discarded and not sent. */
const isLive = ({ mark }: Entry) =>
  mark.discardedAt === undefined && mark.removedAt === undefined

/** The fields of a draft as text, to compare two of them. */
const fieldsJson = (fields: UnsentFields) =>
  entryFor({ ...fields, id: "", createdAt: 0, changedAt: 0 }).json

const isEmpty = ({ text, files }: UnsentFields) =>
  text.trim() === "" && files.length === 0

export function openUnsentStore(options: UnsentStoreOptions): UnsentStore {
  const { storage, bytes, now = Date.now } = options
  /**
   * The changes that storage refused, by draft. Null: the draft is gone.
   * They cover what storage holds, and go to it with a later write. One goes
   * when another window changed its draft after it.
   */
  const unsaved = new Map<string, Refused>()
  /** The drafts that the list leaves out, one item for each `hide`. */
  const hidden = new Map<symbol, string>()
  const listeners = new Set<() => void>()
  let cache: { raw: string | null; entries: Entries } = {
    raw: null,
    entries: new Map(),
  }
  let listed: readonly UnsentThread[] = []
  /** The drafts that this page removed, with their `createdAt`. */
  const started = new Map<string, number>()
  /** The machine removed this device: this page keeps nothing any more. */
  let closed = false

  function readRaw(): string | null {
    try {
      return storage.get(UNSENT_KEY)
    } catch {
      return null
    }
  }

  /** The entries in storage. One that does not parse drops alone. */
  function stored(): Entries {
    const raw = readRaw()
    if (raw === cache.raw) return cache.entries
    const entries = new Map<string, Entry>()
    let values: unknown = null
    try {
      values = raw === null ? null : JSON.parse(raw)
    } catch {
      // Not JSON: no draft is left in it.
    }
    if (typeof values === "object" && values !== null) {
      for (const [id, value] of Object.entries(values)) {
        const entry = entryOf(id, value)
        if (entry === null) continue
        const before = cache.entries.get(id)
        entries.set(id, before?.json === entry.json ? before : entry)
      }
    }
    cache = { raw, entries }
    return entries
  }

  /** Drops each refused change that is older than the draft in storage. */
  function dropStale() {
    const entries = stored()
    // With nothing to read, storage says nothing about the drafts.
    if (cache.raw === null) return
    for (const [id, { over }] of unsaved) {
      if (entries.get(id)?.json !== over) unsaved.delete(id)
    }
  }

  /** The entries of now, with what storage refused. */
  function entriesNow(): Entries {
    if (closed) return new Map()
    dropStale()
    const entries = new Map(stored())
    for (const [id, { entry }] of unsaved) {
      if (entry === null) entries.delete(id)
      else entries.set(id, entry)
    }
    return entries
  }

  /**
   * Puts the text in storage. A port can refuse with no error (the one of the
   * window does), so only a read says that the text is there.
   */
  function put(raw: string): boolean {
    try {
      storage.set(UNSENT_KEY, raw)
    } catch {
      return false
    }
    return readRaw() === raw
  }

  /** Writes each change that storage takes, over the newest copy. */
  function save(id: string, change: Entry | null) {
    dropStale()
    unsaved.set(id, { entry: change, over: stored().get(id)?.json })
    for (const [draft, { entry }] of unsaved) {
      const next = new Map(stored())
      if (entry === null) next.delete(draft)
      else next.set(draft, entry)
      const body = [...next].map(
        ([key, { json }]) => `${JSON.stringify(key)}:${json}`,
      )
      // One that is too large holds no other one back.
      if (put(`{${body.join(",")}}`)) unsaved.delete(draft)
    }
    notify()
  }

  function notify() {
    for (const listener of listeners) listener()
  }

  /** Marks a draft whose thread started. */
  function markSent(id: string) {
    const entry = entriesNow().get(id)
    if (entry === undefined || entry.mark.removedAt !== undefined) return
    save(id, entryFor(entry.thread, { removedAt: now() }))
    // A full storage has no room for the mark, but it can drop the draft.
    if (unsaved.has(id)) save(id, null)
  }

  /**
   * Another window wrote. It can have written over the mark of a sent draft
   * before it saw the mark, so the mark goes in again. A draft that it made
   * new under the same id has new words, and stays.
   */
  function changedElsewhere() {
    for (const [id, createdAt] of started) {
      if (entriesNow().get(id)?.thread.createdAt === createdAt) markSent(id)
    }
    notify()
  }

  /** Drops what an earlier page left: old marks, and bytes of no draft. */
  function sweep() {
    const old = new Set<string>()
    for (const [id, { mark }] of stored()) {
      const { discardedAt = Infinity, removedAt = Infinity } = mark
      if (now() - discardedAt <= DISCARD_MS && now() - removedAt <= ORPHAN_MS) {
        continue
      }
      old.add(id)
      save(id, null)
    }
    // With nothing to read, the drafts can be there and out of reach.
    if (readRaw() === null) return
    bytes
      .drop(({ draft, key, at }) => {
        // Another window can have changed the drafts since the start.
        const entry = entriesNow().get(draft)
        if (entry?.mark.removedAt !== undefined) return true
        if (entry?.thread.files.some((file) => file.key === key)) return false
        return (entry === undefined && old.has(draft)) || now() - at > ORPHAN_MS
      })
      // The next start tries again.
      .catch(() => undefined)
  }

  let clearing: Promise<void> | null = null
  async function empty() {
    closed = true
    unsaved.clear()
    notify()
    for (;;) {
      const cleared = readRaw() === null || put("{}")
      const dropped = await bytes
        .drop(() => true)
        .then(
          () => true,
          () => false,
        )
      if (cleared && dropped) return
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CLEAR_AGAIN_MS)
        // A test process must not wait for it. A browser has no `unref`.
        ;(timer as { unref?: () => void }).unref?.()
      })
    }
  }

  sweep()
  options.follow?.(changedElsewhere)

  return {
    list() {
      const out = new Set(hidden.values())
      const next = [...entriesNow().values()]
        .filter((entry) => isLive(entry) && !out.has(entry.thread.id))
        .map(({ thread }) => thread)
        .toSorted((a, b) => b.createdAt - a.createdAt)
      const same =
        next.length === listed.length &&
        next.every((thread, index) => thread === listed[index])
      if (!same) listed = next
      return listed
    },
    read(id) {
      const entry = entriesNow().get(id)
      return entry !== undefined && isLive(entry) ? entry.thread : null
    },
    write(id, fields) {
      if (closed) return
      const before = entriesNow().get(id)
      if (before?.mark.removedAt !== undefined) return
      if (isEmpty(fields)) {
        if (before !== undefined && isLive(before)) save(id, null)
        return
      }
      // A page that only opened and closed a draft changes nothing. A change
      // that storage refused goes again.
      if (
        before !== undefined &&
        !unsaved.has(id) &&
        fieldsJson(before.thread) === fieldsJson(fields)
      ) {
        return
      }
      const at = now()
      const {
        text,
        files,
        machine,
        folder,
        branch,
        provider,
        model,
        effort,
        mode,
      } = fields
      save(
        id,
        entryFor({
          id,
          text,
          files,
          machine,
          folder,
          branch,
          provider,
          model,
          effort,
          mode,
          createdAt: before?.thread.createdAt ?? at,
          changedAt: at,
        }),
      )
    },
    hide(id) {
      const one = Symbol(id)
      hidden.set(one, id)
      notify()
      return () => {
        if (hidden.delete(one)) notify()
      }
    },
    async putFile(id, key, file) {
      if (closed) throw new Error("This device keeps no drafts any more.")
      await bytes.put(id, key, file, now())
      // A clear can pass a put that still reads its file.
      if (closed) await bytes.drop(() => true)
    },
    async file(id, key) {
      return closed ? null : bytes.get(id, key)
    },
    discard(id) {
      const entry = entriesNow().get(id)
      if (entry === undefined || !isLive(entry)) {
        return () => undefined
      }
      const at = now()
      save(id, entryFor(entry.thread, { discardedAt: at }))
      let undone = false
      return () => {
        if (undone || closed) return
        undone = true
        const current = entriesNow().get(id)
        // Another window wrote it again or sent it: that is newer.
        if (current !== undefined && current.mark.discardedAt !== at) return
        save(id, entryFor(entry.thread))
      }
    },
    remove(id) {
      if (closed) return
      const entry = entriesNow().get(id)
      if (entry !== undefined) started.set(id, entry.thread.createdAt)
      markSent(id)
      // Bytes that stay have no draft, so a later start drops them.
      bytes.drop(({ draft }) => draft === id).catch(() => undefined)
    },
    sent: (id) => entriesNow().get(id)?.mark.removedAt !== undefined,
    clear() {
      clearing ??= empty()
      return clearing
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const NAME = "tiller-unsent"
/** A change of the shape only adds: these files exist nowhere else. */
const VERSION = 1
/** A browser can leave IndexedDB with no answer. */
const READ_MS = 3000
/** A write takes longer: it holds a whole file. */
const WRITE_MS = 10_000

type BytesSchema = DBSchema & {
  files: {
    key: [string, string]
    // The bytes and not the `File`: a `File` can point at a file on the disk
    // that changes or goes before the draft opens again.
    value: {
      draft: string
      key: string
      at: number
      name: string
      type: string
      lastModified: number
      bytes: ArrayBuffer
    }
    indexes: { at: number }
  }
}
type Db = IDBPDatabase<BytesSchema>
type Write = IDBPTransaction<BytesSchema, ["files"], "readwrite">

/** The answer of `work`. After `ms` it rejects, and `late` ends the work. */
async function within<T>(
  ms: number,
  work: Promise<T>,
  late?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      late?.()
      reject(new Error("IndexedDB is late."))
    }, ms)
  })
  try {
    return await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
}

/** The bytes in the IndexedDB database of the unsent threads. */
export function unsentBytes(): UnsentBytes {
  let opening: Promise<Db> | null = null

  function open(): Promise<Db> {
    opening ??= openDB<BytesSchema>(NAME, VERSION, {
      upgrade(db) {
        if (db.objectStoreNames.contains("files")) return
        db.createObjectStore("files", {
          keyPath: ["draft", "key"],
        }).createIndex("at", "at")
      },
      blocking: (_from, _to, event) => {
        ;(event.target as IDBDatabase).close()
        opening = null
      },
      terminated: () => (opening = null),
    })
    // The next call opens it again.
    opening.catch(() => (opening = null))
    return opening
  }

  /** One write. A late one ends with no effect, if it still can. */
  async function write(work: (tx: Write) => Promise<unknown>): Promise<void> {
    const db = await within(READ_MS, open())
    const tx = db.transaction("files", "readwrite")
    const abort = () => {
      try {
        tx.abort()
      } catch {
        // It ended by itself.
      }
    }
    // An abort rejects both, and the caller hears of one.
    tx.done.catch(() => undefined)
    const run = async () => {
      try {
        await work(tx)
      } catch (error) {
        abort()
        throw error
      }
      await tx.done
    }
    await within(WRITE_MS, run(), abort)
  }

  return {
    async put(draft, key, file, at) {
      const { name, type, lastModified } = file
      const content = await file.arrayBuffer()
      const record = { draft, key, at, name, type, lastModified }
      await write((tx) =>
        tx.objectStore("files").put({ ...record, bytes: content }),
      )
    },
    async get(draft, key) {
      const kept = await within(
        READ_MS,
        open().then((db) => db.get("files", [draft, key])),
      )
      if (kept === undefined) return null
      const { name, type, lastModified } = kept
      return new File([kept.bytes], name, { type, lastModified })
    },
    drop(gone) {
      return write(async (tx) => {
        const store = tx.objectStore("files")
        // The keys of the index hold all that `gone` asks, so no bytes load.
        let cursor = await store.index("at").openKeyCursor()
        while (cursor !== null) {
          const [draft, key] = cursor.primaryKey
          if (gone({ draft, key, at: cursor.key })) {
            await store.delete(cursor.primaryKey)
          }
          cursor = await cursor.continue()
        }
      })
    },
  }
}
