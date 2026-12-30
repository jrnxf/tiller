// The commands of the owner that wait on this device for a machine (no server
// spec 5.5). A command goes in the store before it goes to the machine, and
// leaves the store when the machine said what it did with it.
//
// - It has a database of its own. The saved copy (`./store.ts`) can drop,
//   trim or delete all that it holds, and no line of it reaches this one.
// - One effect: a command keeps its id, and the machine answers a repeated id
//   with its first answer. So a send with no answer goes again.
// - In order: the oldest command goes first, and the next one goes after its
//   answer.
// - A take back is true: it works only for a command that never left. A probe
//   goes before each send, so a machine that is off costs no command that.
// - A command that is not in the store never "waits": `send` rejects.
// - The write to the store takes some milliseconds, and the field is empty by
//   then. So a message is first in `HANDOVER_KEY`, which a page writes at once,
//   and the next page takes what is still there.
// - Only the code `signin_required` says that the machine removed this device,
//   and ends the outbox. A proxy at the address can answer a plain 401: the
//   machine is then away, and each command waits.
import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPObjectStore,
} from "idb"

import {
  ACCESS_REFUSAL,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  REFUSAL,
  receiptSchema,
  type Command,
  type Refusal,
} from "../../protocol"
import { movedCreate } from "../branch-chip"
import { readInfo, SourceError, type Fetch, type StoragePort } from "../threads"

const NAME = "tiller-outbox"

/** A change of the shape only adds: these records exist nowhere else. */
const VERSION = 1

/** The place of a row that is not in the store. The store counts from 1. */
const LOOSE = 0

/** The messages that the store does not have yet, by the id of the command. */
const HANDOVER_KEY = "tiller.outbox.handover.v1"

/** The header with the id of a change that is no command of a thread. */
export const CHANGE_KEY_HEADER = "Idempotency-Key"

/** A browser can leave IndexedDB with no answer. The owner hears it then. */
const STORE_MS = 3000
/** A machine that is on answers a probe in this time. */
const PROBE_MS = 5000
/** An answer of the machine is as good as a probe for this long. */
const PROBED_MS = 5000
/** The most time of one send. Then it goes again, with the same id. */
const SEND_MS = 30_000
/** The caller of `send` hears "waiting" after this time. */
const WAIT_MS = 4000
/** A page that a browser froze holds the lock no longer than this. */
const LOCK_MS = PROBE_MS + SEND_MS + 2 * STORE_MS
const RETRY_MS = 2000
const MOST_RETRY_MS = 30_000
/** So many answers of a machine that failed count as its answer. */
const MOST_FAILURES = 5
/** "Send now" says now. After this time, the message goes as any other. */
const NOW_MS = 10_000

export type QueuedCommand = Command & {
  type: "message.send" | "thread.create"
}

/** A change of an automation: the request that makes it. */
export type QueuedChange = {
  /** The automation, or null for a new one. */
  automation: string | null
  method: "POST" | "PATCH" | "DELETE"
  path: string
  body?: unknown
  /** What the change does, for the screen. The outbox does not read it. */
  does: string
}

export type OutboxBody =
  | { kind: "command"; command: QueuedCommand }
  | { kind: "change"; change: QueuedChange }

export type OutboxRow = {
  /** The place in the queue. The database gives it. */
  order: number
  /** The base URL of the machine. */
  base: string
  /** The id of the runner that it is for. Null: not known at the send. */
  machine: string | null
  /** The key that makes a repeated send one effect. */
  id: string
  /** The commands with one lane are about one thing, so none passes another. */
  lane: string
  body: OutboxBody
  /**
   * What went under this id before `body`, when a retry changed it (`retry`).
   * The machine can know the id by this one.
   */
  first?: OutboxBody
  /** When the owner sent it. */
  at: number
  /**
   * The sends with no known result. 0: it never left this device, or the
   * machine said that it did nothing with it.
   */
  starts: number
  /** The answers of the machine that said that it failed on it. */
  failures: number
  state: "waiting" | "refused"
  reason: Refusal | null
}

/** What became of a command that left the store. */
export type OutboxEnd = "accepted" | "taken_back" | "removed"

