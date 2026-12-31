// The parts of a browser for the saved copy and the outbox (`./device.ts`):
// IndexedDB, the storage of the window, the locks and the channel of its tabs.
import {
  deleteDB,
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
} from "idb"

import {
  COPY_STORES,
  noLocks,
  OUTBOX_VERSION,
  SAVED_STORES,
  SAVED_VERSION,
  STORE_MS,
  wait,
  type Locks,
  type OpenChannel,
  type OutboxDatabase,
  type SavedDatabase,
  type SavedDevice,
  type SavedRange,
  type SavedSchema,
  type SavedTx,
} from "./device"

import type { StoragePort } from "../threads"
import type { OutboxRow } from "./outbox"

/** This browser. Each database that it opens has a connection of its own. */
export function browserDevice(): SavedDevice {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks
  return {
    name: "browser",
    openOutbox,
    beside: windowStorage,
    openSaved,
    locks: locks === undefined ? noLocks : tabLocks(locks),
    channel,
    onHide(work) {
      const hide = () => {
        if (document.visibilityState === "hidden") work()
      }
      document.addEventListener("visibilitychange", hide)
      return () => document.removeEventListener("visibilitychange", hide)
    },
  }
}

/** The storage of the window. A browser can refuse each access. */
const windowStorage: StoragePort = {
  get: (key) => globalThis.localStorage?.getItem(key) ?? null,
  set: (key, value) => globalThis.localStorage?.setItem(key, value),
}

const channel: OpenChannel = <T>(name: string, hear: (news: T) => void) => {
  if (typeof BroadcastChannel === "undefined") {
    return { post: () => undefined, close: () => undefined }
  }
  const tabs = new BroadcastChannel(name)
  tabs.addEventListener("message", (message: MessageEvent<T>) =>
    hear(message.data),
  )
  // A test process must not wait for the channel. A browser has no `unref`.
  ;(tabs as { unref?: () => void }).unref?.()
  return {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    post: (news) => tabs.postMessage(news),
    close: () => tabs.close(),
  }
}

const tabLocks = (locks: Pick<LockManager, "request">): Locks => ({
  async alone<T>(name: string, ms: number, work: () => Promise<T>): Promise<T> {
    let running: Promise<T> | null = null
    const run = () => (running ??= work())
    try {
      return await locks.request(name, { signal: AbortSignal.timeout(ms) }, run)
    } catch (error) {
      // Another page took the lock from this one, and the work goes on.
      if (running !== null) return running
      if (!(error instanceof DOMException)) throw error
      return error.name === "TimeoutError"
        ? locks.request(name, { steal: true }, run)
        : run()
    }
  },
  ifFree: (name, work) =>
    locks.request(name, { ifAvailable: true }, async (lock) => {
      if (lock !== null) await work()
    }),
})

type OutboxSchema = DBSchema & {
  commands: { key: number; value: OutboxRow; indexes: { base: string } }
}
type OutboxDb = IDBPDatabase<OutboxSchema>

const transactionOf = (db: OutboxDb) =>
  // `strict`: the screen says "waiting", so the bytes must be on the disk.
  db.transaction("commands", "readwrite", { durability: "strict" })

/**
 * After no answer, no call waits for the database until that answer comes, or
 * for this long.
 */
const LATE_MS = 30_000

