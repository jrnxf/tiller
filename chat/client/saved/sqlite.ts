// The parts of the phone app for the saved copy and the outbox
// (`./device.ts`). SQLite holds both, each one in a file of its own. The app
// is one page, so its locks and its channel are plain memory.
//
// - The outbox needs a database that answers at once. A step is then one call
//   with no gap in it, and `send` returns with the message on the disk.
// - The saved copy takes a database that answers later too, so a large write
//   holds up no frame.
// - An app that dies in a transaction leaves nothing of it: SQLite undoes the
//   part that is on the disk at the next open.
import {
  COPY_STORES,
  OUTBOX_VERSION,
  SAVED_VERSION,
  type Channel,
  type Locks,
  type OpenChannel,
  type OutboxDatabase,
  type SavedDatabase,
  type SavedDevice,
  type SavedRange,
  type SavedStore,
  type SavedTx,
} from "./device"

import type { StoragePort } from "../threads"
import type { OutboxRow } from "./outbox"

type SqlValue = string | number | null
type Later<T> = T | Promise<T>

/** A connection. `expo-sqlite` and `bun:sqlite` both fit it. */
export type SqlDatabase = {
  /** Runs statements with no values and no answer. */
  exec(sql: string): void
  run(sql: string, values: readonly SqlValue[]): void
  all(sql: string, values: readonly SqlValue[]): unknown[]
  close(): void
}

/** The same, for a database that can answer later. */
export type LaterSqlDatabase = {
  exec(sql: string): Later<void>
  run(sql: string, values: readonly SqlValue[]): Later<void>
  all(sql: string, values: readonly SqlValue[]): Later<unknown[]>
  close(): Later<void>
}

export type SqliteDeviceOptions = {
  /** Opens the file of the outbox. It makes a new connection at each call. */
  openOutbox(): SqlDatabase
  /** Deletes the file of the outbox, with its `-wal` and `-shm` files. */
  removeOutbox(): void
  /** The file of the outbox was damaged and is gone, with what waited in it. */
  onOutboxLost(): void
  openSaved(): Later<LaterSqlDatabase>
  /** Deletes the file of the saved copy, with its `-wal` and `-shm` files. */
  removeSaved(): Later<void>
  /** Calls `work` when the app goes to the background. Gives the stop. */
  onHide(work: () => void): () => void
}

/**
 * This phone. The app makes one, because the machines share the two files and
 * the locks.
 */
export function sqliteDevice(options: SqliteDeviceOptions): SavedDevice {
  const outbox = outboxOf(options)
  const saved = savedOf(options)
  return {
    name: "phone",
    openOutbox: () => outbox.database,
    beside: outbox.beside,
    openSaved: () => saved,
    locks: appLocks(),
    channel: appChannel(),
    onHide: options.onHide,
  }
}

function appLocks(): Locks {
  /** For each held lock: ends when the last one in the line let go. */
  const lines = new Map<string, Promise<void>>()
  const take = <T>(
    name: string,
    turn: Promise<void>,
    work: () => Promise<T>,
  ): Promise<T> => {
    const mine = turn.then(work)
    const line = mine
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (lines.get(name) === line) lines.delete(name)
      })
    lines.set(name, line)
    return mine
  }
  return {
    alone(name, ms, work) {
      const line = lines.get(name)
      if (line === undefined) return take(name, Promise.resolve(), work)
      const turn = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        void line.then(() => {
          clearTimeout(timer)
          resolve()
        })
      })
      return take(name, turn, work)
    },
    async ifFree(name, work) {
      if (!lines.has(name)) await take(name, Promise.resolve(), work)
    },
  }
}

function appChannel(): OpenChannel {
  const all = new Set<{ name: string; hear: (news: never) => void }>()
  return <T>(name: string, hear: (news: T) => void): Channel<T> => {
    const one = { name, hear }
    all.add(one)
    return {
      post(news) {
        if (!all.has(one)) return
        for (const other of all) {
          if (other === one || other.name !== name) continue
          // As in a browser, the news comes after the work of the sender.
          queueMicrotask(() => {
            if (all.has(other)) (other.hear as (news: T) => void)(news)
          })
        }
      },
      close: () => void all.delete(one),
    }
  }
}

const versionOf = (rows: unknown[]) =>
  (rows[0] as { user_version: number } | undefined)?.user_version ?? 0

/** A newer version of the app made the file. */
class NewerFile extends Error {
  constructor() {
    super("A newer version of the app made this file.")
    this.name = "NewerFile"
  }
}

/**
 * No later call can read the file either. So it goes, and the next call starts
 * a new one: with the old one, the device would keep nothing any more.
 */
const isDamaged = (error: unknown) =>
  error instanceof Error &&
  (error.message.includes("file is not a database") ||
    error.message.includes("database disk image is malformed"))