export type OutboxAnswer =
  | { state: "accepted"; answer: unknown }
  | { state: "refused"; reason: Refusal }
  | { state: "waiting" }

/** The codes of the refusals that this device gives. */
export const OUTBOX_REFUSAL = {
  /** The machine at this address is not the one that the command was for. */
  otherMachine: "outbox_other_machine",
  /** No sure answer came, and it goes no more by itself. It can be done. */
  failed: "outbox_failed",
} as const

/** The machine does not answer, and this device cannot keep the command. */
export class CannotWait extends Error {
  readonly code = "cannot_wait"
  constructor(
    message = "The machine does not answer, and this browser cannot keep this until it does. Try again later.",
  ) {
    super(message)
    this.name = "CannotWait"
  }
}

/**
 * A command that this device could not keep went out, and no answer came. A
 * retry must use the same id.
 */
export class NoAnswer extends Error {
  readonly code = "no_answer"
  constructor() {
    super("The machine did not answer. It may have got this. Try again.")
    this.name = "NoAnswer"
  }
}

export type OutboxSnapshot = {
  /** The commands that the store holds, the oldest first. */
  rows: readonly OutboxRow[]
  /** The commands that left it while this page was open. */
  ended: ReadonlyMap<string, OutboxEnd>
}

export type Outbox = {
  snapshot(): OutboxSnapshot
  subscribe(listener: () => void): () => void
  /** Resolves when the snapshot shows what the device kept. */
  ready: Promise<void>
  /**
   * Keeps a command and sends it. It gives the answer of the machine, or
   * `waiting` when none comes soon. It rejects with `CannotWait` when the
   * command neither went nor waits.
   */
  send(body: OutboxBody, machine: string | null): Promise<OutboxAnswer>
  /** True: it never left this device, and now it never does. */
  takeBack(id: string): Promise<boolean>
  /** Sends a refused command again, as the last one. */
  retry(id: string): Promise<OutboxAnswer>
  /** Drops a refused command. */
  remove(id: string): Promise<void>
  /**
   * The machine can answer now, so a try goes at once. A page sends nothing
   * before its first call of this or of `send`: the pairing page has no valid
   * sign-in, and must ask the machine for nothing.
   */
  wake(): void
  /**
   * Takes the commands that wait for the same machine at its old address. It
   * is one write, so each command is at one of the two at any time.
   */
  take(from: string, machine: string): Promise<void>
  /** Drops all commands of the machine: it removed this device. */
  clear(): Promise<void>
  /** Ends the work of this page. The commands stay. */
  close(): void
}

export type OutboxOptions = {
  base: string
  fetch: Fetch
  /** The machine said that this device is not paired any more. */
  onSignedOut?: () => void
  now?: () => number
  /** The locks of the browser, or null for none. */
  locks?: Pick<LockManager, "request"> | null
  /** The storage of the browser that writes at once, or null for none. */
  storage?: StoragePort | null
}

/** A command before the database gives it its place. */
type NewRow = Omit<OutboxRow, "order">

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

const transactionOf = (db: Db) =>
  // `strict`: the screen says "waiting", so the bytes must be on the disk.
  db.transaction("commands", "readwrite", { durability: "strict" })

/** What one send came to. */
type Sent =
  | { kind: "accepted"; answer: unknown }
  | { kind: "refused"; reason: Refusal }
  /** The machine did not take it: it never had an effect. */
  | { kind: "not_taken" }
  /** It can have had its effect. `answered`: the machine said it failed. */
  | { kind: "unsure"; answered: Refusal | null }
  | { kind: "signed_out" }

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    // A test process must not wait for it. A browser has no `unref`.
    ;(timer as { unref?: () => void }).unref?.()
  })

const laneOf = (id: string, body: OutboxBody) =>
  body.kind === "command" ? body.command.thread : (body.change.automation ?? id)

const isMessage = (body: OutboxBody) =>
  body.kind === "command" && body.command.type === "message.send"

/** The storage of the window. A browser can refuse each access. */
const windowStorage: StoragePort = {
  get: (key) => globalThis.localStorage?.getItem(key) ?? null,
  set: (key, value) => globalThis.localStorage?.setItem(key, value),
}

