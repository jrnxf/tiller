// The commands of the owner that wait on this device for a machine (no server
// spec 5.5). A command goes in the store before it goes to the machine, and
// leaves the store when the machine accepted it, when the owner removed it, or
// when its words are back in the field.
//
// - The store (`./outbox-store.ts`) has a database of its own. The saved copy
//   (`./store.ts`) can drop, trim or delete all that it holds, and no line of
//   it reaches this one. A browser with no database keeps the rows beside it.
//   No rule here asks which of the two has a row.
// - One effect: a command keeps its id, and the machine answers a repeated id
//   with its first answer. So a send with no answer goes again.
// - In order: the oldest command goes first, and the next one goes after its
//   answer.
// - A take back is true: it works only for a command that never left. A probe
//   goes before each send, so a machine that is off costs no command that.
// - Only the code `signin_required` says that the machine removed this device,
//   and ends the outbox. A proxy at the address can answer a plain 401: the
//   machine is then away, and each command waits.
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
import {
  alone,
  NAME,
  openOutboxStore,
  STEP_MS,
  STORE_MS,
  wait,
  type Edit,
} from "./outbox-store"

/** The header with the id of a change that is no command of a thread. */
export const CHANGE_KEY_HEADER = "Idempotency-Key"

/** A machine that is on answers a probe in this time. */
const PROBE_MS = 5000
/** An answer of the machine is as good as a probe for this long. */
const PROBED_MS = 5000
/** The most time of one send. Then it goes again, with the same id. */
const SEND_MS = 30_000
/** The caller of `send` hears "waiting" after this time. */
const WAIT_MS = 4000
/** A page that a browser froze holds the lock no longer than this. */
const LOCK_MS = PROBE_MS + SEND_MS + STORE_MS + 2 * STEP_MS
const RETRY_MS = 2000
const MOST_RETRY_MS = 30_000
/** So many answers of a machine that failed count as its answer. */
const MOST_FAILURES = 5
/** "Send now" says now. After this time, the message goes as any other. */
const NOW_MS = 10_000
/**
 * While the device cannot be read, older messages can be there, so nothing
 * goes for this long. A browser with no database must still send. It is under
 * `NOW_MS`: a "Send now" that waits for this still means now.
 */
const UNREAD_MS = 8000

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
  /** The place in the queue. */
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
   * What can have gone under this id before `body`: a late "Send now" waits
   * for its turn. The machine can know the id by this one.
   */
  first?: OutboxBody
  /** When the owner sent it. */
  at: number
  /**
   * The sends with no known result. 0: it never left this device, or the
   * machine said that it did nothing with it.
   */
  starts: number
  /**
   * All the sends, also those that the machine did not take. It never goes
   * down, so of two copies of a row, the one with more sends is the newer.
   * A row that an older page saved has none: `starts` counts for it.
   */
  sends?: number
  /** The answers of the machine that said that it failed on it. */
  failures: number
  state: "waiting" | "refused"
  reason: Refusal | null
  /** In a snapshot: no storage took it, so a reload of this page loses it. */
  unsaved?: true
  /**
   * In a snapshot: the database that has it gives no answer. Another page can
   * have changed it, so it goes only after a read.
   */
  unread?: true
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

/** The row is an old copy, so an act on it can undo what another page did. */
const cannotRead = () =>
  new Error("This browser cannot read this message now. Try again.")

/** This device keeps and sends nothing for the machine any more. */
export class CannotWait extends Error {
  readonly code = "cannot_wait"
  constructor() {
    super(
      "This device is not connected to the machine any more, so this did not go.",
    )
    this.name = "CannotWait"
  }
}

/**
 * A command went out past the outbox, and no answer came. A retry must use the
 * same id.
 */
export class NoAnswer extends Error {
  readonly code = "no_answer"
  constructor() {
    super("The machine did not answer. It may have got this. Try again.")
    this.name = "NoAnswer"
  }
}