/** The outbox file: its rows, and the store beside them. */
function outboxOf({
  openOutbox,
  removeOutbox,
  onOutboxLost,
}: SqliteDeviceOptions): {
  database: OutboxDatabase
  beside: StoragePort
} {
  let held: SqlDatabase | null = null

  function start(): SqlDatabase {
    const db = openOutbox()
    try {
      // `FULL` and `fullfsync`: the screen says "waiting", so the bytes must
      // be on the disk.
      db.exec(`
        ${CLEAN};
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA fullfsync = ON;
      `)
      const version = versionOf(db.all("PRAGMA user_version", []))
      if (version > OUTBOX_VERSION) throw new NewerFile()
      if (version < OUTBOX_VERSION) {
        db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS commands (
            place INTEGER PRIMARY KEY, value TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS beside (
            key TEXT PRIMARY KEY, value TEXT NOT NULL
          );
          PRAGMA user_version = ${OUTBOX_VERSION};
          COMMIT;
        `)
      }
      return db
    } catch (error) {
      close(db)
      throw error
    }
  }

  /** The next call after a failure opens the file again. */
  function use<T>(work: (db: SqlDatabase) => T): T {
    try {
      held ??= start()
      return work(held)
    } catch (error) {
      if (held !== null) close(held)
      held = null
      if (isDamaged(error)) {
        removeOutbox()
        onOutboxLost()
      }
      throw error
    }
  }

  const rowsOf = (db: SqlDatabase) =>
    db
      .all("SELECT value FROM commands ORDER BY place", [])
      .map((row) => JSON.parse((row as { value: string }).value) as OutboxRow)

  return {
    database: {
      read: async () => use(rowsOf),
      write: async (work) =>
        use((db) => {
          db.exec("BEGIN IMMEDIATE")
          const changes = work(rowsOf(db))
          for (const change of changes) {
            if ("put" in change) {
              db.run("INSERT OR REPLACE INTO commands VALUES (?, ?)", [
                change.put.order,
                JSON.stringify(change.put),
              ])
            } else {
              db.run("DELETE FROM commands WHERE place = ?", [change.drop])
            }
          }
          db.exec("COMMIT")
          if (!changes.some((change) => "drop" in change)) return
          try {
            db.exec(EMPTY_LOG)
          } catch {
            // The change is on the disk. The next one empties the log.
          }
        }),
      scrub: async () => use((db) => db.exec(EMPTY_LOG)),
      // The outbox of each other machine has the same connection.
      close: () => undefined,
    },
    beside: {
      get: (key) =>
        use((db) => {
          const rows = db.all("SELECT value FROM beside WHERE key = ?", [key])
          return (rows[0] as { value: string } | undefined)?.value ?? null
        }),
      set: (key, value) =>
        use((db) =>
          db.run("INSERT OR REPLACE INTO beside VALUES (?, ?)", [key, value]),
        ),
    },
  }
}

// The text of a message or a thread that goes stays in no file: SQLite writes
// zeros over it, and empties the write-ahead log, which has its own copy.
const CLEAN = "PRAGMA secure_delete = ON"
const EMPTY_LOG = "PRAGMA wal_checkpoint(TRUNCATE)"

/** Closes a connection that failed, and first undoes its open transaction. */
function close(db: SqlDatabase) {
  for (const end of [() => db.exec("ROLLBACK"), () => db.close()]) {
    try {
      end()
    } catch {
      // It has no transaction, or it is closed.
    }
  }
}

type Key = readonly [string, string, number]

/** A key as the columns `a`, `b` and `seq`. */
const keyOf = (key: string | readonly [string, string, number?]): Key =>
  typeof key === "string" ? [key, "", 0] : [key[0], key[1], key[2] ?? 0]

// JSON has no set, and only the ids of a list are one.
const textOf = (value: unknown) =>
  JSON.stringify(value, (_key, part: unknown) =>
    part instanceof Set ? [...part] : part,
  )
function valueOf(store: SavedStore, row: unknown): never {
  const value = JSON.parse((row as { value: string }).value)
  return (
    store === "lists" ? { ...value, ids: new Set(value.ids) } : value
  ) as never
}

function where(store: SavedStore, range?: SavedRange) {
  const [machine, thread] = range ?? []
  return {
    sql: `store = ?${machine === undefined ? "" : " AND a = ?"}${thread === undefined ? "" : " AND b = ?"}`,
    values: [store, machine, thread].filter((one) => one !== undefined),
  }
}

function savedOf({
  openSaved,
  removeSaved,
}: SqliteDeviceOptions): SavedDatabase {
  let held: LaterSqlDatabase | null = null
  /** One connection has one transaction at a time, so each call has its turn. */
  let turns: Promise<unknown> = Promise.resolve()
  const turn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = turns.then(work)
    turns = mine.catch(() => undefined)
    return mine
  }

  async function start(): Promise<LaterSqlDatabase> {
    const db = await openSaved()
    try {
      await db.exec(CLEAN)
      await db.exec("PRAGMA journal_mode = WAL")
      await db.exec("PRAGMA synchronous = NORMAL")
      const version = versionOf(await db.all("PRAGMA user_version", []))
      if (version > SAVED_VERSION) throw new NewerFile()
      if (version < SAVED_VERSION) {
        const copies = COPY_STORES.map((store) => `'${store}'`).join(", ")
        await db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS kept (
            store TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL,
            seq INTEGER NOT NULL, value TEXT NOT NULL,
            PRIMARY KEY (store, a, b, seq)
          );
          DELETE FROM kept WHERE store IN (${copies});
          PRAGMA user_version = ${SAVED_VERSION};
          COMMIT;
        `)
      }
      return db
    } catch (error) {
      await end(db)
      throw error
    }
  }

  async function end(db: LaterSqlDatabase | null) {
    try {
      await db?.close()
    } catch {
      // It is closed.
    }
  }

  const inTransaction = <T>(
    begin: string,
    work: (tx: SavedTx) => Promise<T>,
  ): Promise<T> =>
    turn(async () => {
      try {
        return await transact(begin, work)
      } catch (error) {
        if (isDamaged(error)) await remove()
        throw error
      }
    })

  async function transact<T>(
    begin: string,
    work: (tx: SavedTx) => Promise<T>,
  ): Promise<T> {
    const db = (held ??= await start())
    await db.exec(begin)
    const { tx, stop, dropped } = savedTx(db)
    let value: T
    try {
      value = await work(tx)
      await stop()
      await db.exec("COMMIT")
    } catch (error) {
      // A statement after the undo would count by itself.
      await stop()
      try {
        await db.exec("ROLLBACK")
      } catch {
        // SQLite undid it.
      }
      throw error
    }
    if (dropped()) {
      try {
        await db.exec(EMPTY_LOG)
      } catch {
        // The change is on the disk. The next one empties the log.
      }
    }
    return value
  }

  async function closeHeld() {
    const old = held
    held = null
    await end(old)
  }

  async function remove() {
    await closeHeld()
    await removeSaved()
  }

  return {
    read: (work) => inTransaction("BEGIN", work),
    write: (work) => inTransaction("BEGIN IMMEDIATE", work),
    drop() {
      void turn(closeHeld)
    },
    destroy: () => turn(remove),
    isFull: (error) =>
      error instanceof Error &&
      error.message.includes("database or disk is full"),
    isNewer: (error) => error instanceof NewerFile,
  }
}