/** The messages between the field and the store, of all machines. */
function handoverOf(storage: StoragePort | null) {
  const read = (): Record<string, NewRow> => {
    try {
      const held: unknown = JSON.parse(storage?.get(HANDOVER_KEY) ?? "{}")
      return held !== null && typeof held === "object"
        ? (held as Record<string, NewRow>)
        : {}
    } catch {
      return {}
    }
  }
  const write = (rows: Record<string, NewRow>) => {
    try {
      storage?.set(HANDOVER_KEY, JSON.stringify(rows))
    } catch {
      // A private window or a full storage: only the store keeps it.
    }
  }
  return {
    of: (base: string) =>
      Object.values(read()).filter((row) => row.base === base),
    put: (row: NewRow) => write({ ...read(), [row.id]: row }),
    /** Changes a row that is still here, and gives it. Null: it is gone. */
    change(id: string, to: (row: NewRow) => NewRow): NewRow | null {
      const rows = read()
      const row = rows[id]
      if (row === undefined) return null
      const next = to(row)
      write({ ...rows, [id]: next })
      return next
    },
    drop(gone: (row: NewRow) => boolean) {
      const rows = Object.entries(read())
      const left = rows.filter(([, row]) => !gone(row))
      if (left.length < rows.length) write(Object.fromEntries(left))
    },
  }
}

/** Adds a command, once: another page can have added it. */
async function addOnce(store: Commands, row: NewRow) {
  const rows = await store.index("base").getAll(row.base)
  // The database gives the order.
  if (!rows.some(({ id }) => id === row.id)) await store.add(row as OutboxRow)
}

