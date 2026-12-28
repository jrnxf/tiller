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
  parseCursor,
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
/** A browser can leave IndexedDB with no answer. The page goes on without. */
const READ_MS = 1000
/** The same for a write, which can wait for the write of another tab. */
const WRITE_MS = 10_000
/** The most time of one try to clear the copy. */
const CLEAR_MS = 5000

type MachineRecord = {
  base: string
  id: string
  info: SourceInfo
  /** When the list was last in step with the machine. */
  at: number
}
type ListRecord = {
  rows: readonly ThreadRow[]
  /** The id of each thread of the list, also of those with no kept row. */
  ids: ReadonlySet<string>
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
  /** The list of each machine. */
  lists: { key: string; value: ListRecord }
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

/** The id of the log that a page shows. */
function logOf(log: ThreadLog): string | null {
  return log.cursor === null ? null : (parseCursor(log.cursor)?.log ?? null)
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
   * Keeps the whole list of the machine, in step at `at`. A thread that is
   * not in the list loses its copy. A machine with a new id loses all of its
   * old copy.
   */
  saveList(
    info: SourceInfo,
    rows: readonly ThreadRow[],
    at: number,
  ): Promise<void>
  /** The kept list was still in step at `at`. */
  touchList(at: number): Promise<void>
  /** A thread as the device kept it, or null. */
  read(thread: string): Promise<SavedLog | null>
  /**
   * Keeps what a read of the machine gave for a thread, in step at `at`.
   * Gives false when the device did not keep it.
   */
  save(
    thread: string,
    log: ThreadLog,
    how: { at: number; usedAt: number },
  ): Promise<boolean>
  /** Keeps the log of an open thread as it grows. */
  follow(thread: string): SavedFollow
  /** Whether an open thread of this page keeps its own copy. */
  follows(thread: string): boolean
  /** The last kept `seq` of each thread, or null with no copy to read. */
  heads(): Promise<ReadonlyMap<string, number> | null>
  /** The automations as the device kept them, or null. */
  readAutomations(): Promise<SavedAutomations | null>
  /**
   * Keeps the automations that a runner gave. False: the device did not keep
   * them. The list of the machine comes first, so a copy with no list keeps
   * none.
   */
  saveAutomations(runner: string, kept: SavedAutomations): Promise<boolean>
  /**
   * Drops the copy of one thread: the machine has it no more. Each follow of
   * it ends.
   */
  forget(thread: string): Promise<void>
  /**
   * Drops all of the machine: this device may not read it any more. Each open
   * page then stops its writes for good. A new page starts again. When the
   * device refuses, this page still stops, and the next call tries again.
   */
  clear(): Promise<void>
}

export type SavedFollow = {
  /**
   * Takes the log of now, and when it was last in step. A log that never was
   * has no time (null), and goes only on top of a copy that has one.
   */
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
  const follows = new Map<string, Set<SavedFollow & { end(): void }>>()
  /**
   * A call that IndexedDB left with no answer. No call goes to it until that
   * one ends, so a device that hangs costs the page one wait.
   */
  let stuck: Promise<unknown> | null = null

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

  /** One transaction in at most `ms`. A failure gives null. */
  async function run<T>(
    ms: number,
    work: (db: IDBPDatabase<SavedSchema>) => Promise<T>,
  ): Promise<T | null> {
    if (closed || stuck !== null) return null
    const answer = attempt(work)
    try {
      return await within(ms, answer)
    } catch {
      stuck ??= answer.finally(() => (stuck = null))
      return null
    }
  }

  /** The next call after a failure opens again. */
  async function attempt<T>(
    work: (db: IDBPDatabase<SavedSchema>) => Promise<T>,
  ): Promise<T | null> {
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
    await run(WRITE_MS, () => write(work))
  }

  async function read<T>(work: (tx: Read) => Promise<T | null>) {
    const answer = await run(READ_MS, (db) => work(db.transaction(STORES)))
    return closed ? null : answer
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

  /**
   * Gives the machine that the thread was saved for, or null. Only a thread
   * of the kept list is saved: a thread that was archived or deleted must not
   * come back from a page that still shows it.
   */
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
      const list = await tx.objectStore("lists").get(machine)
      if (list?.ids.has(thread) !== true) return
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
      const old = move.replace ? undefined : held
      // The time of a copy that goes says nothing about the new log.
      const at = Math.max(how.inStepAt ?? 0, old?.at ?? 0)
      if (at === 0) return
      saved = machine
      if (move.replace) await dropThread(tx, machine, thread)
      const added = move.put.reduce((sum, one) => sum + frameBytes(one), 0)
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
            at,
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
    // The machine and the log of the first save. A machine that was replaced
    // gives another log, and that one is of the machine of then.
    let machine: string | null = null
    let first: string | null = null
    let ended = false
    const flush = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (next === null) return
      const id = logOf(next.log)
      void saveThread(thread, next.log, {
        inStepAt: next.inStepAt,
        used: now(),
        machine: id === first ? machine : null,
      }).then((saved) => {
        if (saved === null || first !== null) return
        machine = saved
        first = id
      })
    }
    const one = {
      keep(log: ThreadLog, inStepAt: number | null) {
        if (ended) return
        next = { log, inStepAt }
        timer ??= setTimeout(flush, SAVE_MS)
      },
      flush,
      stop() {
        flush()
        one.end()
      },
      end() {
        if (timer !== null) clearTimeout(timer)
        timer = null
        next = null
        ended = true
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
        const kept = await tx.objectStore("lists").get(machine.id)
        return {
          info: info.data,
          rows: (kept?.rows ?? []).filter(
            (row) => threadSummarySchema.safeParse(row).success,
          ),
        }
      }),
    async saveList(info, rows, at) {
      await change(async (tx) => {
        const machines = tx.objectStore("machines")
        const old = await machines.get(base)
        if (old !== undefined && old.id !== info.id) {
          await dropMachine(tx, old.id)
        }
        const ids = new Set(rows.map((row) => row.id))
        const kept = await tx
          .objectStore("threads")
          .getAllKeys(ofMachine(info.id))
        for (const [machine, thread] of kept) {
          if (!ids.has(thread)) await dropThread(tx, machine, thread)
        }
        await machines.put({ base, id: info.id, info, at }, base)
        await tx
          .objectStore("lists")
          .put({ rows: newestRows(rows, SAVED_ROWS), ids }, info.id)
      })
      // A new thread that is open before the list names it waits for it.
      for (const all of follows.values()) for (const one of all) one.flush()
    },
    touchList: (at) =>
      change(async (tx) => {
        const machines = tx.objectStore("machines")
        const machine = await machines.get(base)
        if (machine === undefined) return
        await machines.put({ ...machine, at: Math.max(machine.at, at) }, base)
      }),
    read: (thread) =>
      read(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        if (machine === undefined) return null
        const key: [string, string] = [machine.id, thread]
        const [held, state, entries, list] = await Promise.all([
          tx.objectStore("threads").get(key),
          tx.objectStore("states").get(key),
          tx.objectStore("entries").getAll(entriesOf(...key)),
          tx.objectStore("lists").get(machine.id),
        ])
        if (held === undefined || entries.at(-1)?.seq !== held.last) return null
        if (firstGap(entries, held.after) !== null) return null
        const parsed = sessionInfoSchema.safeParse(state)
        const row = list?.rows.find((one) => one.id === thread)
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
    async save(thread, log, { at, usedAt }) {
      const how = { inStepAt: at, used: usedAt, machine: null }
      return (await saveThread(thread, log, how)) !== null
    },
    follow,
    follows: (thread) => follows.has(thread),
    async heads() {
      const threads = await read(async (tx) => {
        const machine = await tx.objectStore("machines").get(base)
        return machine === undefined
          ? []
          : tx.objectStore("threads").getAll(ofMachine(machine.id))
      })
      return threads && new Map(threads.map((one) => [one.id, one.last]))
    },
    async forget(thread) {
      for (const one of follows.get(thread) ?? []) one.end()
      await change(async (tx) => {
        const machine = (await tx.objectStore("machines").get(base))?.id
        if (machine === undefined) return
        await dropThread(tx, machine, thread)
        // Another tab can still show the thread. It writes no copy of it.
        const lists = tx.objectStore("lists")
        const list = await lists.get(machine)
        if (list?.ids.has(thread) !== true) return
        const ids = new Set(list.ids)
        ids.delete(thread)
        const rows = list.rows.filter((row) => row.id !== thread)
        await lists.put({ rows, ids }, machine)
      })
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