export type OutboxSnapshot = {
  /** The commands that wait or were refused, the oldest first. */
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
   * machine removed this device.
   */
  send(body: OutboxBody, machine: string | null): Promise<OutboxAnswer>
  /** True: it never left this device, and now it never does. */
  takeBack(id: string): Promise<boolean>
  /** Sends a refused command again, as the last one. */
  retry(id: string): Promise<OutboxAnswer>
  /** Drops a refused command. False: it is not refused any more. */
  remove(id: string): Promise<boolean>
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

/** What one send came to. */
type Sent =
  | { kind: "accepted"; answer: unknown }
  | { kind: "refused"; reason: Refusal }
  /** The machine did not take it: it never had an effect. */
  | { kind: "not_taken" }
  /** It can have had its effect. `answered`: the machine said it failed. */
  | { kind: "unsure"; answered: Refusal | null }
  | { kind: "signed_out" }

const laneOf = (id: string, body: OutboxBody) =>
  body.kind === "command" ? body.command.thread : (body.change.automation ?? id)

const isMessage = (body: OutboxBody) =>
  body.kind === "command" && body.command.type === "message.send"

/** The storage of the window. A browser can refuse each access. */
const windowStorage: StoragePort = {
  get: (key) => globalThis.localStorage?.getItem(key) ?? null,
  set: (key, value) => globalThis.localStorage?.setItem(key, value),
}

export function openOutbox(options: OutboxOptions): Outbox {
  const { base, fetch, now = Date.now } = options
  const locks =
    options.locks === undefined
      ? ((globalThis.navigator as Navigator | undefined)?.locks ?? null)
      : options.locks
  const store = openOutboxStore({
    base,
    storage: options.storage === undefined ? windowStorage : options.storage,
    locks,
    now,
  })

  let snapshot: OutboxSnapshot = { rows: store.now(), ended: new Map() }
  /** This page sends nothing any more. */
  let closed = false
  let clearing: Promise<void> | null = null
  let started = false
  let running = false
  let again = false
  /** Since when no read worked. The snapshot can miss commands then. */
  let unreadSince: number | null = null
  let retryMs = RETRY_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The machine that answered last, and when. */
  let probed: { id: string; at: number } | null = null
  const listeners = new Set<() => void>()
  /**
   * Who waits for an answer. `hasText`: the caller of `send` has the text of a
   * command that is no message. The caller of `retry` has none.
   */
  type Caller = {
    tell: (answer: OutboxAnswer) => void
    hasText: boolean
    /** The store has the row. Until then, no look can say that it waits. */
    kept: boolean
  }
  const callers = new Map<string, Caller>()

  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME)
  ;(channel as { unref?: () => void } | null)?.unref?.()
  type News = {
    base: string
    /** What the database has now. */
    rows?: readonly OutboxRow[] | null
    ended?: [string, OutboxEnd]
    cleared?: true
  }
  channel?.addEventListener("message", (message: MessageEvent<News>) => {
    if (message.data.base !== base || closed) return
    if (message.data.cleared === true) {
      stop()
      void clear()
      options.onSignedOut?.()
      return
    }
    if (message.data.rows) store.hear(message.data.rows)
    // The page that sent this can end, or a browser can freeze it.
    void reload(message.data.ended).then(later, () => undefined)
  })

  const announce = (news: News) =>
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin
    channel?.postMessage(news)

  /** Shows the rows of now. */
  function show(ended?: [string, OutboxEnd]) {
    snapshot = {
      rows: store.now(),
      ended:
        ended === undefined
          ? snapshot.ended
          : new Map([...snapshot.ended, ended]),
    }
    for (const listener of listeners) listener()
  }

  async function read() {
    const since = unreadSince ?? now()
    unreadSince = (await store.read()) ? null : since
  }
  /** The rest of the time that nothing goes. A clock can go back. */
  const unreadMs = () =>
    unreadSince === null
      ? 0
      : Math.max(0, UNREAD_MS - Math.abs(now() - unreadSince))

  /** Reads the store, for the snapshot of this page. */
  async function reload(ended?: [string, OutboxEnd]) {
    await read()
    if (!closed) show(ended)
  }

  /** Shows the rows of now in each page. */
  function publish(ended?: [string, OutboxEnd]) {
    if (closed) return
    announce({ base, rows: store.told(), ...(ended && { ended }) })
    show(ended)
  }

  /**
   * Changes or drops one row. Null: it is gone, or `to` left it as it is.
   * `old`: `row` is an old copy.
   */
  async function change(
    id: string,
    to: (row: OutboxRow, old: boolean) => OutboxRow | "drop" | null,
    how?: { sure: boolean },
  ): Promise<OutboxRow | null> {
    const found: { row: OutboxRow | null } = { row: null }
    const done = await store.edit((rows, old): Edit[] | null => {
      const row = rows.find((one) => one.id === id)
      const next = row === undefined ? null : to(row, old.has(id))
      if (row === undefined || next === null) return null
      found.row = next === "drop" ? row : next
      return next === "drop" ? [{ row, gone: true }] : [{ row: next }]
    }, how)
    return done ? found.row : null
  }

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

  /** `post`, for a row whose body changed since its first send (`first`). */
  async function deliver(row: OutboxRow): Promise<Sent> {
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

  /**
   * Sends the oldest command that no other one holds back. `blocked`: its
   * lane waits, and the others go on. `away`: nothing goes now.
   */
  async function sendNext(
    held: ReadonlySet<string>,
  ): Promise<"none" | "went" | "away" | { blocked: string }> {
    await read()
    if (unreadMs() > 0) return "away"
    const first = store
      .now()
      .find(
        (row) =>
          row.state === "waiting" && row.unread !== true && !held.has(row.lane),
      )
    if (first === undefined || closed) return "none"
    const machine = await probe()
    if (machine === "signed_out") return signedOut()
    if (machine === "away" || closed) return "away"

    // From here on it can reach the machine, so the store says so first.
    const row = await change(first.id, (one, old) =>
      // Another page changed it, or can have: the next look finds out.
      one.state === "waiting" && !old ? startOf(one, machine, now()) : null,
    )
    if (row === null) return "went"
    publish()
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
        publish([row.id, "accepted"])
        return "went"
      }
      case "refused":
        await refuse(row, sent.reason)
        return "went"
      case "not_taken":
        await change(row.id, notTaken)
        publish()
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
    const caller = callers.get(row.id)
    // Nobody else tells it now that the command waits.
    callers.delete(row.id)
    const drop = caller?.hasText === true && !isMessage(row.body)
    await change(row.id, (one) =>
      drop ? "drop" : { ...one, state: "refused", reason, starts },
    )
    publish(drop ? [row.id, "removed"] : undefined)
    // The row is on the screen by then, so a Retry finds it.
    caller?.tell({ state: "refused", reason })
  }

  function signedOut(): "away" {
    void clear()
    options.onSignedOut?.()
    return "away"
  }

  async function pass() {
    const held = new Set<string>()
    for (;;) {
      const went = await alone(locks, `${NAME} ${base}`, LOCK_MS, () =>
        sendNext(held),
      ).catch(() => "away" as const)
      if (went === "none" || went === "away") return
      if (went === "went") retryMs = RETRY_MS
      else held.add(went.blocked)
    }
  }

  /**
   * Tries again after a time, while a command waits or can wait, or while a
   * row waits for the database.
   */
  function later() {
    if (!started || closed || running || timer !== null) return
    if (
      unreadSince === null &&
      !store.waits() &&
      !snapshot.rows.some((row) => row.state === "waiting")
    ) {
      return
    }
    timer = setTimeout(drain, Math.min(retryMs, unreadMs() || retryMs))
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
      if (store.waits()) await settle()
      else await reload()
      later()
    })()
  }

  /** Moves the rows beside the database into it, when it can write again. */
  async function settle() {
    await store.edit(() => []).catch(() => false)
    // A page that cannot read the database lost sight of them.
    if (!closed) announce({ base, rows: store.told() })
    await reload()
  }

  /**
   * Keeps a command with `keep`, starts a try, and gives what it came to. A
   * try of another call can take the command at once, so the caller counts
   * from before the write.
   */
  async function follow(
    id: string,
    keep: () => Promise<boolean>,
    hasText: boolean,
  ): Promise<OutboxAnswer> {
    const before = callers.get(id)
    const { promise, resolve } = Promise.withResolvers<OutboxAnswer>()
    const caller: Caller = {
      hasText,
      kept: false,
      tell(value) {
        before?.tell(value)
        resolve(value)
      },
    }
    callers.set(id, caller)
    void wait(WAIT_MS).then(() => tell(id, { state: "waiting" }))
    const kept = await keep()
    caller.kept = true
    if (kept) publish()
    // Another page has it, or this one ends.
    else tell(id, { state: "waiting" })
    drain()
    return promise
  }

  function stop() {
    closed = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    for (const id of callers.keys()) tell(id, { state: "waiting" })
  }

  function clear(): Promise<void> {
    clearing ??= empty()
    return clearing
  }

  async function empty() {
    // No send of this page follows, also when the device refuses the write.
    stop()
    const emptied = store.clear()
    show()
    await emptied
    announce({ base, cleared: true })
  }

  async function send(
    body: OutboxBody,
    machine: string | null,
  ): Promise<OutboxAnswer> {
    if (closed) throw new CannotWait()
    const id = body.kind === "command" ? body.command.id : crypto.randomUUID()
    const row: OutboxRow = {
      order: store.place(),
      base,
      machine,
      id,
      lane: laneOf(id, body),
      body,
      at: now(),
      starts: 0,
      sends: 0,
      failures: 0,
      state: "waiting",
      reason: null,
    }
    // Before the first wait: the caller empties the field now, and a reload
    // can come before the database has the row.
    store.hold(row)
    show()
    // An empty step moves it. When another page did that, it adds nothing.
    return follow(id, () => store.edit(() => []), true)
  }

  const ready = store.waits() ? settle() : reload()

  return {
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    ready,
    send,
    async takeBack(id) {
      const row = await change(
        id,
        (one, old) => {
          if (one.starts > 0 || one.state !== "waiting") return null
          if (old) throw cannotRead()
          return "drop"
        },
        { sure: true },
      )
      if (row !== null) publish([id, "taken_back"])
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
      return follow(
        next,
        () =>
          store.edit((rows, old) => {
            const row = rows.find((one) => one.id === id)
            // Another page sent it again, or dropped it.
            if (row?.state !== "refused") return null
            if (old.has(id)) throw cannotRead()
            const again = againOf(row, next, store.place(), now())
            return next === id
              ? [{ row: again }]
              : [{ row, gone: true }, { row: again }]
          }),
        false,
      )
    },
    async remove(id) {
      const row = await change(
        id,
        (one, old) => {
          if (one.state !== "refused") return null
          if (old) throw cannotRead()
          return "drop"
        },
        { sure: true },
      )
      if (row !== null) publish([id, "removed"])
      return row !== null
    },
    wake() {
      probed = null
      retryMs = RETRY_MS
      // The snapshot can miss a command, so the store decides.
      drain()
    },
    async take(from, machine) {
      await store.edit(
        (rows, old) =>
          rows
            .filter(
              (row) =>
                row.base === from &&
                !old.has(row.id) &&
                (row.machine === null || row.machine === machine),
            )
            // The same id and the same place in the queue.
            .map((row) => ({ row: { ...row, base, machine } })),
        { sure: true, from },
      )
      publish()
      later()
      // Some can still be at the old address, so the caller tries again.
      if (store.told() === null) throw cannotRead()
    },
    clear,
    close() {
      stop()
      channel?.close()
      store.close()
    },
  }
}