/** The statements of one transaction, one after the other, until `stop`. */
function savedTx(db: LaterSqlDatabase): {
  tx: SavedTx
  stop: () => Promise<unknown>
  /** Whole threads or machines left. */
  dropped: () => boolean
} {
  let ended = false
  let hasDropped = false
  let last: Promise<unknown> = Promise.resolve()
  const next = <T>(work: () => Later<T>): Promise<T> => {
    const mine = last.then(() => {
      if (ended) throw new Error("The transaction ended.")
      return work()
    })
    last = mine.catch(() => undefined)
    return mine
  }
  return {
    dropped: () => hasDropped,
    stop() {
      ended = true
      return last
    },
    tx: {
      async get(store, key) {
        const rows = await next(() =>
          db.all(
            "SELECT value FROM kept WHERE store = ? AND a = ? AND b = ? AND seq = ?",
            [store, ...keyOf(key)],
          ),
        )
        return rows.length === 0 ? undefined : valueOf(store, rows[0])
      },
      // One statement for all records: a thread has hundreds of entries.
      put: (store, records) =>
        next(() =>
          db.run(
            `INSERT OR REPLACE INTO kept
             SELECT ?, value ->> 0, value ->> 1, value ->> 2, value ->> 3
             FROM json_each(?)`,
            [
              store,
              JSON.stringify(
                records.map(([key, value]) => [...keyOf(key), textOf(value)]),
              ),
            ],
          ),
        ),
      delete: (store, key) =>
        next(() =>
          db.run(
            "DELETE FROM kept WHERE store = ? AND a = ? AND b = ? AND seq = ?",
            [store, ...keyOf(key)],
          ),
        ),
      async all(store, range) {
        const { sql, values } = where(store, range)
        const rows = await next(() =>
          db.all(
            `SELECT value FROM kept WHERE ${sql} ORDER BY a, b, seq`,
            values,
          ),
        )
        return rows.map((row) => valueOf(store, row))
      },
      drop(store, range) {
        const { sql, values } = where(store, range)
        hasDropped = true
        return next(() => db.run(`DELETE FROM kept WHERE ${sql}`, values))
      },
    },
  }
}
