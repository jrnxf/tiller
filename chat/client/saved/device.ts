// What the saved copy and the outbox need from the device: two databases, a
// store that writes at once, locks, and word from the other pages. The rules
// (`./store.ts`, `./outbox.ts`) know only these types. A browser gives them in
// `./browser.ts`, and the phone app in `./sqlite.ts`.
import type {
  Automation,
  AutomationSettings,
  Entry,
  SessionInfo,
  SourceInfo,
} from "../../protocol"
import type { StoragePort, ThreadRow } from "../threads"
import type { KeptLog } from "./follow-log"
import type { OutboxRow } from "./outbox"

export type SavedDevice = {
  /** What a sentence to the owner calls it. */
  name: "browser" | "phone"
  /**
   * The database of the outbox. It is never the one of the saved copy, which
   * can drop all that it holds.
   */
  openOutbox(): OutboxDatabase
  /**
   * A store that writes at once, for a row that the outbox database does not
   * have yet. Null: only the memory holds such a row.
   */
  beside: StoragePort | null
  openSaved(): SavedDatabase
  locks: Locks
  channel: OpenChannel
  /** Calls `work` each time that the app leaves the screen. Gives the stop. */
  onHide(work: () => void): () => void
}

/** Pages share the databases of a device. A phone has one page, the app. */
export type Locks = {
  /**
   * Runs `work` in one page at a time. A page that waited for `ms` takes the
   * lock: the holder is frozen.
   */
  alone<T>(name: string, ms: number, work: () => Promise<T>): Promise<T>
  /** Runs `work` only when no one holds the lock now. */
  ifFree(name: string, work: () => Promise<void>): Promise<void>
}

/** For a device with no locks. The rules still hold: a command keeps its id. */
export const noLocks: Locks = {
  alone: (_name, _ms, work) => work(),
  ifFree: (_name, work) => work(),
}

/** News for each other listener of the same name on this device. */
export type Channel<T> = { post(news: T): void; close(): void }
export type OpenChannel = <T>(
  name: string,
  hear: (news: T) => void,
) => Channel<T>

/** A change of the outbox database: a row to write, or a place to empty. */
export type OutboxChange = { put: OutboxRow } | { drop: number }

/** The rows of all machines. Each call rejects when it gives no answer. */
export type OutboxDatabase = {
  read(): Promise<OutboxRow[]>
  /**
   * One transaction: `work` gets all rows and gives the changes, in order. It
   * resolves only when they are on the disk, and rejects only when none of
   * them is and none ever will be.
   */
  write(
    work: (rows: readonly OutboxRow[]) => readonly OutboxChange[],
  ): Promise<void>
  /**
   * Takes the text that a clear dropped out of the files, also the one of the
   * store beside it. Absent on a device that has no such file.
   */
  scrub?(): Promise<void>
  close(): void
}

export type MachineRecord = {
  base: string
  id: string
  info: SourceInfo
  /** When the list was last in step with the machine. */
  at: number
}
export type ListRecord = {
  rows: readonly ThreadRow[]
  /** The id of each thread of the list, also of those with no kept row. */
  ids: ReadonlySet<string>
}
export type ThreadRecord = KeptLog & {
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

export type SavedSchema = {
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
export type SavedStore = keyof SavedSchema
/** The stores whose keys start with a machine. */
export type ThreadStore = "threads" | "states" | "entries"

/** The records of a machine, or of one thread of it. */
export type SavedRange = readonly [machine: string, thread?: string]

/** One transaction on the saved copy. */
export type SavedTx = {
  get<S extends SavedStore>(
    store: S,
    key: SavedSchema[S]["key"],
  ): Promise<SavedSchema[S]["value"] | undefined>
  put<S extends SavedStore>(
    store: S,
    records: readonly (readonly [
      key: SavedSchema[S]["key"],
      value: SavedSchema[S]["value"],
    ])[],
  ): Promise<unknown>
  delete<S extends SavedStore>(
    store: S,
    key: SavedSchema[S]["key"],
  ): Promise<unknown>
  /** The records of a range, or of the whole store, in the order of the keys. */
  all<S extends ThreadStore>(
    store: S,
    range?: SavedRange,
  ): Promise<SavedSchema[S]["value"][]>
  drop(store: ThreadStore, range: SavedRange): Promise<unknown>
}

/** The database of the saved copy. It opens at the first call. */
export type SavedDatabase = {
  read<T>(work: (tx: SavedTx) => Promise<T>): Promise<T>
  /** All of `work` is kept, or nothing of it. */
  write(work: (tx: SavedTx) => Promise<void>): Promise<void>
  /** Closes it after a failure. The next call opens it again. */
  drop(): void
  /** Deletes all that it holds, of each machine. */
  destroy(): Promise<void>
  /** The device has no room for the write. */
  isFull(error: unknown): boolean
  /** A newer version of the app made the database, so this one leaves it. */
  isNewer(error: unknown): boolean
}

/**
 * The version of the stores. A change of their shape adds one: the stores of
 * the copy (`COPY_STORES`) then go, and the page reads them again from the
 * machine. Each other store stays, because it exists only on this device.
 */
export const SAVED_VERSION = 2
/** The stores that the machine can give again. */
export const COPY_STORES = [
  "machines",
  "lists",
  "threads",
  "states",
  "entries",
  "automations",
] as const
export const SAVED_STORES = [...COPY_STORES, "clears"] as const

/** A change of the shape only adds: these records exist nowhere else. */
export const OUTBOX_VERSION = 1

/** A database can stay with no answer for this long. */
export const STORE_MS = 3000

export const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    // A test process must not wait for it. A browser has no `unref`.
    ;(timer as { unref?: () => void }).unref?.()
  })