export function openOutbox(options: OutboxOptions): Outbox {
  const { base, fetch, now = Date.now } = options
  const locks =
    options.locks === undefined
      ? ((globalThis.navigator as Navigator | undefined)?.locks ?? null)
      : options.locks
  const handover = handoverOf(
    options.storage === undefined ? windowStorage : options.storage,
  )

  let opening: Promise<Db> | null = null
  let snapshot: OutboxSnapshot = { rows: [], ended: new Map() }
  /** This page sends nothing any more. */
  let closed = false
  let clearing: Promise<void> | null = null
  let started = false
  let running = false
  let again = false
  /** The last read failed, so the snapshot can miss commands. */
  let unread = false
  let retryMs = RETRY_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The machine that answered last, and when. */
  let probed: { id: string; at: number } | null = null
  const listeners = new Set<() => void>()
  /** Who waits for an answer. `kept`: the store has the command. */
  /**
   * `kept`: the command is in the store. `hasText`: the caller of `send` has
   * the text of a command that is no message. The caller of `retry` has none.
   */
  type Caller = {
    tell: (answer: OutboxAnswer) => void
    kept: boolean
    hasText: boolean
  }
  const callers = new Map<string, Caller>()
  /** The commands that this page sends now: no take-over needs them. */
  const sending = new Set<string>()

  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME)
  ;(channel as { unref?: () => void } | null)?.unref?.()
  type News = { base: string; ended?: [string, OutboxEnd]; cleared?: true }
  channel?.addEventListener("message", (message: MessageEvent<News>) => {
    if (message.data.base !== base || closed) return
    if (message.data.cleared === true) {
      stop()
      show([])
      options.onSignedOut?.()
      return
    }
    // The page that sent this can end, or a browser can freeze it.
    void reload(message.data.ended).then(later, () => undefined)
  })

  const announce = (news: News) =>
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel?.postMessage(news)

  function show(rows: readonly OutboxRow[], ended?: [string, OutboxEnd]) {
    snapshot = {
      rows,
      ended:
        ended === undefined
          ? snapshot.ended
          : new Map([...snapshot.ended, ended]),
    }
    for (const listener of listeners) listener()
  }

  /** The rows of now, in the snapshot of this page. */
  async function reload(ended?: [string, OutboxEnd]) {
    unread = true
    const rows = await read()
    unread = false
    if (!closed) show(rows, ended)
  }

  /** The rows of now, in the snapshot of each page. */
  async function publish(ended?: [string, OutboxEnd]) {
    if (closed) return
    announce({ base, ...(ended && { ended }) })
    await reload(ended).catch(() => undefined)
  }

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

  async function read(): Promise<OutboxRow[]> {
    const rows = await Promise.race([
      open().then((db) => db.getAllFromIndex("commands", "base", base)),
      wait(STORE_MS).then(() => null),
    ])
    if (rows === null) throw new Error("IndexedDB is late.")
    return rows
  }

  /**
   * One write. It resolves only when the write is on the device, and rejects
   * only when it is not and never will be: a late one is ended first.
   */
  async function write<T>(work: (store: Commands) => Promise<T>): Promise<T> {
    const held: { tx: ReturnType<typeof transactionOf> | null } = { tx: null }
    let late = false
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
    const writing = run()
    writing.catch(() => undefined)
    const limit = wait(STORE_MS).then(() => {
      late = true
      try {
        held.tx?.abort()
      } catch {
        // The commit started before the limit, so the write counts.
        return writing
      }
      throw new Error("IndexedDB is late.")
    })
    limit.catch(() => undefined)
    return Promise.race([writing, limit])
  }

  /** Reads one row of this machine in a write, and changes or drops it. */
  const change = (
    id: string,
    to: (row: OutboxRow) => OutboxRow | "drop" | null,
  ): Promise<OutboxRow | null> =>
    write(async (store) => {
      const row = (await store.index("base").getAll(base)).find(
        (one) => one.id === id,
      )
      const next = row === undefined ? null : to(row)
      if (row === undefined || next === null) return null
      if (next === "drop") await store.delete(row.order)
      else await store.put(next)
      return next === "drop" ? row : next
    })

  /** The id of the machine that answers, or why none does. */
  async function probe(): Promise<string | "away" | "signed_out"> {
    if (probed !== null && Math.abs(now() - probed.at) < PROBED_MS) {
      return probed.id
    }
    try {
      const { id } = await readInfo(fetch, base, AbortSignal.timeout(PROBE_MS))
      probed = { id, at: now() }
      return id
    } catch (error) {
      probed = null
      return error instanceof SourceError && error.isSigninRequired
        ? "signed_out"
        : "away"
    }
  }

  async function post(id: string, body: OutboxBody): Promise<Sent> {
    const { method, path, json } =
      body.kind === "command"
        ? {
            method: "POST",
            path: `/v1/threads/${encodeURIComponent(body.command.thread)}/commands`,
            json: body.command as unknown,
          }
        : { ...body.change, json: body.change.body }
    let response: Response
    let answer: unknown
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: {
          [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
          ...(body.kind === "change" && { [CHANGE_KEY_HEADER]: id }),
          // The door refuses a write without it, also one with no body.
          "content-type": "application/json",
        },
        ...(json !== undefined && { body: JSON.stringify(json) }),
        signal: AbortSignal.timeout(SEND_MS),
      })
      answer = await response.json().catch(() => undefined)
    } catch {
      return { kind: "unsure", answered: null }
    }
    const { status } = response
    const reason = reasonOf(answer)
    if (status === 401) {
      return reason?.code === ACCESS_REFUSAL.signinRequired
        ? { kind: "signed_out" }
        : { kind: "not_taken" }
    }
    // The door is closed, the runner stops, or too many requests came.
    if (status === 503 || status === 429) return { kind: "not_taken" }
    if (response.ok && body.kind === "change") {
      return answer === undefined
        ? { kind: "unsure", answered: null }
        : { kind: "accepted", answer }
    }
    if (response.ok) {
      const receipt = receiptSchema.safeParse(answer)
      if (!receipt.success) return { kind: "unsure", answered: null }
      return receipt.data.state === "refused"
        ? { kind: "refused", reason: receipt.data.reason }
        : { kind: "accepted", answer: receipt.data }
    }
    return reason !== null && status < 500
      ? { kind: "refused", reason }
      : { kind: "unsure", answered: reason }
  }

  /** `post`, for a row that a retry can have changed (`first`). */
  async function deliver(row: NewRow): Promise<Sent> {
    const sent = await post(row.id, row.body)
    if (
      row.first === undefined ||
      sent.kind !== "refused" ||
      sent.reason.code !== REFUSAL.idReused
    ) {
      return sent
    }
    // The first send did arrive. The machine answers that one again, and
    // does nothing.
    return post(row.id, row.first)
  }

  function tell(id: string, answer: OutboxAnswer) {
    callers.get(id)?.tell(answer)
    callers.delete(id)
  }

  /** The machine does not answer now, so each caller hears that. */
  function tellWaiting() {
    for (const [id, { kept }] of callers) {
      if (kept) tell(id, { state: "waiting" })
    }
  }

  /** Runs `work` in one page at a time. */
  async function alone<T>(work: () => Promise<T>): Promise<T> {
    if (locks === null) return work()
    const name = `${NAME} ${base}`
    try {
      return await locks.request(
        name,
        { signal: AbortSignal.timeout(LOCK_MS) },
        work,
      )
    } catch (error) {
      if (!(error instanceof DOMException)) throw error
      // A frozen page holds it. Two pages that send at one time are safe: the
      // machine answers a repeated id one time.
      if (error.name !== "TimeoutError") throw error
      return locks.request(name, { steal: true }, work)
    }
  }

  /**
   * Sends the oldest command that no other one holds back. `blocked`: its
   * lane waits, and the others go on. `away`: nothing goes now.
   */
  async function sendNext(
    held: ReadonlySet<string>,
  ): Promise<"none" | "went" | "away" | { blocked: string }> {
    const rows = await read()
    const first = rows.find(
      (row) => row.state === "waiting" && !held.has(row.lane),
    )
    if (first === undefined || closed) return "none"
    const machine = await probe()
    if (machine === "signed_out") return signedOut()
    if (machine === "away" || closed) return "away"

    // From here on it can reach the machine, so the store says so first.
    const row = await change(first.id, (one) =>
      // Another page changed it: the next look finds out.
      one.state === "waiting" ? startOf(one, machine, now()) : null,
    )
    if (row === null) return "went"
    await publish()
    if (row.state === "refused") {
      if (row.reason !== null) await refuse(row, row.reason, row.starts)
      return "went"
    }

    const sent = await deliver(row)
    if (sent.kind !== "unsure") probed = { id: machine, at: now() }
    else probed = null
    switch (sent.kind) {
      case "signed_out":
        return signedOut()
      case "accepted": {
        tell(row.id, { state: "accepted", answer: sent.answer })
        await change(row.id, () => "drop")
        await publish([row.id, "accepted"])
        return "went"
      }
      case "refused":
        await refuse(row, sent.reason)
        return "went"
      case "not_taken":
        await change(row.id, notTaken)
        await publish()
        return "away"
      case "unsure": {
        if (sent.answered === null) return "away"
        const failures = row.failures + 1
        if (failures < MOST_FAILURES) {
          await change(row.id, (one) => ({ ...one, failures }))
          return { blocked: row.lane }
        }
        await refuse(
          row,
          { code: OUTBOX_REFUSAL.failed, message: sent.answered.message },
          row.starts,
        )
        return "went"
      }
    }
  }

  /**
   * A refusal stays on its row, so a reload does not lose the text. The row
   * goes only when a caller of `send` has the text and hears why. `starts`: the
   * sends that can still have had an effect. An answer of the machine leaves
   * none, because it is the answer to each send of the id.
   */
  async function refuse(row: OutboxRow, reason: Refusal, starts = 0) {
    const drop = callers.get(row.id)?.hasText === true && !isMessage(row.body)
    tell(row.id, { state: "refused", reason })
    await change(row.id, (one) =>
      drop ? "drop" : { ...one, state: "refused", reason, starts },
    )
    await publish(drop ? [row.id, "removed"] : undefined)
  }

  function signedOut(): "away" {
    void clear()
    options.onSignedOut?.()
    return "away"
  }

  async function pass() {
    const held = new Set<string>()
    for (;;) {
      const went = await alone(() => sendNext(held)).catch(
        () => "away" as const,
      )
      if (went === "none" || went === "away") return
      if (went === "went") retryMs = RETRY_MS
      else held.add(went.blocked)
    }
  }

  /** Tries again after a time, while a command waits or can wait. */
  function later() {
    if (!started || closed || running || timer !== null) return
    if (!unread && !snapshot.rows.some((row) => row.state === "waiting")) return
    timer = setTimeout(drain, retryMs)
    ;(timer as { unref?: () => void }).unref?.()
    retryMs = Math.min(retryMs * 2, MOST_RETRY_MS)
  }

  function drain() {
    started = true
    if (closed) return
    if (running) {
      again = true
      return
    }
    running = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    void (async () => {
      do {
        again = false
        await pass()
        // One that came after the last look waits for the next one.
        if (again) continue
        tellWaiting()
      } while (again && !closed)
      running = false
      await reload().catch(() => undefined)
      later()
    })()
  }

  /**
   * Keeps a command with `keep`, starts a try, and gives what it came to. A
   * try of another call can take the command at once, so the caller counts
   * from before the write.
   */
  async function follow(
    id: string,
    keep: () => Promise<unknown>,
    hasText: boolean,
  ): Promise<OutboxAnswer> {
    const caller: Caller = { tell: () => undefined, kept: false, hasText }
    const answer = new Promise<OutboxAnswer>((resolve) => {
      caller.tell = resolve
    })
    callers.set(id, caller)
    try {
      await keep()
    } catch (error) {
      callers.delete(id)
      throw error
    }
    caller.kept = true
    await publish()
    void wait(WAIT_MS).then(() => tell(id, { state: "waiting" }))
    drain()
    return answer
  }

  /**
   * Sends a command that the store could not keep, by the rules of `sendNext`.
   * `change` changes its row where that is, and gives null when the row is
   * gone: then nothing goes, or no one waits for the answer.
   */
  async function direct(
    { lane }: NewRow,
    change: (to: (row: NewRow) => NewRow) => NewRow | null,
  ): Promise<OutboxAnswer | null> {
    if (
      snapshot.rows.some((row) => row.lane === lane && row.state === "waiting")
    ) {
      throw new CannotWait(
        "This browser cannot keep this now, and an earlier one still waits. Try again later.",
      )
    }
    const machine = await probe()
    if (machine === "signed_out") signedOut()
    if (machine === "away" || machine === "signed_out") throw new CannotWait()
    const row = change((one) => startOf(one, machine, now()))
    if (row === null) return null
    if (row.reason !== null) return { state: "refused", reason: row.reason }
    const sent = await deliver(row)
    switch (sent.kind) {
      case "accepted":
        return { state: "accepted", answer: sent.answer }
      case "refused": {
        const { reason } = sent
        const refused = change((one) => ({
          ...one,
          state: "refused",
          reason,
          starts: 0,
        }))
        return refused && { state: "refused", reason }
      }
      case "signed_out":
        signedOut()
        throw new CannotWait()
      case "not_taken":
        change(notTaken)
        throw new CannotWait()
      case "unsure":
        throw new NoAnswer()
    }
  }

  function stop() {
    closed = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    tellWaiting()
  }

  function clear(): Promise<void> {
    clearing ??= empty()
    return clearing
  }

  async function empty() {
    // No send of this page follows, also when the device refuses the write.
    stop()
    handover.drop((row) => row.base === base)
    show([])
    for (;;) {
      try {
        await write(async (store) => {
          for (const key of await store.index("base").getAllKeys(base)) {
            await store.delete(key)
          }
        })
        break
      } catch {
        // The page still shows that this device was removed. The next page
        // that the machine refuses clears too.
        await wait(RETRY_MS)
      }
    }
    announce({ base, cleared: true })
  }

  /** Takes the messages of a page that ended before its write did. */
  async function takeOver() {
    const rows = handover.of(base).filter(({ id }) => !sending.has(id))
    if (rows.length === 0) return
    try {
      await write(async (store) => {
        // A clear came first, and its delete does not see a later row.
        if (closed) return
        for (const row of rows) await addOnce(store, row)
      })
    } catch {
      void sendHeld(rows).catch(() => undefined)
      return
    }
    handover.drop(({ id }) => rows.some((row) => row.id === id))
    announce({ base })
    // The look of a wake can be over already.
    if (started) drain()
  }

  /** Sends the messages of an earlier page that this device cannot keep. */
  async function sendHeld(rows: readonly NewRow[]) {
    for (const { id } of rows) {
      // One page at a time, as from the store. No answer: they stay for the
      // next wake or the next page.
      await alone(async () => {
        // The owner can have removed it since, here or in another page.
        let row = handover.of(base).find((one) => one.id === id)
        if (closed || row === undefined) return
        if (row.state === "waiting") {
          const sent = await direct(row, (to) => {
            const next = handover.change(id, to)
            row = next ?? row
            return next
          })
          if (sent === null) return
          if (sent.state === "accepted") {
            handover.drop((one) => one.id === id)
            return
          }
        }
        // Nothing else has its words, so it stays, and this page shows why.
        show([
          ...snapshot.rows.filter((one) => one.id !== id),
          { ...row, order: LOOSE },
        ])
      })
    }
  }

  /** Drops a message that the store does not have. False: it can have it. */
  function dropHeld(id: string): boolean {
    const loose =
      handover.of(base).some((row) => row.id === id) ||
      snapshot.rows.some((row) => row.id === id && row.order === LOOSE)
    if (!loose) return false
    handover.drop((row) => row.id === id)
    show(snapshot.rows.filter((row) => row.id !== id))
    return true
  }

  async function send(
    body: OutboxBody,
    machine: string | null,
  ): Promise<OutboxAnswer> {
    const id = body.kind === "command" ? body.command.id : crypto.randomUUID()
    return sendRow({
      base,
      machine,
      id,
      lane: laneOf(id, body),
      body,
      at: now(),
      starts: 0,
      failures: 0,
      state: "waiting",
      reason: null,
    })
  }

  async function sendRow(row: NewRow): Promise<OutboxAnswer> {
    const { id, body } = row
    if (closed) throw new CannotWait()
    // Before the first wait: the caller empties the field now. The draft of a
    // new thread stays in a store of its own until the thread is there.
    if (isMessage(body)) handover.put(row)
    sending.add(id)
    const held = () => handover.drop((one) => one.id === id)
    try {
      return await follow(
        id,
        async () => {
          await write((store) => addOnce(store, row))
          held()
        },
        true,
      )
    } catch {
      try {
        let going = row
        const sent = await direct(row, (to) => {
          // The storage can have refused the row, and this page has it.
          going = to(going)
          if (isMessage(body)) handover.change(id, () => going)
          return going
        })
        held()
        return sent ?? { state: "waiting" }
      } catch (error) {
        // It can have arrived, or a reload cut it: the next page asks.
        if (!(error instanceof NoAnswer)) held()
        throw error
      }
    } finally {
      sending.delete(id)
    }
  }

  const ready = takeOver()
    .catch(() => undefined)
    .then(() => reload())
    .catch(() => undefined)

  return {
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    ready,
    send,
    async takeBack(id) {
      const row = await change(id, (one) =>
        one.starts === 0 && one.state === "waiting" ? "drop" : null,
      )
      if (row !== null) await publish([id, "taken_back"])
      return row !== null
    },
    async retry(id) {
      const old = snapshot.rows.find((one) => one.id === id)
      if (old === undefined) return { state: "waiting" }
      // The machine keeps a refusal under its id, so a new try needs a new
      // one. A command with no sure answer keeps its id: it can be done.
      const next = old.starts > 0 ? id : crypto.randomUUID()
      // Another machine can answer since the last look.
      probed = null
      if (dropHeld(id)) return sendRow(againOf(old, next, now()))
      return follow(
        next,
        () =>
          write(async (store) => {
            const row = await store.get(old.order)
            // Another page sent it again, or dropped it.
            if (row?.state !== "refused") throw new Error("It is not refused.")
            await store.delete(row.order)
            await store.add(againOf(row, next, now()) as OutboxRow)
          }),
        false,
      )
    },
    async remove(id) {
      if (dropHeld(id)) return
      // A refused message that this device could not keep has no row.
      if (!snapshot.rows.some((one) => one.id === id)) return
      const row = await change(id, (one) =>
        one.state === "refused" ? "drop" : null,
      )
      if (row !== null) await publish([id, "removed"])
    },
    wake() {
      probed = null
      retryMs = RETRY_MS
      void takeOver().catch(() => undefined)
      // The snapshot can miss a command, so the store decides.
      drain()
    },
    async take(from, machine) {
      await write(async (store) => {
        // A clear came first, and its delete does not see a later row.
        if (closed) return
        for (const row of await store.index("base").getAll(from)) {
          if (row.machine !== null && row.machine !== machine) continue
          // The same id and the same place in the queue.
          await store.put({ ...row, base, machine })
        }
      })
      await publish()
      later()
    },
    clear,
    close() {
      stop()
      channel?.close()
      void opening?.then((db) => db.close()).catch(() => undefined)
    },
  }
}

