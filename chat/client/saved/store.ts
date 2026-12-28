// The saved copy of the threads of a machine on this device (no server spec
// 5.5), so a thread is readable while the machine is off. IndexedDB holds the
// list of the machine, each thread that the owner opened, and the newest
// threads of the list (`./keep.ts`). It holds the automations of the machine
// too (no server spec 5.8).
//
// - A copy never leads. The log of the machine wins (`./follow-log.ts`).
// - Each record has the id of its machine in its key. A machine whose store
//   was replaced has a new id, so its threads never mix with the old ones.
// - Two tabs write at one time. Each write reads and writes in one
//   transaction, so it adds to what the other tab wrote.
// - A copy that fails is no copy: each call then gives null or does nothing,
//   and the page works as it does with no IndexedDB.
import {
  deleteDB,
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
} from "idb"

import {
  automationListSchema,
  automationSettingsSchema,
  firstGap,
  formatCursor,
  frameBytes,
  sessionInfoSchema,
  sourceInfoSchema,
  threadSummarySchema,
  type Automation,
  type AutomationSettings,
  type Entry,
  type SessionInfo,
  type SourceInfo,
} from "../../protocol"
import { savedLog, type SavedLog, type ThreadLog } from "../thread-log"
import { followPage, type KeptLog } from "./follow-log"

import type { ThreadRow } from "../threads"

const NAME = "tiller-saved"

/**
 * The version of the stores. A change of their shape adds one: the stores of
 * the copy (`COPY_STORES`) then go, and the page reads them again from the
 * machine. Each other store stays, because it exists only on this device.
 */
const VERSION = 2

/**
 * The most bytes of entries on the device. A choice, not a measurement: a
 * browser gives an origin far more, and the owner still sees a site that
 * takes this much in the storage list of the phone.
 */
export const SAVED_BYTES = 50 * 1024 * 1024
/** The trim runs again after this much growth, so not on each write. */
const TRIM_STEP_BYTES = 1024 * 1024
/** The most rows of the kept list. The newest stay. */
const SAVED_ROWS = 1000
/** An open thread writes its copy at most once in this time. */
const SAVE_MS = 1000
/** A browser can leave a read of IndexedDB with no answer. Go on without. */
const READ_MS = 1000
/** The most time of one try to clear the copy. */
const CLEAR_MS = 5000

type MachineRecord = {
  base: string
  id: string
  info: SourceInfo
  /** When the list was last in step with the machine. */
  at: number
}
type ThreadRecord = KeptLog & {
  machine: string
  id: string
  /** The count of turns before the first kept entry. */
  earlier: number
  /** When the log was last in step with the machine. */
  at: number
  /** When the owner last used the thread. The oldest one goes first. */
  used: number
  bytes: number
}

/** The automations of a machine, as it gave them. */
export type SavedAutomations = {
  automations: readonly Automation[]
  /** Null when the machine did not give them yet. */
  settings: AutomationSettings | null
  /** When both were last in step with the machine. */
  at: number
}

type SavedSchema = DBSchema & {
  /** The machine behind each base URL. */
  machines: { key: string; value: MachineRecord }
  /** The rows of the list of each machine. */
  lists: { key: string; value: readonly ThreadRow[] }
  threads: { key: [string, string]; value: ThreadRecord }
  /** The last `session` frame of each thread. */
  states: { key: [string, string]; value: SessionInfo }
  entries: { key: [string, string, number]; value: Entry }
  /** The automations of each machine. */
  automations: { key: string; value: SavedAutomations }
  /** The count of clears of each base URL. */
  clears: { key: string; value: number }
}
/** The stores that the machine can give again. */
const COPY_STORES = [
  "machines",
  "lists",
  "threads",
  "states",
  "entries",
  "automations",
] as const
const STORES = [...COPY_STORES, "clears"] as const
type Write = IDBPTransaction<SavedSchema, typeof STORES, "readwrite">
type Read = IDBPTransaction<SavedSchema, typeof STORES, "readonly">

