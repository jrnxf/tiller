// The mailbox store of the hub (hub copy spec 5.8). A command for a runner
// waits in `mailbox_commands` until the runner takes it. The rows move only
// by `moveMailbox` of chat/protocol/mailbox.ts: each event loads the rows of
// its runner with a row lock, runs the pure function, and writes each change
// in the same transaction. An accepted command and one that its sender took
// back leave the table, as they leave the mailbox.

import {
  type Command,
  MAILBOX_REFUSAL,
  type Mailbox,
  type MailboxChange,
  type MailboxCommand,
  type MailboxEvent,
  moveMailbox,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"
import { and, asc, count, eq, inArray, or, sql, type SQL } from "drizzle-orm"

import { run, type Db, type Orm } from "./pool"
import { mailboxCommands } from "./schema"
import { inTransaction, ormOf } from "./transaction"

/**
 * A command that changed state, with its thread and the id of the device
 * that sent it. `device` is null for a command of the service.
 */
export type MailboxRowChange = MailboxChange & {
  thread: string
  device: string | null
}

/** What an event did to the mailbox. */
export type MailboxResult =
  | { kind: "moved"; changes: readonly MailboxRowChange[] }
  | { kind: "refused"; reason: Refusal }

type MailboxRow = typeof mailboxCommands.$inferSelect

/**
 * The options of one move.
 * - device: the id of the device that sent a stored command (sign-in spec).
 *   A command of the service has none (automations spec 5.4).
 * - guard: the event moves a held command only when it is of this runner
 *   and of this thread. A receipt names the runner of its line, and a take
 *   back the thread of its path. A command of another runner or thread is
 *   one that this event cannot see: a receipt changes nothing, and a take
 *   back gets `mailbox_unknown`.
 * - cap: a store is refused with `mailbox_full` when the runner holds this
 *   many commands already, waiting or sent. A refused command does not
 *   count: it waits only until its sender reads the refusal. A store also
 *   deletes the oldest refused commands of the runner past this many, so
 *   the refused rows stay bounded too.
 * - keepRefused: how many refused commands stay, when it is not `cap`.
 * - keepOfService: the owner takes the command back. A command of the service
 *   then stays, refused with `TAKEN_BACK`, so its sender can tell it from a
 *   command that the runner took. The sender removes it with a take back of
 *   its own (automations spec 5.4).
 * - lock: runs first in the transaction. A store locks the row of its runner
 *   here, so the stores of one runner run in line: the row locks of the
 *   commands do not stop two inserts, and each would count the rows before
 *   the other wrote. A refusal that it gives ends the move with no change:
 *   a store for a runner that the owner removed meanwhile (spec 5.9).
 */
export type MoveOptions = {
  device?: string
  guard?: { runner?: string; thread?: string }
  cap?: number
  keepRefused?: number
  keepOfService?: boolean
  lock?: (tx: Orm) => Promise<Refusal | null>
}

/** The reason of a command of the service that the owner took back. */
export const TAKEN_BACK: Refusal = {
  code: "mailbox_taken_back",
  message: "The owner took the message back.",
}

/** Moves the mailbox for one event, in one transaction. */
export async function moveMailboxRows(
  db: Db,
  event: MailboxEvent,
  options: MoveOptions = {},
): Promise<MailboxResult> {
  return inTransaction(db, (client) =>
    moveMailboxIn(ormOf(client), event, options),
  )
}

/**
 * Moves the mailbox for one event, in the transaction of `tx`, so a caller
 * can move it with its own writes: the removal of a runner refuses its
 * commands in the transaction that removes its credential (spec 5.9).
 */
export async function moveMailboxIn(
  tx: Orm,
  event: MailboxEvent,
  options: MoveOptions = {},
): Promise<MailboxResult> {
  const lockRefusal = (await options.lock?.(tx)) ?? null
  if (lockRefusal !== null) return { kind: "refused", reason: lockRefusal }
  const id = commandOf(event)
  const runner =
    event.type === "store" || event.type === "drop" || event.type === "remove"
      ? event.runner
      : await runnerOf(tx, id)
  const where = [
    ...(runner === null ? [] : [eq(mailboxCommands.runnerId, runner)]),
    ...(id === null ? [] : [eq(mailboxCommands.id, id)]),
  ]
  const locked = where.length === 0 ? [] : await lockRows(tx, or(...where))
  const { guard } = options
  const rows =
    guard === undefined
      ? locked
      : locked.filter(
          (row) =>
            row.id !== id ||
            ((guard.runner === undefined || row.runnerId === guard.runner) &&
              (guard.thread === undefined || row.threadId === guard.thread)),
        )
  const move = moveMailbox(rows.map(heldOf), event)
  if (move.kind === "refused") return move
  if (event.type === "take_back" && options.keepOfService === true) {
    const row = rows.find((one) => one.id === event.command)
    if (row?.deviceId === null) {
      // A repeat, as after a lost answer, finds it refused already.
      if (row.state === "refused") return { kind: "moved", changes: [] }
      await run(
        tx
          .update(mailboxCommands)
          .set({ state: "refused", reason: TAKEN_BACK })
          .where(eq(mailboxCommands.id, row.id)),
      )
      const { id: command, threadId: thread } = row
      return {
        kind: "moved",
        changes: [{ command, state: "taken_back", thread, device: null }],
      }
    }
  }
  if (event.type === "store" && options.cap !== undefined) {
    const keepRefused = options.keepRefused ?? options.cap
    // The rows come oldest first.
    const refused = rows.filter(
      (row) => row.runnerId === event.runner && row.state === "refused",
    )
    const old = refused
      .slice(0, Math.max(0, refused.length - keepRefused))
      .map((row) => row.id)
    if (old.length > 0) {
      await run(
        tx.delete(mailboxCommands).where(inArray(mailboxCommands.id, old)),
      )
    }
  }
  if (
    event.type === "store" &&
    options.cap !== undefined &&
    rows.filter(
      (row) => row.runnerId === event.runner && row.state !== "refused",
    ).length >= options.cap
  ) {
    return {
      kind: "refused",
      reason: {
        code: MAILBOX_FULL,
        message: `The mailbox holds ${options.cap} commands for this Mac already.`,
      },
    }
  }
  for (const change of move.changes) {
    const done = await write(tx, event, change, move.mailbox, options.device)
    if (!done) {
      return {
        kind: "refused",
        reason: {
          code: MAILBOX_REFUSAL.stored,
          message: "The mailbox holds this command already.",
        },
      }
    }
  }
  const senders = new Map(
    rows.map((row) => [row.id, { thread: row.threadId, device: row.deviceId }]),
  )
  if (event.type === "store") {
    senders.set(event.command.id, {
      thread: event.command.thread,
      device: options.device ?? null,
    })
  }
  return {
    kind: "moved",
    changes: move.changes.map((change) => ({
      ...change,
      thread: senders.get(change.command)?.thread ?? "",
      device: senders.get(change.command)?.device ?? null,
    })),
  }
}

/** The commands of a runner in the mailbox, in the order in which they came. */
export async function readMailbox(db: Db, runner: string): Promise<Mailbox> {
  const rows = await run(
    db.orm
      .select()
      .from(mailboxCommands)
      .where(eq(mailboxCommands.runnerId, runner))
      .orderBy(asc(mailboxCommands.position)),
  )
  return rows.map(heldOf)
}

/**
 * The commands of one thread in the mailbox of its runner, in the order in
 * which they came: waiting, sent and refused (hub copy spec 5.6). A command
 * moves with the thread when the thread changes its runner, so the read
 * takes the index of the runner.
 */
export async function readThreadMailbox(
  db: Db,
  runner: string,
  thread: string,
): Promise<Mailbox> {
  const rows = await run(
    db.orm
      .select()
      .from(mailboxCommands)
      .where(
        and(
          eq(mailboxCommands.runnerId, runner),
          eq(mailboxCommands.threadId, thread),
        ),
      )
      .orderBy(asc(mailboxCommands.position)),
  )
  return rows.map(heldOf)
}

/**
 * The commands that the lists count as waiting. The line of a reminder is
 * no message of the owner, and the owner cannot take it back.
 */
export const messageWaits = and(
  eq(mailboxCommands.state, "waiting"),
  sql`${mailboxCommands.command}->>'type' <> 'reminder.post'`,
)

/**
 * How many commands wait for each thread of `threads`, by thread. A thread
 * with none is not in the map. `threads` pairs each thread with its runner.
 */
export async function countWaiting(
  db: Db,
  threads: readonly { thread: string; runner: string }[],
): Promise<Map<string, number>> {
  if (threads.length === 0) return new Map()
  const runners = [...new Set(threads.map((item) => item.runner))]
  const rows = await run(
    db.orm
      .select({ thread: mailboxCommands.threadId, count: count() })
      .from(mailboxCommands)
      .where(
        and(
          inArray(mailboxCommands.runnerId, runners),
          inArray(
            mailboxCommands.threadId,
            threads.map((item) => item.thread),
          ),
          messageWaits,
        ),
      )
      .groupBy(mailboxCommands.threadId),
  )
  return new Map(rows.map((row) => [row.thread, Number(row.count)]))
}

/**
 * The refusal of a store when the runner holds `cap` commands already (hub
 * copy spec 5.8). `POST /v1/threads/:thread/commands` answers it with 429.
 */
export const MAILBOX_FULL = "mailbox_full"

/** A command that the mailbox holds, as the hub stored it. */
export type HeldRow = {
  /** The JSON of the command as the hub stored it, `from` too. */
  command: unknown
  thread: string
  runner: string
  state: string
  reason: Refusal | null
}

/** One command of the mailbox by its id, or null. */
export async function readHeldCommand(
  db: Pick<Db, "orm">,
  id: string,
): Promise<HeldRow | null> {
  const [row] = await run(
    db.orm
      .select({
        command: mailboxCommands.command,
        thread: mailboxCommands.threadId,
        runner: mailboxCommands.runnerId,
        state: mailboxCommands.state,
        reason: mailboxCommands.reason,
      })
      .from(mailboxCommands)
      .where(eq(mailboxCommands.id, id)),
  )
  if (row === undefined) return null
  return { ...row, reason: (row.reason as Refusal | null) ?? null }
}

/** A `thread.create` that the mailbox holds. */
export type HeldCreate = {
  command: Extract<Command, { type: "thread.create" }>
  runner: string
  /** When the hub stored it, in ms. */
  at: number
}

/**
 * The `thread.create` of `thread` that the mailbox holds, or null. A thread
 * that its runner has not made yet has no copy, so a second command of it
 * finds its runner here, and an app finds the thread.
 */
export async function readHeldCreate(
  db: Db,
  thread: string,
): Promise<HeldCreate | null> {
  const rows = await run(
    db.orm
      .select()
      .from(mailboxCommands)
      .where(eq(mailboxCommands.threadId, thread))
      .orderBy(asc(mailboxCommands.position)),
  )
  for (const { command, runner, at } of rows.map(heldOf)) {
    if (command.type === "thread.create") return { command, runner, at }
  }
  return null
}

/** Each runner with a command that the hub sent and that has no receipt. */
export async function readSentRunners(db: Db): Promise<string[]> {
  const rows = await run(
    db.orm
      .selectDistinct({ runner: mailboxCommands.runnerId })
      .from(mailboxCommands)
      .where(eq(mailboxCommands.state, "sent")),
  )
  return rows.map((row) => row.runner)
}

// Writes one change. False when a stored command lost a race with another
// store of the same id.
async function write(
  tx: Orm,
  event: MailboxEvent,
  change: MailboxChange,
  mailbox: Mailbox,
  device: string | undefined,
): Promise<boolean> {
  const where = eq(mailboxCommands.id, change.command)
  switch (change.state) {
    case "waiting": {
      if (event.type !== "store") {
        await run(
          tx
            .update(mailboxCommands)
            // `sent_at` stays: the runner can have the command.
            .set({ state: "waiting" })
            .where(where),
        )
        return true
      }
      const inserted = await run(
        tx
          .insert(mailboxCommands)
          .values({
            id: event.command.id,
            threadId: event.command.thread,
            runnerId: event.runner,
            command: event.command,
            state: "waiting",
            at: event.at,
            deviceId: device ?? null,
          })
          .onConflictDoNothing()
          .returning({ id: mailboxCommands.id }),
      )
      return inserted.length > 0
    }
    case "sent":
      await run(
        tx
          .update(mailboxCommands)
          .set({ state: "sent", sentAt: new Date() })
          .where(where),
      )
      return true
    case "refused": {
      const held = mailbox.find((h) => h.command.id === change.command)
      // A refused line of a reminder left the mailbox (`moveMailbox`).
      if (held === undefined) {
        await run(tx.delete(mailboxCommands).where(where))
        return true
      }
      if (held.state !== "refused") return true
      await run(
        tx
          .update(mailboxCommands)
          .set({ state: "refused", reason: held.reason })
          .where(where),
      )
      return true
    }
    case "accepted":
    case "taken_back":
      await run(tx.delete(mailboxCommands).where(where))
      return true
  }
}

function commandOf(event: MailboxEvent): string | null {
  switch (event.type) {
    case "store":
      return event.command.id
    case "send":
    case "take_back":
      return event.command
    case "receipt":
      return event.receipt.command
    case "drop":
    case "remove":
      return null
  }
}

async function runnerOf(tx: Orm, id: string | null): Promise<string | null> {
  if (id === null) return null
  const [row] = await run(
    tx
      .select({ runnerId: mailboxCommands.runnerId })
      .from(mailboxCommands)
      .where(eq(mailboxCommands.id, id)),
  )
  return row?.runnerId ?? null
}

async function lockRows(
  tx: Orm,
  where: SQL | undefined,
): Promise<MailboxRow[]> {
  return run(
    tx
      .select()
      .from(mailboxCommands)
      .where(where)
      .orderBy(asc(mailboxCommands.position))
      .for("update"),
  )
}

function heldOf(row: MailboxRow): MailboxCommand {
  const held = {
    command: row.command as Command,
    runner: row.runnerId,
    at: row.at,
  }
  switch (row.state) {
    case "sent":
      return { ...held, state: "sent" }
    case "refused":
      return { ...held, state: "refused", reason: row.reason as Refusal }
    default:
      return { ...held, state: "waiting" }
  }
}