/**
 * The row as it goes to the machine that answers now, with one send more, or
 * refused. Each send starts here, so no way out misses a rule.
 */
function startOf<Row extends NewRow>(
  row: Row,
  machine: string,
  now: number,
): Row {
  const reason = heldBack(row, machine, now)
  if (reason !== null) return { ...row, state: "refused", reason }
  return {
    ...row,
    machine,
    starts: row.starts + 1,
    body: row.starts === 0 ? lateBody(row, now) : row.body,
  }
}

/** The row after a send that the machine did not take. */
const notTaken = <Row extends NewRow>(row: Row): Row => ({
  ...row,
  starts: Math.max(0, row.starts - 1),
})

/** A refused row as the owner sends it again, under the id `next`. */
function againOf(row: OutboxRow, next: string, now: number): NewRow {
  const { order: _, first, ...rest } = row
  // A late retry must not cut the turn that runs now.
  const body = lateBody(row, now)
  const was = first ?? (body === row.body ? undefined : row.body)
  return {
    ...rest,
    id: next,
    // The owner looked at it, so it is for the machine of now.
    machine: null,
    failures: 0,
    state: "waiting",
    reason: null,
    at: now,
    body:
      body.kind === "command"
        ? {
            ...body,
            command: { ...atPlace(body.command, row), id: next },
          }
        : body,
    ...(next === row.id && was !== undefined && { first: was }),
  }
}