/** The keys of all entries of a thread. An array sorts after each number. */
function entriesOf(machine: string, id: string) {
  return IDBKeyRange.bound([machine, id], [machine, id, []] as unknown as [
    string,
    string,
    number,
  ])
}

/** The keys of all records of a machine. */
function ofMachine(machine: string) {
  return IDBKeyRange.bound([machine], [machine, []])
}

/** The answer of `work`, or an error when it takes longer than `ms`. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("IndexedDB is late.")), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

async function dropThread(tx: Write, machine: string, id: string) {
  await Promise.all([
    tx.objectStore("threads").delete([machine, id]),
    tx.objectStore("states").delete([machine, id]),
    tx.objectStore("entries").delete(entriesOf(machine, id)),
  ])
}

async function dropMachine(tx: Write, machine: string) {
  const range = ofMachine(machine)
  await Promise.all([
    tx.objectStore("lists").delete(machine),
    tx.objectStore("threads").delete(range),
    tx.objectStore("states").delete(range),
    tx.objectStore("entries").delete(range),
    tx.objectStore("automations").delete(machine),
  ])
}

export type SavedThreads = {
  /** The list as the device kept it, or null. */
  readList(): Promise<{ info: SourceInfo; rows: readonly ThreadRow[] } | null>
  /**
   * Keeps the whole list of the machine, in step now. A thread that left the
   * list loses its copy. A machine with a new id loses all of its old copy.
   */
  saveList(info: SourceInfo, rows: readonly ThreadRow[]): Promise<void>
  /** The kept list is still in step now. */
  touchList(): Promise<void>
  /** A thread as the device kept it, or null. */
  read(thread: string): Promise<SavedLog | null>
  /** Keeps what a read of the machine gave for a thread, in step now. */
  save(thread: string, log: ThreadLog, usedAt: number): Promise<void>
  /** Keeps the log of an open thread as it grows. */
  follow(thread: string): SavedFollow
  /** Whether an open thread of this page keeps its own copy. */
  follows(thread: string): boolean
  /** The last kept `seq` of each thread. */
  heads(): Promise<ReadonlyMap<string, number>>
  /** The automations as the device kept them, or null. */
  readAutomations(): Promise<SavedAutomations | null>
  /**
   * Keeps the automations that a runner gave. False: the device did not keep
   * them. The list of the machine comes first, so a copy with no list keeps
   * none.
   */
  saveAutomations(runner: string, kept: SavedAutomations): Promise<boolean>
  /** Drops the copy of one thread: the machine has it no more. */
  forget(thread: string): Promise<void>
  /**
   * Drops all of the machine: this device may not read it any more. Each open
   * page then stops its writes for good. A new page starts again. When the
   * device refuses, this page still stops, and the next call tries again.
   */
  clear(): Promise<void>
}

export type SavedFollow = {
  /** Takes the log of now, and when it was last in step, if it ever was. */
  keep(log: ThreadLog, inStepAt: number | null): void
  /** Writes what waits, now. */
  flush(): void
  /** Writes what waits, and ends. */
  stop(): void
}

export type SavedThreadsOptions = {
  /** The base URL of the machine. */
  base: string
  /** Another page of this device cleared the copy of the machine. */
  onCleared?: () => void
  now?: () => number
  maxBytes?: number
}

