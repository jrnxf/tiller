// Where the outbox (`./outbox.ts`) keeps its rows: the database of this
// device, and a second store beside it for what the database does not take.
//
// - The second store holds edits over the database: a row, or the mark that a
//   row is gone. They are in the storage of the window, which writes at once,
//   or in the memory of the page when that storage refuses too.
// - `now()` is the database with these edits over it, so each id is there
//   once, and no rule of the outbox asks where a row is.
// - `edit()` runs one step on these rows. The database takes it together with
//   the edits that wait, or the second store takes it.
// - While the database cannot be read, a row that only it has is an old copy:
//   another page can have changed it. It shows (`unread`), and it does not go.
import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPObjectStore,
} from "idb"

import type { StoragePort } from "../threads"
import type { OutboxRow } from "./outbox"

export const NAME = "tiller-outbox"

/** A change of the shape only adds: these records exist nowhere else. */
const VERSION = 1

/** The edits that the database does not have yet, by the id of the row. */
const BESIDE_KEY = "tiller.outbox.beside.v1"

/** A browser can leave IndexedDB with no answer. */
export const STORE_MS = 3000
/** One step is a write, and a read when the database refuses the write. */
export const STEP_MS = 3 * STORE_MS
/**
 * After no answer, no call waits for the database until that answer comes, or
 * for this long.
 */
const LATE_MS = 30_000
/** The next try to delete the rows of a removed device. */
const CLEAR_AGAIN_MS = 2000

/** A new state of a row. `gone`: the row leaves. */
export type Edit = { row: OutboxRow; gone?: true }

/** An edit beside the database. */
type Beside = {
  id: string
  base: string
  /** Null: the database has the row, and it is gone. */
  row: OutboxRow | null
  /** The database has an older state of the row. */
  over: boolean
}

export type OutboxStore = {
  /** The rows of the machine, the oldest first, as this page knows them. */
  now(): OutboxRow[]
  /** Reads the database again. False: it gave nothing, so `now` can miss rows. */
  read(): Promise<boolean>
  /** The rows of the database for the other pages. Null: this page has none. */
  told(): readonly OutboxRow[] | null
  /** Another page told what the database has. This one can fail to read it. */
  hear(rows: readonly OutboxRow[]): void
  /** The place of a new row: after each row that this page knows. */
  place(): number
  /** Keeps a new row at once, before the database can. */
  hold(row: OutboxRow): void
  /**
   * One step: `work` gets the rows of now and gives its edits, or null for no
   * step. It can run twice, so it only reads. `old` has the ids of the rows
   * that are an old copy. False: there was no step.
   *
   * `sure`: rejects, and changes nothing, when a reload would bring the old
   * row back. `from`: the step also gets the rows of another address.
   */
  edit(
    work: (
      rows: readonly OutboxRow[],
      old: ReadonlySet<string>,
    ) => readonly Edit[] | null,
    how?: { sure?: boolean; from?: string },
  ): Promise<boolean>
  /** Some rows of the machine wait for the database. */
  waits(): boolean
  /** Drops all rows of the machine, and takes no step after it. */
  clear(): Promise<void>
  close(): void
}

type OutboxSchema = DBSchema & {
  commands: { key: number; value: OutboxRow; indexes: { base: string } }
}
type Db = IDBPDatabase<OutboxSchema>
type Commands = IDBPObjectStore<
  OutboxSchema,
  ["commands"],
  "commands",
  "readwrite"
>

export const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    // A test process must not wait for it. A browser has no `unref`.
    ;(timer as { unref?: () => void }).unref?.()
  })

export type Locks = Pick<LockManager, "request"> | null

/** Runs `work` in one page at a time. A frozen page holds it for `ms`. */
export async function alone<T>(
  locks: Locks,
  name: string,
  ms: number,
  work: () => Promise<T>,
): Promise<T> {
  if (locks === null) return work()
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
}

const transactionOf = (db: Db) =>
  // `strict`: the screen says "waiting", so the bytes must be on the disk.
  db.transaction("commands", "readwrite", { durability: "strict" })