/** Why a command does not go to the machine that answers now, or null. */
function heldBack(row: NewRow, machine: string, now: number) {
  const sent = row.starts > 0
  if (row.machine !== null && row.machine !== machine) {
    return {
      code: OUTBOX_REFUSAL.otherMachine,
      message: sent
        ? "Another machine answers at this address now. The first one may have got this."
        : "Another machine answers at this address now, so it did not go.",
    }
  }
  // It can wait in no other way: the machine refuses a known id with another
  // body, and this body can stop a turn that the owner did not mean.
  return sent && isLate(row, now)
    ? {
        code: OUTBOX_REFUSAL.failed,
        message:
          "The machine may have got this, but its answer did not come in time.",
      }
    : null
}

/**
 * "Send now" and "steer" are about the turn that ran when the owner wrote.
 * Hours later they would stop another one.
 */
const isLate = ({ body, at }: NewRow, now: number) =>
  body.kind === "command" &&
  body.command.type === "message.send" &&
  body.command.how !== "auto" &&
  now - at >= NOW_MS

/** The command as it goes now: a late one waits for its turn. */
function lateBody(row: NewRow, now: number): OutboxBody {
  const { body } = row
  return isLate(row, now) &&
    body.kind === "command" &&
    body.command.type === "message.send"
    ? { ...body, command: { ...body.command, how: "auto" } }
    : body
}

/**
 * A new thread whose place moved starts at the new one: the owner read its name
 * in the refusal.
 */
function atPlace(command: QueuedCommand, { reason }: OutboxRow): QueuedCommand {
  return command.type === "thread.create" && reason?.branch !== undefined
    ? (movedCreate(command, reason.branch)?.command ?? command)
    : command
}

/** The reason in an error body: of a thread path, or of an automation path. */
function reasonOf(body: unknown): Refusal | null {
  if (typeof body !== "object" || body === null) return null
  const { error = body } = body as { error?: unknown }
  if (typeof error !== "object" || error === null) return null
  const { code, message } = error as { code?: unknown; message?: unknown }
  return typeof code === "string" && typeof message === "string"
    ? { code, message }
    : null
}