/**
 * The row as it goes to the machine that answers now, with one send more, or
 * refused. Each send starts here, so no way out misses a rule.
 */
function startOf(row: OutboxRow, machine: string, now: number): OutboxRow {
  const reason = heldBack(row, machine, now)
  if (reason !== null) return { ...row, state: "refused", reason }
  const body = row.starts === 0 ? lateBody(row, now) : row.body
  return {
    ...row,
    machine,
    starts: row.starts + 1,
    sends: (row.sends ?? row.starts) + 1,
    body,
    // A device that wrote nothing can have lost an earlier start.
    ...(body !== row.body && { first: row.first ?? row.body }),
  }
}

/** The row after a send that the machine did not take. */
const notTaken = (row: OutboxRow): OutboxRow => ({
  ...row,
  starts: Math.max(0, row.starts - 1),
})

/** A refused row as the owner sends it again, last and under the id `next`. */
function againOf(
  row: OutboxRow,
  next: string,
  order: number,
  now: number,
): OutboxRow {
  const { first, ...rest } = row
  // A late retry must not cut the turn that runs now.
  const body = lateBody(row, now)
  const was = first ?? (body === row.body ? undefined : row.body)
  return {
    ...rest,
    order,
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
function heldBack(row: OutboxRow, machine: string, now: number) {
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
const isLate = ({ body, at }: OutboxRow, now: number) =>
  body.kind === "command" &&
  body.command.type === "message.send" &&
  body.command.how !== "auto" &&
  now - at >= NOW_MS

/** The command as it goes now: a late one waits for its turn. */
function lateBody(row: OutboxRow, now: number): OutboxBody {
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