/** The database of the device. Each call rejects when it gives no answer. */
function databaseOf() {
  let opening: Promise<Db> | null = null
  let lateUntil = 0

  function open(): Promise<Db> {
    opening ??= openDB<OutboxSchema>(NAME, VERSION, {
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
    async read(): Promise<OutboxRow[]> {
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
    /**
     * One write. It resolves only when the write is on the device, and rejects
     * only when it is not and never will be: a late one is ended first.
     */
    async write<T>(work: (commands: Commands) => Promise<T>): Promise<T> {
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
          const value = await work(tx.objectStore("commands"))
          await done
          return value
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

/** The edits beside the database, of all machines. */
function besideOf(storage: StoragePort | null) {
  /** What the storage refused. Null: it still has an edit that is over. */
  let unsaved = new Map<string, Beside | null>()

  const stored = (): Record<string, Beside> => {
    try {
      const all: unknown = JSON.parse(storage?.get(BESIDE_KEY) ?? "{}")
      return all !== null && typeof all === "object"
        ? (all as Record<string, Beside>)
        : {}
    } catch {
      return {}
    }
  }
  const write = (edits: Record<string, Beside>): boolean => {
    const next = JSON.stringify(edits)
    try {
      storage?.set(BESIDE_KEY, next)
      // The storage of the window hides its refusal.
      return storage?.get(BESIDE_KEY) === next
    } catch {
      return false
    }
  }
  const all = (): Map<string, Beside> => {
    const edits = new Map(Object.entries(stored()))
    for (const [id, edit] of unsaved) {
      if (edit === null) edits.delete(id)
      else edits.set(id, edit)
    }
    return edits
  }
  /** Changes some edits. One that is too large does not hold back the rest. */
  const set = (edits: readonly (readonly [string, Beside | null])[]) => {
    for (const [id, edit] of edits) unsaved.set(id, edit)
    for (const [id, edit] of unsaved) {
      const { [id]: old, ...rest } = stored()
      if (edit === null && old === undefined) unsaved.delete(id)
      else if (write(edit === null ? rest : { ...rest, [id]: edit })) {
        unsaved.delete(id)
      }
    }
  }
  return {
    all,
    set,
    /** Only this page has the row. */
    loose: (id: string) =>
      unsaved.get(id)?.over === false && !Object.hasOwn(stored(), id),
    /** Changes some edits, or none when a reload would undo one of them. */
    setSure(edits: readonly (readonly [string, Beside | null, boolean])[]) {
      const before = new Map(unsaved)
      const kept = stored()
      set(edits.map(([id, edit]) => [id, edit] as const))
      const undone = edits.some(
        ([id, , over]) => unsaved.has(id) && (over || Object.hasOwn(kept, id)),
      )
      if (!undone) return true
      unsaved = before
      set(edits.map(([id]) => [id, before.get(id) ?? kept[id] ?? null]))
      return false
    },
  }
}

/** Puts an edit in the database, whose rows are `rows`. */
async function apply(
  commands: Commands,
  rows: Map<string, OutboxRow>,
  id: string,
  row: OutboxRow | null,
) {
  const old = rows.get(id)
  rows.delete(id)
  if (old !== undefined && old.order !== row?.order) {
    await commands.delete(old.order)
  }
  if (row === null) return
  // Two pages can give one place to two rows.
  const taken = new Set([...rows.values()].map(({ order }) => order))
  let { order } = row
  while (taken.has(order)) order += 1
  rows.set(id, { ...row, order })
  await commands.put({ ...row, order })
}

/**
 * The newer one of a row of the database and an edit of it. With no locks,
 * another page can move the edit and send the row, and the edit still shows
 * here for a moment. So a row that waits never loses a send. It compares
 * `sends`, because a send that the machine did not take lowers `starts`.
 */
const newer = (row: OutboxRow | undefined, edit: OutboxRow | null) =>
  row !== undefined &&
  edit?.state === "waiting" &&
  (row.sends ?? row.starts) > (edit.sends ?? edit.starts)
    ? row
    : edit

/** The rows of some addresses, with the edits over them. */
const over = (
  rows: readonly OutboxRow[],
  edits: readonly Beside[],
  bases: readonly string[],
) => {
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const { id, row: edit } of edits) {
    const row = newer(byId.get(id), edit)
    if (row === null) byId.delete(id)
    else byId.set(id, row)
  }
  return [...byId.values()]
    .filter((row) => bases.includes(row.base))
    .toSorted((a, b) => a.order - b.order)
}

export function openOutboxStore({
  base,
  storage,
  locks,
  now,
}: {
  base: string
  storage: StoragePort | null
  locks: Locks
  now: () => number
}): OutboxStore {
  const database = databaseOf()
  const beside = besideOf(storage)
  /** The rows of the database at the last look, of all machines. */
  let known: readonly OutboxRow[] = []
  /** `known` is from the last call of the database, and not from before it. */
  let fresh = false
  let last = 0
  let ended = false
  /** Two steps at once would each put the same edits in the database. */
  let steps: Promise<unknown> = Promise.resolve()
  const step = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = steps.then(() => alone(locks, `${NAME} rows`, STEP_MS, work))
    steps = mine.catch(() => undefined)
    return mine
  }

  const besideAt = (bases: readonly string[]) =>
    [...beside.all().values()].filter((edit) => bases.includes(edit.base))
  const read = async () => {
    try {
      known = await database.read()
      fresh = true
    } catch {
      fresh = false
    }
    return fresh
  }
  /** The ids of the rows that only the database has, while it gives nothing. */
  const oldIds = (): ReadonlySet<string> => {
    if (fresh) return new Set()
    const edits = beside.all()
    return new Set(known.flatMap(({ id }) => (edits.has(id) ? [] : [id])))
  }
  return {
    now() {
      const old = oldIds()
      return over(known, besideAt([base]), [base]).map((row) => ({
        ...row,
        ...(beside.loose(row.id) && { unsaved: true }),
        ...(old.has(row.id) && { unread: true }),
      }))
    },
    read,
    told: () => (fresh ? known : null),
    hear: (rows) => void (known = rows),
    place() {
      const rows = over(known, [...beside.all().values()], [base])
      last = Math.max(now(), last + 1, (rows.at(-1)?.order ?? 0) + 1)
      return last
    },
    hold(row) {
      if (!ended) beside.set([[row.id, { id: row.id, base, row, over: false }]])
    },
    edit(work, { sure = false, from } = {}) {
      const bases = from === undefined ? [base] : [base, from]
      return step(async () => {
        if (ended) return false
        let waiting: Beside[] = []
        try {
          const rows = await database.write(async (commands) => {
            const all = await commands.getAll()
            // Not before: with no locks, another page can move them.
            waiting = besideAt(bases)
            const edits = work(over(all, waiting, bases), new Set())
            // A clear came first, and its delete does not see a later row.
            if (edits === null || ended) return null
            const byId = new Map(all.map((row) => [row.id, row]))
            for (const { id, row } of waiting) {
              await apply(commands, byId, id, newer(byId.get(id), row))
            }
            for (const { row, gone } of edits) {
              await apply(commands, byId, row.id, gone ? null : row)
            }
            return [...byId.values()]
          })
          if (rows === null) return false
          known = rows
          fresh = true
          // One that changed since stays for the next step.
          const left = beside.all()
          beside.set(
            waiting
              .filter(
                (edit) =>
                  JSON.stringify(left.get(edit.id)) === JSON.stringify(edit),
              )
              .map(({ id }) => [id, null] as const),
          )
          return true
        } catch {
          // The database did not take it, so it goes beside. The rows of the
          // last look can be old by now.
          await read()
        }
        const edits = work(over(known, besideAt(bases), bases), oldIds())
        if (edits === null || ended) return false
        const all = beside.all()
        const changes = edits.map(({ row, gone }) => {
          const { id } = row
          const isOver =
            all.get(id)?.over ?? known.some((other) => other.id === id)
          const edit: Beside | null =
            gone && !isOver
              ? null
              : { id, base: row.base, row: gone ? null : row, over: isOver }
          return [id, edit, isOver] as const
        })
        if (!sure) beside.set(changes.map(([id, edit]) => [id, edit]))
        else if (!beside.setSure(changes)) {
          throw new Error("This browser cannot store that now. Try again.")
        }
        return true
      })
    },
    waits: () => besideAt([base]).length > 0,
    async clear() {
      ended = true
      beside.set(besideAt([base]).map(({ id }) => [id, null] as const))
      known = known.filter((row) => row.base !== base)
      const empty = () =>
        database.write(async (commands) => {
          for (const key of await commands.index("base").getAllKeys(base)) {
            await commands.delete(key)
          }
        })
      for (;;) {
        try {
          await step(empty)
          return
        } catch {
          // The page still shows that this device was removed. The next page
          // that the machine refuses clears too.
          await wait(CLEAR_AGAIN_MS)
        }
      }
    },
    close() {
      ended = true
      database.close()
    },
  }
}