export function openSavedThreads(options: SavedThreadsOptions): SavedThreads {
  const { base, now = Date.now, maxBytes = SAVED_BYTES } = options
  let opening: Promise<IDBPDatabase<SavedSchema>> | null = null
  /** The count of clears when this page opened the copy. */
  let clears: number | null = null
  /** This page neither reads nor writes the copy any more. */
  let closed = false
  /** The copy of the machine is gone from the device. */
  let cleared = false
  let grown = TRIM_STEP_BYTES
  const follows = new Map<string, Set<SavedFollow>>()

  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME)
  channel?.addEventListener("message", (message: MessageEvent<unknown>) => {
    if (message.data !== base || cleared) return
    closed = true
    cleared = true
    options.onCleared?.()
  })
  // A test process must not wait for the channel. A browser has no `unref`.
  ;(channel as { unref?: () => void } | null)?.unref?.()

  async function open(): Promise<IDBPDatabase<SavedSchema>> {
    const db = await openDB<SavedSchema>(NAME, VERSION, {
      upgrade(old) {
        const has = (store: string) =>
          [...old.objectStoreNames].some((name) => name === store)
        for (const store of COPY_STORES) {
          if (has(store)) old.deleteObjectStore(store)
        }
        for (const store of STORES) {
          if (!has(store)) old.createObjectStore(store)
        }
      },
      // A newer page needs another version: let it go on.
      blocking: (_from, _to, event) => (event.target as IDBDatabase).close(),
      terminated: () => (opening = null),
    }).catch((error: unknown) => {
      // The database is of a newer page. This page goes on with no copy, and
      // leaves it whole: it can hold commands that wait.
      if (error instanceof DOMException && error.name === "VersionError") {
        closed = true
      }
      throw error
    })
    clears ??= (await db.get("clears", base)) ?? 0
    return db
  }

  function drop() {
    const old = opening
    opening = null
    void old?.then((db) => db.close()).catch(() => undefined)
  }

  /** One transaction. A failure gives null, and the next call opens again. */
  async function run<T>(
    work: (db: IDBPDatabase<SavedSchema>) => Promise<T>,
  ): Promise<T | null> {
    if (closed) return null
    try {
      opening ??= open()
      return await work(await opening)
    } catch (error) {
      drop()
      // `trim` runs in a write of its own. It frees half, once.
      if (isFull(error)) {
        await write((tx) => trim(tx, 0.5)).catch(() => undefined)
      }
      return null
    }
  }

  async function write(work: (tx: Write) => Promise<void>): Promise<void> {
    opening ??= open()
    const db = await opening
    if (closed) return
    const tx = db.transaction(STORES, "readwrite")
    // A failure of `work` ends the transaction. The caller has its error.
    tx.done.catch(() => undefined)
    try {
      if (((await tx.objectStore("clears").get(base)) ?? 0) !== clears) {
        closed = true
        return
      }
      await work(tx)
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // It ended by itself.
      }
      throw tx.error ?? error
    }
    await tx.done
  }

  const change = async (work: (tx: Write) => Promise<void>) => {
    await run(() => write(work))
  }

  async function read<T>(work: (tx: Read) => Promise<T | null>) {
    const answer = run((db) => work(db.transaction(STORES)))
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_MS)
    })
    const first = await Promise.race([answer, late])
    clearTimeout(timer)
    return closed ? null : first
  }

  /**
   * Drops the threads that the owner used the longest time ago, of each
   * machine, until the rest fits. The newest one always stays: it is the one
   * that the owner reads now.
   */
  async function trim(tx: Write, part = 1) {
    const threads = await tx.objectStore("threads").getAll()
    threads.sort((a, b) => a.used - b.used)
    let bytes = threads.reduce((sum, thread) => sum + thread.bytes, 0)
    const most = Math.min(maxBytes, bytes * part)
    for (const thread of threads.slice(0, -1)) {
      if (bytes <= most) break
      await dropThread(tx, thread.machine, thread.id)
      bytes -= thread.bytes
    }
  }

  /** Drops all of the machine in one transaction. */
  async function empty() {
    opening ??= open()
    const tx = (await opening).transaction(STORES, "readwrite")
    const done = tx.done
    done.catch(() => undefined)
    const machine = await tx.objectStore("machines").get(base)
    if (machine !== undefined) await dropMachine(tx, machine.id)
    await tx.objectStore("machines").delete(base)
    // A late write of another page finds a new count, and stops.
    const count = (await tx.objectStore("clears").get(base)) ?? 0
    await tx.objectStore("clears").put(Math.max(count, clears ?? 0) + 1, base)
    await done
  }

  /** Whether one try to clear the copy ended well. */
  async function tryClear(work: () => Promise<void>): Promise<boolean> {
    try {
      await within(CLEAR_MS, work())
      return true
    } catch {
      drop()
      return false
    }
  }

  /** Gives the machine that the thread was saved for, or null. */
  async function saveThread(
    thread: string,
    log: ThreadLog,
    how: { inStepAt: number | null; used: number; machine: string | null },
  ): Promise<string | null> {
    let saved: string | null = null
    await change(async (tx) => {
      const machine = (await tx.objectStore("machines").get(base))?.id
      // With no list of the machine yet, no one knows whose thread it is. A
      // log that the page read from the machine before must not go in the
      // copy of a new one.
      if (machine === undefined) return
      if (how.machine !== null && how.machine !== machine) return
      saved = machine
      const key: [string, string] = [machine, thread]
      const threads = tx.objectStore("threads")
      const entries = tx.objectStore("entries")
      const held = await threads.get(key)
      const newest =
        held === undefined ? undefined : await entries.get([...key, held.last])
      const move = followPage(thread, held ?? null, newest ?? null, log)
      if (move === null) {
        if (log.entries.length > 0) await dropThread(tx, machine, thread)
        return
      }
      if (move.replace) await dropThread(tx, machine, thread)
      const added = move.put.reduce((sum, one) => sum + frameBytes(one), 0)
      const old = move.replace ? undefined : held
      await Promise.all([
        ...move.put.map((entry) => entries.put(entry, [...key, entry.seq])),
        // A page that is behind the copy has an older state too.
        ...(log.state === null ||
        (log.entries.at(-1)?.seq ?? 0) < move.kept.last
          ? []
          : [tx.objectStore("states").put(log.state, key)]),
        threads.put(
          {
            ...move.kept,
            machine,
            id: thread,
            earlier:
              old !== undefined && old.after === move.kept.after
                ? old.earlier
                : log.earlier,
            at: Math.max(how.inStepAt ?? 0, held?.at ?? 0) || now(),
            used: Math.max(how.used, held?.used ?? 0),
            bytes: (old?.bytes ?? 0) + added,
          },
          key,
        ),
      ])
      grown += added
      if (grown >= TRIM_STEP_BYTES) {
        await trim(tx)
        grown = 0
      }
    })
    return saved
  }

  function follow(thread: string): SavedFollow {
    let next: { log: ThreadLog; inStepAt: number | null } | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let machine: string | null = null
    const flush = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (next === null) return
      void saveThread(thread, next.log, {
        inStepAt: next.inStepAt,
        used: now(),
        machine,
      }).then((id) => {
        machine ??= id
      })
    }
    const one: SavedFollow = {
      keep(log, inStepAt) {
        next = { log, inStepAt }
        timer ??= setTimeout(flush, SAVE_MS)
      },
      flush,
      stop() {
        flush()
        next = null
        const all = follows.get(thread)
        all?.delete(one)
        if (all?.size === 0) follows.delete(thread)
      },
    }
    follows.set(thread, (follows.get(thread) ?? new Set()).add(one))
    return one
  }

  return {
    readList: () =>
      read(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        const info = sourceInfoSchema.safeParse(machine?.info)
        if (machine === undefined || !info.success) return null
        const kept = (await tx.objectStore("lists").get(machine.id)) ?? []
        return {
          info: info.data,
          rows: kept.filter(
            (row) => threadSummarySchema.safeParse(row).success,
          ),
        }
      }),
    async saveList(info, rows) {
      let isNew = false
      await change(async (tx) => {
        const machines = tx.objectStore("machines")
        const lists = tx.objectStore("lists")
        const old = await machines.get(base)
        isNew = old?.id !== info.id
        if (old !== undefined && isNew) await dropMachine(tx, old.id)
        const ids = new Set(rows.map((row) => row.id))
        for (const row of (await lists.get(info.id)) ?? []) {
          if (!ids.has(row.id)) await dropThread(tx, info.id, row.id)
        }
        await machines.put({ base, id: info.id, info, at: now() }, base)
        await lists.put(newestRows(rows, SAVED_ROWS), info.id)
      })
      // An open thread that came before the first list waits for it.
      if (!isNew) return
      for (const all of follows.values()) for (const one of all) one.flush()
    },
    touchList: () =>
      change(async (tx) => {
        const machines = tx.objectStore("machines")
        const machine = await machines.get(base)
        if (machine === undefined) return
        await machines.put({ ...machine, at: now() }, base)
      }),
    read: (thread) =>
      read(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        if (machine === undefined) return null
        const key: [string, string] = [machine.id, thread]
        const [held, state, entries, rows] = await Promise.all([
          tx.objectStore("threads").get(key),
          tx.objectStore("states").get(key),
          tx.objectStore("entries").getAll(entriesOf(...key)),
          tx.objectStore("lists").get(machine.id),
        ])
        if (held === undefined || entries.at(-1)?.seq !== held.last) return null
        if (firstGap(entries, held.after) !== null) return null
        const parsed = sessionInfoSchema.safeParse(state)
        const row = rows?.find((one) => one.id === thread)
        return {
          log: savedLog({
            cursor: formatCursor({ log: held.log, seq: held.last }),
            before:
              held.after === 0
                ? null
                : formatCursor({ log: held.log, seq: held.after }),
            earlier: held.earlier,
            entries,
            state: parsed.success ? parsed.data : null,
          }),
          // A quiet thread writes nothing. The list says that it had no new
          // entry, so the thread was in step as late as the list.
          inStepAt:
            row?.seq === held.last ? Math.max(held.at, machine.at) : held.at,
        }
      }),
    async save(thread, log, usedAt) {
      await saveThread(thread, log, {
        inStepAt: now(),
        used: usedAt,
        machine: null,
      })
    },
    follow,
    follows: (thread) => follows.has(thread),
    async heads() {
      const threads = await run(async (db) => {
        const machine = await db.get("machines", base)
        return machine === undefined
          ? []
          : db.getAll("threads", ofMachine(machine.id))
      })
      return new Map((threads ?? []).map((one) => [one.id, one.last]))
    },
    readAutomations: () =>
      read(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        if (machine === undefined) return null
        const kept = await tx.objectStore("automations").get(machine.id)
        const list = automationListSchema.safeParse(kept)
        if (kept === undefined || !list.success) return null
        const settings = automationSettingsSchema.safeParse(kept.settings)
        return {
          automations: list.data.automations,
          settings: settings.success ? settings.data : null,
          at: kept.at,
        }
      }),
    async saveAutomations(runner, kept) {
      let done = false
      await change(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        if (machine?.id !== runner) return
        const store = tx.objectStore("automations")
        // Two tabs write. A read that started earlier is older.
        if (((await store.get(runner))?.at ?? 0) <= kept.at) {
          await store.put(kept, runner)
        }
        done = true
      })
      return done
    },
    forget: (thread) =>
      change(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        if (machine !== undefined) await dropThread(tx, machine.id, thread)
      }),
    async clear() {
      if (cleared) return
      // No write of this page can follow, also when each try below fails.
      closed = true
      const gone =
        (await tryClear(empty)) ||
        (await tryClear(empty)) ||
        // This device may not keep the threads, so all of it goes. The new
        // database has only the count, for a late write of another page.
        (await tryClear(async () => {
          await deleteDB(NAME)
          await empty().catch(drop)
        }))
      // The next call, or the next page that the machine refuses, tries again.
      if (!gone || cleared) return
      cleared = true
      channel?.postMessage(base)
    },
  }
}

/** The newest rows by their last entry. */
export function newestRows(
  rows: readonly ThreadRow[],
  count: number,
): ThreadRow[] {
  return rows
    .toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    .slice(0, count)
}

function isFull(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError"
}