function openOutbox(): OutboxDatabase {
  let opening: Promise<OutboxDb> | null = null
  let lateUntil = 0

  function open(): Promise<OutboxDb> {
    opening ??= openDB<OutboxSchema>("tiller-outbox", OUTBOX_VERSION, {
      upgrade(db) {
        if (db.objectStoreNames.contains("commands")) return
        db.createObjectStore("commands", {
          keyPath: "order",
          autoIncrement: true,
        }).createIndex("base", "base")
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

  const tooLate = () => {
    lateUntil = performance.now() + LATE_MS
    return new Error("IndexedDB is late.")
  }
  const askable = () => {
    if (performance.now() < lateUntil) throw new Error("IndexedDB is late.")
  }
  /** An answer, also a late one: the next call can ask again. */
  const answers = () => (lateUntil = 0)

  return {
    async read() {
      askable()
      const reading = open().then((db) => db.getAll("commands"))
      reading.then(answers, answers)
      const rows = await Promise.race([
        reading,
        wait(STORE_MS).then(() => null),
      ])
      if (rows === null) throw tooLate()
      return rows
    },
    // A late write is ended before it rejects.
    async write(work) {
      askable()
      const held: { tx: ReturnType<typeof transactionOf> | null } = { tx: null }
      let late = false
      let answered = false
      const run = async () => {
        const db = await open()
        if (late) throw new Error("IndexedDB is late.")
        const tx = transactionOf(db)
        held.tx = tx
        const done = tx.done
        done.catch(() => undefined)
        try {
          const commands = tx.objectStore("commands")
          for (const change of work(await commands.getAll())) {
            await ("put" in change
              ? commands.put(change.put)
              : commands.delete(change.drop))
          }
          await done
        } catch (error) {
          try {
            tx.abort()
          } catch {
            // It ended by itself.
          }
          throw error
        }
      }
      const writing = run().finally(() => {
        answered = true
        answers()
      })
      writing.catch(() => undefined)
      const limit = wait(STORE_MS).then(() => {
        // A refusal is an answer too, so the next call asks again.
        if (answered) return writing
        late = true
        try {
          held.tx?.abort()
        } catch {
          // The commit started before the limit, so the write counts.
          return writing
        }
        throw tooLate()
      })
      limit.catch(() => undefined)
      return Promise.race([writing, limit])
    },
    close: () => void opening?.then((db) => db.close()).catch(() => undefined),
  }
}

const SAVED = "tiller-saved"

type SavedDb = IDBPDatabase<DBSchema & SavedSchema>
type SavedTransaction = IDBPTransaction<
  DBSchema & SavedSchema,
  typeof SAVED_STORES,
  "readonly" | "readwrite"
>

/** The keys of a range. An array sorts after each number and each string. */
const keysOf = (range: SavedRange) => IDBKeyRange.bound(range, [...range, []])

function savedTx(transaction: SavedTransaction): SavedTx {
  // The types of `idb` cannot follow a store that is a type parameter.
  const tx = transaction as unknown as IDBPTransaction<
    unknown,
    string[],
    "readwrite"
  >
  return {
    get: (store, key) => tx.objectStore(store).get(key),
    put: (store, records) =>
      Promise.all(
        records.map(([key, value]) => tx.objectStore(store).put(value, key)),
      ),
    delete: (store, key) => tx.objectStore(store).delete(key),
    all: (store, range) =>
      tx.objectStore(store).getAll(range === undefined ? null : keysOf(range)),
    drop: (store, range) => tx.objectStore(store).delete(keysOf(range)),
  }
}

function openSaved(): SavedDatabase {
  let opening: Promise<SavedDb> | null = null

  const open = () =>
    (opening ??= openDB<DBSchema & SavedSchema>(SAVED, SAVED_VERSION, {
      upgrade(old) {
        const has = (store: string) =>
          [...old.objectStoreNames].some((name) => name === store)
        for (const store of COPY_STORES) {
          if (has(store)) old.deleteObjectStore(store)
        }
        for (const store of SAVED_STORES) {
          if (!has(store)) old.createObjectStore(store)
        }
      },
      // A newer page needs another version: let it go on.
      blocking: (_from, _to, event) => (event.target as IDBDatabase).close(),
      terminated: () => (opening = null),
    }))

  return {
    async read(work) {
      const db = await open()
      return work(savedTx(db.transaction(SAVED_STORES)))
    },
    async write(work) {
      const tx = (await open()).transaction(SAVED_STORES, "readwrite")
      // A failure of `work` ends the transaction. The caller has its error.
      tx.done.catch(() => undefined)
      try {
        await work(savedTx(tx))
      } catch (error) {
        try {
          tx.abort()
        } catch {
          // It ended by itself.
        }
        throw tx.error ?? error
      }
      await tx.done
    },
    drop() {
      const old = opening
      opening = null
      void old?.then((db) => db.close()).catch(() => undefined)
    },
    destroy: () => deleteDB(SAVED),
    isFull: (error) =>
      error instanceof DOMException && error.name === "QuotaExceededError",
    isNewer: (error) =>
      error instanceof DOMException && error.name === "VersionError",
  }
}
