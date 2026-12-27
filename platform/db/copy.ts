// The copy store of the hub (hub copy spec 5.5 and 5.6). The hub keeps a
// copy of each thread of each runner, one row for each entry. It moves the
// copy only by the pure rules of chat/protocol/copy.ts, so it follows the log
// of the runner and never leads it (protocol rule 4). Each frame that changes
// a copy is one transaction, with a row lock on the copy: a write that fails
// half way leaves the copy as it was.
//
// 0082_thread_copies.sql has the tables. Each batch of entries sets the gap
// fields of its copy with `foldGaps` (platform/db/copy-reads.ts), the fold
// of the runner, so the hub list shows the facts of the Mac list.

import {
  COPY_REFUSAL,
  type Entry,
  followEntries,
  followIndex,
  type HubFrame,
  type IndexThread,
  lastSeq,
  type LineEntries,
  type LineState,
  type Log,
  namedFiles,
  type Refusal,
  type SessionInfo,
} from "@jrnxf/tiller/chat/protocol"
import {
  and,
  asc,
  between,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm"

import { entryOf, foldGaps } from "./copy-reads"
import { RUNNER_REMOVED } from "./hub-line"
import { moveMailboxIn } from "./mailbox"
import { run, type Db, type Orm } from "./pool"
import {
  accessCredentials,
  hubRunners,
  mailboxCommands,
  threadCopies,
  threadCopyPurged,
  threadEntries,
  threadFiles,
  threadSeen,
} from "./schema"
import { inTransaction, ormOf } from "./transaction"

/**
 * The largest value of a Postgres `integer` column. `thread_copies.seq`,
 * `thread_copies.state_seq`, `thread_entries.seq` and `thread_seen.seq` are
 * `integer`, and a line frame sets each one. The hub refuses a larger value
 * before the write: a write that fails would close the line with 1011 for
 * each thread of the runner.
 */
export const PG_INTEGER_MAX = 2_147_483_647

/** How long the row of a gone thread stays, so a list cursor can give `thread.gone`. */
export const GONE_KEEP_MS = 30 * 24 * 60 * 60 * 1000

/**
 * What a frame did to a copy.
 * - followed: the copy took the frame. `reply` holds the frames to send down
 *   the line. `dropped` says that the hub dropped the copy that it held and
 *   takes the log from 1.
 * - refused: the copy stays as it was. The hub logs the reason once.
 */
export type CopyResult =
  | {
      kind: "followed"
      reply: readonly HubFrame[]
      added: number
      dropped: boolean
    }
  | { kind: "refused"; reason: Refusal }

/**
 * What a `state` or a `gone` frame did to a copy. A `state` with a lower
 * `seq` than the one held is old, and the hub drops it. `no_list`: a `state`
 * kept a slash command list that the copy does not hold, so the copy stays as
 * it was, and the runner must send the state again with its list.
 */
export type CopyWrite =
  | { kind: "stored" }
  | { kind: "no_list" }
  | { kind: "old" }
  | { kind: "refused"; reason: Refusal }

type CopyRow = typeof threadCopies.$inferSelect

const notOwner: Refusal = {
  code: COPY_REFUSAL.notOwner,
  message: "The runner of this line does not own the thread.",
}

const seqTooLarge: Refusal = {
  code: COPY_REFUSAL.seqTooLarge,
  message: `A seq is larger than ${PG_INTEGER_MAX}.`,
}

const badTime: Refusal = {
  code: COPY_REFUSAL.badTime,
  message: `A time (the at of an entry or the since of a state) is not a whole number from ${Number.MIN_SAFE_INTEGER} to ${Number.MAX_SAFE_INTEGER}.`,
}

const badText: Refusal = {
  code: COPY_REFUSAL.badText,
  message: "The log id, or the turn or the type of an entry, holds U+0000.",
}

const nextChange = sql`nextval('thread_copy_changes')`

// Two writes can take their `change` in one order and commit in the other.
// Then a list reader whose cursor passed the later change never sees the
// earlier one. Each write takes this lock just before its `nextval`, and
// the lock ends with the transaction, so the writes commit in `change`
// order. A write takes it after the row locks that it needs, and waits for
// no other write once it holds it, so it cannot deadlock.
async function lockChanges(tx: Orm): Promise<void> {
  await run(
    tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${"thread_copies:change"}))`,
    ),
  )
}

/**
 * Follows an `index` item of the line of `runner`. A thread that the hub
 * does not know gets a copy with no entry, owned by the runner of its
 * summary. A log with another id, or one shorter than the copy, drops the
 * copy.
 */
export async function copyIndex(
  db: Db,
  runner: string,
  item: IndexThread,
): Promise<CopyResult> {
  // `log_id` is a text column, which refuses U+0000.
  if (item.log.includes("\u0000")) return { kind: "refused", reason: badText }
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, item.thread)
    const owner = row?.runnerId ?? item.summary.runner
    const live = row !== null && row.goneAt === null ? row : null
    const view = live === null ? null : await viewOf(tx, live, live.seq)
    const move = followIndex(view, item, { runner, owner })
    if (move.kind === "refused") return move
    const result = followedOf(move.reply, 0, move.dropped)
    if (row === null) {
      // The default of `change` takes the next value.
      await lockChanges(tx)
      const [inserted] = await run(
        tx
          .insert(threadCopies)
          .values({
            threadId: item.thread,
            runnerId: runner,
            logId: item.log,
            summary: item.summary,
          })
          .onConflictDoNothing()
          .returning({ threadId: threadCopies.threadId }),
      )
      if (inserted !== undefined) return result
      // Another line inserted the row after `lockCopy` read none. Its
      // insert committed before this one gave up, so this read sees it.
      // The line keeps the owner of the database, not the runner of this
      // line.
      const [won] = await run(
        tx
          .select({ runnerId: threadCopies.runnerId })
          .from(threadCopies)
          .where(eq(threadCopies.threadId, item.thread)),
      )
      return won?.runnerId === runner
        ? result
        : { kind: "refused", reason: notOwner }
    }
    const reset = move.dropped || live === null
    if (!reset && Bun.deepEquals(row.summary, item.summary)) return result
    if (reset) await dropLog(tx, item.thread)
    await lockChanges(tx)
    await run(
      tx
        .update(threadCopies)
        .set({
          summary: item.summary,
          change: nextChange,
          ...(reset
            ? {
                logId: item.log,
                seq: 0,
                state: null,
                stateSeq: 0,
                stateSince: null,
                gaps: null,
                goneAt: null,
              }
            : {}),
        })
        .where(eq(threadCopies.threadId, item.thread)),
    )
    return result
  })
}

/**
 * What `readUnchangedIndex` read: the result of each item that takes no
 * write, and each item whose thread has no row on the hub (`copyNewIndex`).
 */
export type IndexRead = {
  unchanged: Map<string, CopyResult>
  absent: IndexThread[]
}

// The thread ids of one read of `readUnchangedIndex`.
const INDEX_READ_CHUNK = 10_000

/**
 * The results of the items of an `index` frame of the line of `runner` that
 * take no write, from one read. A runner sends its index on each connect,
 * and most of its threads have not changed since the last line. A copy of
 * this runner that is not gone, with the same log id, no more entries than
 * the item and the same summary takes no write: `copyIndex` would only send
 * its `want` or `ack`. The map holds that result for each such thread. Each
 * other item must go through `copyIndex`, one transaction each, in the
 * order of the frame. A thread that the frame names twice is not in the
 * map, so its second item sees the write of the first. The read takes no
 * lock: only the runner that owns a copy writes it, and its line reads one
 * frame at a time.
 */
export async function readUnchangedIndex(
  db: Db,
  runner: string,
  items: readonly IndexThread[],
): Promise<IndexRead> {
  const count = new Map<string, number>()
  for (const item of items) {
    count.set(item.thread, (count.get(item.thread) ?? 0) + 1)
  }
  const once = [...count].filter(([, n]) => n === 1).map(([thread]) => thread)
  const results = new Map<string, CopyResult>()
  const absent: IndexThread[] = []
  if (once.length === 0) return { unchanged: results, absent }
  const rows = new Map<string, CopyRow>()
  // A query takes at most 65535 parameters.
  for (let at = 0; at < once.length; at += INDEX_READ_CHUNK) {
    const chunk = once.slice(at, at + INDEX_READ_CHUNK)
    const read = await run(
      db.orm
        .select()
        .from(threadCopies)
        .where(inArray(threadCopies.threadId, chunk)),
    )
    for (const row of read) rows.set(row.threadId, row)
  }
  for (const item of items) {
    const row = rows.get(item.thread)
    if (row === undefined) {
      if (count.get(item.thread) === 1) absent.push(item)
      continue
    }
    if (
      count.get(item.thread) !== 1 ||
      row.goneAt !== null ||
      row.runnerId !== runner ||
      row.logId !== item.log ||
      item.seq < row.seq ||
      !Bun.deepEquals(row.summary, item.summary)
    ) {
      continue
    }
    // The reply of `followIndex` for a copy with this log id and last seq.
    const reply: HubFrame =
      item.seq > row.seq
        ? { type: "want", thread: item.thread, seq: row.seq }
        : { type: "ack", thread: item.thread, log: row.logId, seq: row.seq }
    results.set(item.thread, followedOf([reply], 0, false))
  }
  return { unchanged: results, absent }
}

// The rows of one insert of `copyNewIndex`: 4 parameters each, far under
// the 65535 of a query.
const NEW_INDEX_CHUNK = 1_000

/**
 * Follows the `index` items of the line of `runner` whose thread has no row
 * on the hub, in one transaction: the first sync of a runner into a fresh or
 * reset hub, where `copyIndex` took one transaction for each thread. Each
 * result is the one that `copyIndex` gives. An item that is not in the map
 * (a log id with U+0000, or a row that another line inserted first) must go
 * through `copyIndex`. The caller names each thread once.
 */
export async function copyNewIndex(
  db: Db,
  runner: string,
  items: readonly IndexThread[],
): Promise<Map<string, CopyResult>> {
  const results = new Map<string, CopyResult>()
  const taken = new Map<string, CopyResult>()
  const rows: (typeof threadCopies.$inferInsert)[] = []
  for (const item of items) {
    if (item.log.includes("\u0000")) continue
    const move = followIndex(null, item, {
      runner,
      owner: item.summary.runner,
    })
    if (move.kind === "refused") {
      results.set(item.thread, { kind: "refused", reason: move.reason })
      continue
    }
    taken.set(item.thread, followedOf(move.reply, 0, move.dropped))
    rows.push({
      threadId: item.thread,
      runnerId: runner,
      logId: item.log,
      summary: item.summary,
    })
  }
  if (rows.length === 0) return results
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // The default of `change` takes the next value.
    await lockChanges(tx)
    for (let at = 0; at < rows.length; at += NEW_INDEX_CHUNK) {
      const inserted = await run(
        tx
          .insert(threadCopies)
          .values(rows.slice(at, at + NEW_INDEX_CHUNK))
          .onConflictDoNothing()
          .returning({ threadId: threadCopies.threadId }),
      )
      for (const { threadId } of inserted) {
        const result = taken.get(threadId)
        if (result !== undefined) results.set(threadId, result)
      }
    }
  })
  return results
}

/**
 * Follows an `entries` frame of the line of `runner`, in one transaction:
 * insert the entries, set `seq`, bump `change`. Then the hub sends the
 * reply. A frame for a thread with no copy, or a gone one, is refused: the
 * runner sends entries only after an `index`. A batch with a `seq` or an
 * `at` that its column cannot hold is refused too.
 */
export async function copyEntries(
  db: Db,
  runner: string,
  frame: LineEntries,
): Promise<CopyResult> {
  const [result] = await copyFrames(db, runner, [frame])
  if (
    result === undefined ||
    (result.kind !== "followed" && result.kind !== "refused")
  )
    throw new Error("copyFrames gave no result for an entries frame.")
  return result
}

/**
 * Stores a `state` frame of the line of `runner`. It replaces the state
 * held, unless its `seq` is lower than the `seq` of that state. A `seq`
 * or a `since` that the column cannot hold is refused.
 */
export async function copyState(
  db: Db,
  runner: string,
  frame: LineState,
): Promise<CopyWrite> {
  const [result] = await copyFrames(db, runner, [frame])
  if (result === undefined || result.kind === "followed") {
    throw new Error("copyFrames gave no result for a state frame.")
  }
  return result
}

/** A frame of a run that `copyFrames` follows. */
export type CopyFrame = LineEntries | LineState

/** What `copyFrames` did with one frame: a `CopyResult` for `entries`. */
export type CopyFrameResult = CopyResult | CopyWrite

// The entry rows of one insert of `copyFrames`: 7 parameters each, under
// the 65535 of a query.
const ENTRY_INSERT_CHUNK = 5_000

/**
 * Follows a run of `entries` and `state` frames of the line of `runner`, in
 * order, in one transaction: one row lock read, one insert of the entries,
 * and one write of each copy that changed. Each frame gives what it gave in
 * a transaction of its own (`copyEntries`, `copyState`). The hub reads the
 * frames of a line one after another, and a runner with many threads sends
 * an `entries` and a `state` frame for each, so the first sync into a fresh
 * hub took two transactions, each with a disk sync, for each thread. A
 * write that fails rolls back each frame of the run: the line closes, and
 * the runner sends them again after its next `index`.
 */
export async function copyFrames(
  db: Db,
  runner: string,
  frames: readonly CopyFrame[],
): Promise<CopyFrameResult[]> {
  const results: (CopyFrameResult | undefined)[] = frames.map((frame) => {
    const refusal =
      frame.type === "entries" ? refuseStore(frame) : refuseState(frame)
    return refusal === null ? undefined : { kind: "refused", reason: refusal }
  })
  const threads = new Set<string>()
  for (const [at, frame] of frames.entries()) {
    if (results[at] === undefined) threads.add(frame.thread)
  }
  if (threads.size === 0) return results.map(settled)
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const rows = await lockCopies(tx, [...threads])
    const changed = new Set<string>()
    // The inserts wait for the end of the run, or for a read of the
    // entries of their thread (`viewOf`, `foldGaps`).
    let entryRows: (typeof threadEntries.$inferInsert)[] = []
    let fileRows: (typeof threadFiles.$inferInsert)[] = []
    const held = new Set<string>()
    async function insert(): Promise<void> {
      for (let at = 0; at < entryRows.length; at += ENTRY_INSERT_CHUNK) {
        await run(
          tx
            .insert(threadEntries)
            .values(entryRows.slice(at, at + ENTRY_INSERT_CHUNK)),
        )
      }
      // The files that the new entries name, for the sweep of `hub_files`
      // (hub copy issue 10). The runner sends their bytes after the ack.
      if (fileRows.length > 0) {
        await run(tx.insert(threadFiles).values(fileRows).onConflictDoNothing())
      }
      entryRows = []
      fileRows = []
      held.clear()
    }
    for (const [at, frame] of frames.entries()) {
      if (results[at] !== undefined) continue
      const row = rows.get(frame.thread) ?? null
      if (frame.type === "state") {
        const write = followState(runner, row, frame)
        results[at] = write.result
        if (write.row !== null) {
          rows.set(frame.thread, write.row)
          changed.add(frame.thread)
        }
        continue
      }
      const live = row !== null && row.goneAt === null ? row : null
      const from = frame.entries[0]?.seq ?? live?.seq ?? 0
      const to = frame.entries.at(-1)?.seq ?? from
      if (held.has(frame.thread)) await insert()
      const view = live === null ? null : await viewOf(tx, live, from, to)
      const move = followEntries(view, frame, {
        runner,
        owner: live?.runnerId ?? null,
      })
      if (move.kind === "refused") {
        results[at] = { kind: "refused", reason: move.reason }
        continue
      }
      results[at] = followedOf(move.reply, move.added.length, move.dropped)
      if (live === null || move.copy === null) continue
      if (!move.dropped && move.added.length === 0) continue
      if (move.dropped) await dropLog(tx, frame.thread)
      const gaps = await foldGaps(db, tx, {
        thread: frame.thread,
        held: { log: live.logId, seq: live.seq },
        log: move.copy.id,
        added: move.added,
        dropped: move.dropped,
      })
      if (move.added.length > 0) {
        for (const entry of move.added) {
          entryRows.push(entryRow(frame.thread, entry))
        }
        for (const sha256 of namedFiles(move.added)) {
          fileRows.push({ threadId: frame.thread, sha256 })
        }
        held.add(frame.thread)
      }
      rows.set(frame.thread, {
        ...live,
        logId: move.copy.id,
        seq: lastSeq(move.copy),
        gaps,
        // The `seq` of a state belongs to the log that the hub dropped.
        ...(move.dropped ? { state: null, stateSeq: 0, stateSince: null } : {}),
      })
      changed.add(frame.thread)
    }
    await insert()
    if (changed.size > 0) {
      await lockChanges(tx)
      // Each row is locked and exists, so each one takes the update. The
      // insert names each column that is not null.
      await run(
        tx
          .insert(threadCopies)
          .values(
            [...changed].flatMap((thread) => {
              const row = rows.get(thread)
              return row === undefined ? [] : [{ ...row, change: nextChange }]
            }),
          )
          .onConflictDoUpdate({
            target: threadCopies.threadId,
            set: {
              logId: sql`excluded.log_id`,
              seq: sql`excluded.seq`,
              gaps: sql`excluded.gaps`,
              state: sql`excluded.state`,
              stateSeq: sql`excluded.state_seq`,
              stateSince: sql`excluded.state_since`,
              change: sql`excluded.change`,
            },
          }),
      )
    }
    return results.map(settled)
  })
}

function settled(result: CopyFrameResult | undefined): CopyFrameResult {
  if (result === undefined) throw new Error("A frame of the run has no result.")
  return result
}

// A `seq` or a `since` that its column cannot hold. The bigint column
// refuses a fraction or a number past it, and a throw closes the line for
// each thread of the runner.
function refuseState(frame: LineState): Refusal | null {
  if (frame.seq > PG_INTEGER_MAX) return seqTooLarge
  if (frame.since !== undefined && !Number.isSafeInteger(frame.since))
    return badTime
  return null
}

// The state to store: a frame with `commandsKept` takes the slash command
// list of the state held (protocol spec 5.3), so the hub stores no state
// without its list. Null when the copy holds no list to keep.
function wholeState(row: CopyRow, state: SessionInfo): SessionInfo | null {
  const { commandsKept, ...rest } = state
  if (commandsKept !== true || rest.commands !== undefined) return rest
  const commands = (row.state as SessionInfo | null)?.commands
  return commands === undefined ? null : { ...rest, commands }
}

// What a `state` frame does to the locked row of its copy: the result, and
// the row after it, or null when the row stays as it was.
function followState(
  runner: string,
  row: CopyRow | null,
  frame: LineState,
): { result: CopyWrite; row: CopyRow | null } {
  if (row === null || row.goneAt !== null || row.runnerId !== runner) {
    return { result: { kind: "refused", reason: notOwner }, row: null }
  }
  if (frame.seq < row.stateSeq) return { result: { kind: "old" }, row: null }
  const since = frame.since ?? null
  const state = wholeState(row, frame.state)
  if (state === null) return { result: { kind: "no_list" }, row: null }
  if (
    frame.seq === row.stateSeq &&
    since === row.stateSince &&
    Bun.deepEquals(row.state, state)
  ) {
    return { result: { kind: "stored" }, row: null }
  }
  return {
    result: { kind: "stored" },
    row: { ...row, state, stateSeq: frame.seq, stateSince: since },
  }
}

/**
 * Follows a `gone` frame of the line of `runner`: the owner deleted the
 * thread. The hub deletes its entries and keeps its row for
 * `GONE_KEEP_MS`, so a list cursor can still give `thread.gone`. The same
 * write removes each row that is gone for longer, and keeps the highest
 * `change` of those rows (`readPurgedChange`).
 */
export async function copyGone(
  db: Db,
  runner: string,
  thread: string,
  now: Date = new Date(),
): Promise<CopyWrite> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, thread)
    if (row === null || row.runnerId !== runner) {
      return { kind: "refused", reason: notOwner }
    }
    // Before the change lock: this delete takes the row locks of other
    // copies.
    await purgeGone(tx, now)
    if (row.goneAt === null) {
      await dropLog(tx, thread)
      await lockChanges(tx)
      await run(
        tx
          .update(threadCopies)
          .set({
            seq: 0,
            state: null,
            stateSeq: 0,
            stateSince: null,
            gaps: null,
            goneAt: now,
            change: nextChange,
          })
          .where(eq(threadCopies.threadId, thread)),
      )
    }
    return { kind: "stored" }
  })
}

/**
 * The removal of a runner from the hub (spec 5.9), in the transaction of
 * `tx` that removes its credential. It sets `removed_at` on the row of the
 * runner, refuses each waiting and sent command of the runner with
 * `runner_removed`, and bumps `change` of each live copy of the runner, so
 * the list streams send its rows again with the mark "Removed". The copy
 * stays readable. Gives each thread whose copy or mailbox changed, for the
 * wake of the streams, and each command that it refused, for the receipt
 * waits of the hub.
 */
export async function removeRunnerIn(
  tx: Orm,
  runner: string,
  at: Date,
): Promise<{ threads: string[]; refused: string[] }> {
  // The row lock first: a store of the mailbox of the runner holds it while
  // it checks the mark (`lockRunner`), so no store slips past the removal.
  await run(
    tx
      .update(hubRunners)
      .set({ removedAt: sql`coalesce(${hubRunners.removedAt}, ${at})` })
      .where(eq(hubRunners.id, runner)),
  )
  const moved = await moveMailboxIn(tx, {
    type: "remove",
    runner,
    reason: RUNNER_REMOVED,
  })
  const threads = new Set(
    moved.kind === "moved" ? moved.changes.map((change) => change.thread) : [],
  )
  for (const thread of await touchRunnerCopies(tx, runner)) threads.add(thread)
  const refused =
    moved.kind === "moved" ? moved.changes.map((change) => change.command) : []
  return { threads: [...threads], refused }
}

// Gives each live copy of a runner a new `change`, so the list streams send
// its summary again with the new owner, and returns their threads. The row
// of the runner is locked before.
async function touchRunnerCopies(tx: Orm, runner: string): Promise<string[]> {
  const live = and(
    eq(threadCopies.runnerId, runner),
    isNull(threadCopies.goneAt),
  )
  const copies = await run(
    tx
      .select({ threadId: threadCopies.threadId })
      .from(threadCopies)
      .where(live)
      .orderBy(asc(threadCopies.threadId))
      .for("update"),
  )
  if (copies.length > 0) {
    await lockChanges(tx)
    await run(tx.update(threadCopies).set({ change: nextChange }).where(live))
  }
  return copies.map((copy) => copy.threadId)
}

/**
 * Writes the row of a runner whose line the hub welcomed: its name and the
 * version of the line, opened and heard now. A runner that opened a line
 * before keeps its row and its last `machine` frame. A line of a runner that
 * paired again clears its removal mark, and its copy goes on from its `seq`
 * (spec 5.9). The mark stays while the runner has no credential: a removal
 * that commits after the check of the line and before this write keeps it.
 *
 * The row forgets the last `machine` frame, so Machines shows no numbers
 * of the line before until the runner sends a new frame. The row takes a
 * new `line_change` (`markLineChange`).
 *
 * Returns the threads whose summary changed: each live copy, when the line
 * cleared the mark. Else none.
 */
export async function openRunner(
  db: Db,
  runner: { id: string; name: string; version: number; features: string[] },
  at: Date,
): Promise<string[]> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [before] = await run(
      tx
        .select({ removedAt: hubRunners.removedAt })
        .from(hubRunners)
        .where(eq(hubRunners.id, runner.id))
        .for("update"),
    )
    const [after] = await run(
      tx
        .insert(hubRunners)
        .values({ ...runner, openedAt: at, heardAt: at })
        .onConflictDoUpdate({
          target: hubRunners.id,
          set: {
            name: runner.name,
            version: runner.version,
            features: runner.features,
            openedAt: at,
            heardAt: at,
            machine: null,
            removedAt: sql`case when exists (${tx
              .select({ id: accessCredentials.id })
              .from(accessCredentials)
              .where(
                and(
                  eq(accessCredentials.runnerId, runner.id),
                  eq(accessCredentials.kind, "runner"),
                ),
              )}) then null else ${hubRunners.removedAt} end`,
          },
        })
        .returning({ removedAt: hubRunners.removedAt }),
    )
    const cleared =
      before !== undefined &&
      before.removedAt !== null &&
      after !== undefined &&
      after.removedAt === null
    const changed = cleared ? await touchRunnerCopies(tx, runner.id) : []
    await markLineChangeIn(tx, runner.id)
    return changed
  })
}

/**
 * Gives the row of a runner whose line closed a new `line_change`. A list
 * stream that comes back with a cursor below it sends each copy of the
 * runner again, with the new `owner.open` (hub copy issue 13). It writes
 * one row, never the copies.
 */
export async function markLineChange(db: Db, runner: string): Promise<void> {
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // The row lock before the change lock, as each write takes them.
    await run(
      tx
        .select({ id: hubRunners.id })
        .from(hubRunners)
        .where(eq(hubRunners.id, runner))
        .for("no key update"),
    )
    await markLineChangeIn(tx, runner)
  })
}

// The lock orders the commits by `change`, as for a copy: a reader that
// passed a value has seen each smaller one. The caller holds the row lock.
async function markLineChangeIn(tx: Orm, runner: string): Promise<void> {
  await lockChanges(tx)
  await run(
    tx
      .update(hubRunners)
      .set({ lineChange: nextChange })
      .where(eq(hubRunners.id, runner)),
  )
}

/**
 * What `deleteRunnerCopy` did. `threads` holds each thread whose copy or
 * mailbox the delete changed, for the wake of the streams.
 */
export type CopyDelete =
  | { kind: "deleted"; threads: string[] }
  | { kind: "unknown" }
  | { kind: "not_removed" }

/**
 * Deletes the copy of a removed runner (spec 5.9): the owner's "Delete its
 * threads from the hub". Each live copy of the runner goes as a `gone` frame
 * would take it: its entries go, and its row stays `GONE_KEEP_MS` so a list
 * cursor gives `thread.gone`. The refused commands of the runner go too. A
 * runner that is not removed, or that paired again and has a credential,
 * keeps its copy: `not_removed`. A runner that never opened a line is
 * `unknown`. A new line of the runner later takes each log from 1.
 */
export async function deleteRunnerCopy(
  db: Db,
  runner: string,
  now: Date = new Date(),
): Promise<CopyDelete> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // The lock of a redeem for this runner, first: a new pairing then waits
    // for the delete, or the delete sees its credential.
    await run(
      tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${"access_runner:" + runner}, 0))`,
      ),
    )
    const [row] = await run(
      tx
        .select({ removedAt: hubRunners.removedAt })
        .from(hubRunners)
        .where(eq(hubRunners.id, runner))
        .for("update"),
    )
    if (row === undefined) return { kind: "unknown" }
    const [paired] = await run(
      tx
        .select({ id: accessCredentials.id })
        .from(accessCredentials)
        .where(
          and(
            eq(accessCredentials.runnerId, runner),
            eq(accessCredentials.kind, "runner"),
          ),
        ),
    )
    if (row.removedAt === null || paired !== undefined) {
      return { kind: "not_removed" }
    }
    const live = and(
      eq(threadCopies.runnerId, runner),
      isNull(threadCopies.goneAt),
    )
    const copies = await run(
      tx
        .select({ threadId: threadCopies.threadId })
        .from(threadCopies)
        .where(live)
        .orderBy(asc(threadCopies.threadId))
        .for("update"),
    )
    // The thread of each deleted command wakes too: its mailbox changed,
    // also when its copy is gone already.
    const commands = await run(
      tx
        .delete(mailboxCommands)
        .where(eq(mailboxCommands.runnerId, runner))
        .returning({ threadId: mailboxCommands.threadId }),
    )
    // Before the change lock: this delete takes the row locks of other
    // copies.
    await purgeGone(tx, now)
    const threads = copies.map((copy) => copy.threadId)
    const woken = [
      ...new Set([...threads, ...commands.map((row) => row.threadId)]),
    ]
    if (threads.length === 0) return { kind: "deleted", threads: woken }
    await run(
      tx.delete(threadEntries).where(inArray(threadEntries.threadId, threads)),
    )
    await run(
      tx.delete(threadFiles).where(inArray(threadFiles.threadId, threads)),
    )
    await run(
      tx.delete(threadSeen).where(inArray(threadSeen.threadId, threads)),
    )
    await lockChanges(tx)
    await run(
      tx
        .update(threadCopies)
        .set({
          seq: 0,
          state: null,
          stateSeq: 0,
          stateSince: null,
          gaps: null,
          goneAt: now,
          change: nextChange,
        })
        .where(live),
    )
    return { kind: "deleted", threads: woken }
  })
}

/**
 * The highest `change` of a gone row that the hub removed, or 0. A list
 * reader whose cursor is lower may have missed the `thread.gone` of that
 * row, so it gets `reset` (hub copy spec 5.5). Read the rows after the
 * cursor first, then this value. A purge that commits between the two reads
 * removed a row that the first read may not show, but the second read shows
 * its `change`, so the reader gets `reset`. In the other order, the reader
 * reads the old value, then misses the row, and never sees the change.
 */
export async function readPurgedChange(orm: Orm): Promise<number> {
  const [row] = await run(
    orm.select({ change: threadCopyPurged.change }).from(threadCopyPurged),
  )
  return row?.change ?? 0
}

// Removes each row that is gone for longer than `GONE_KEEP_MS`, and raises
// the highest removed `change` in the same transaction. The rows are picked
// with SKIP LOCKED: two `gone` frames at once each remove the rows that the
// other does not hold, so they never wait on each other in a cycle. A row
// that one skips stays for the next purge.
async function purgeGone(tx: Orm, now: Date): Promise<void> {
  const old = and(
    isNotNull(threadCopies.goneAt),
    lt(threadCopies.goneAt, new Date(now.getTime() - GONE_KEEP_MS)),
  )
  const picked = tx
    .select({ threadId: threadCopies.threadId })
    .from(threadCopies)
    .where(old)
    .for("update", { skipLocked: true })
  const removed = await run(
    tx
      .delete(threadCopies)
      .where(and(old, inArray(threadCopies.threadId, picked)))
      .returning({ change: threadCopies.change }),
  )
  if (removed.length === 0) return
  const highest = Math.max(...removed.map((row) => row.change))
  await run(
    tx
      .update(threadCopyPurged)
      .set({ change: sql`greatest(${threadCopyPurged.change}, ${highest})` }),
  )
}

/** The copy of a thread with each of its entries, or null when the hub holds none. */
export async function readCopy(db: Db, thread: string): Promise<Log | null> {
  const [row] = await run(
    db.orm
      .select({ logId: threadCopies.logId, goneAt: threadCopies.goneAt })
      .from(threadCopies)
      .where(eq(threadCopies.threadId, thread)),
  )
  if (row === undefined || row.goneAt !== null) return null
  const rows = await run(
    db.orm
      .select()
      .from(threadEntries)
      .where(eq(threadEntries.threadId, thread))
      .orderBy(asc(threadEntries.seq)),
  )
  return { id: row.logId, entries: rows.map(entryOf) }
}

/**
 * Raises the seen mark of the hub for a thread to `seq`, for a write of a
 * client of the hub (the phone). The larger mark wins, and a `seq` past the
 * last entry of the copy is lowered to it. A mark that grows bumps
 * `change`, so the list stream sends the summary again (protocol spec
 * 5.16). Gives the mark that the hub holds after, and whether this write
 * raised it, or null when the hub holds no copy of the thread. Of two
 * writes at once, only one raises the mark.
 *
 * A `seen` frame or an `index` mark of the runner must not come here: the
 * copy can lag the log, so it goes through `takeRunnerSeen` with no limit
 * by the copy.
 */
export async function raiseSeen(
  db: Db,
  thread: string,
  seq: number,
): Promise<SeenStore | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, thread)
    if (row === null || row.goneAt !== null) return null
    return storeSeen(tx, thread, Math.min(seq, row.seq), row)
  })
}

/** The mark that the hub holds after a write, and whether the write raised it. */
export type SeenStore = { seq: number; raised: boolean }

const seenTooLarge: Refusal = {
  code: COPY_REFUSAL.seenTooLarge,
  message: `A seen mark is larger than ${PG_INTEGER_MAX}.`,
}

/**
 * What a seen mark of the runner did.
 * - held: the mark that the hub holds after.
 * - refused: the mark stays as it was. The hub logs the reason once.
 */
export type SeenTake =
  | { kind: "held"; seq: number }
  | { kind: "refused"; reason: Refusal }

/**
 * Takes a seen mark from the line of `runner`: a `seen` frame, or the
 * `seenSeq` of an `index`. The runner limited it by its log already, and the
 * copy can lag that log, so the hub keeps it with no limit by the copy
 * (protocol spec 5.16). The larger mark wins. A mark that the column cannot
 * hold, a gone thread, and a copy of another runner are refused. A thread
 * with no copy takes the mark.
 */
export async function takeRunnerSeen(
  db: Db,
  runner: string,
  thread: string,
  seq: number,
): Promise<SeenTake> {
  if (seq > PG_INTEGER_MAX) return { kind: "refused", reason: seenTooLarge }
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, thread)
    if (row !== null && (row.goneAt !== null || row.runnerId !== runner)) {
      return { kind: "refused", reason: notOwner }
    }
    const { seq: held } = await storeSeen(tx, thread, seq, row)
    return { kind: "held", seq: held }
  })
}

/**
 * `takeRunnerSeen` for the marks of an `index`, in one transaction: one row
 * lock read, one write of the marks, and one bump of `change` for the
 * copies whose mark grew. Each result is the one that `takeRunnerSeen`
 * gives. The caller names each thread once.
 */
export async function takeRunnerSeens(
  db: Db,
  runner: string,
  marks: readonly { thread: string; seq: number }[],
): Promise<Map<string, SeenTake>> {
  const results = new Map<string, SeenTake>()
  const valid = marks.filter((mark) => {
    if (mark.seq <= PG_INTEGER_MAX) return true
    results.set(mark.thread, { kind: "refused", reason: seenTooLarge })
    return false
  })
  if (valid.length === 0) return results
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const rows = await lockCopies(
      tx,
      valid.map((mark) => mark.thread),
    )
    const taken = valid.filter((mark) => {
      const row = rows.get(mark.thread)
      if (row === undefined || (row.goneAt === null && row.runnerId === runner))
        return true
      results.set(mark.thread, { kind: "refused", reason: notOwner })
      return false
    })
    if (taken.length === 0) return
    const raised = await run(
      tx
        .insert(threadSeen)
        .values(taken.map((mark) => ({ threadId: mark.thread, seq: mark.seq })))
        .onConflictDoUpdate({
          target: threadSeen.threadId,
          set: { seq: sql`excluded.seq` },
          setWhere: lt(threadSeen.seq, sql`excluded.seq`),
        })
        .returning({ thread: threadSeen.threadId, seq: threadSeen.seq }),
    )
    for (const { thread, seq } of raised) {
      results.set(thread, { kind: "held", seq })
    }
    const kept = taken.filter((mark) => !results.has(mark.thread))
    if (kept.length > 0) {
      const held = await run(
        tx
          .select({ thread: threadSeen.threadId, seq: threadSeen.seq })
          .from(threadSeen)
          .where(
            inArray(
              threadSeen.threadId,
              kept.map((mark) => mark.thread),
            ),
          ),
      )
      const seqs = new Map(held.map((row) => [row.thread, row.seq]))
      for (const mark of kept) {
        results.set(mark.thread, {
          kind: "held",
          seq: seqs.get(mark.thread) ?? mark.seq,
        })
      }
    }
    // A mark that grows bumps `change` of the copy, when there is one.
    const bump = raised
      .map((one) => one.thread)
      .filter((thread) => rows.has(thread))
    if (bump.length > 0) {
      await lockChanges(tx)
      await run(
        tx
          .update(threadCopies)
          .set({ change: nextChange })
          .where(inArray(threadCopies.threadId, bump)),
      )
    }
  })
  return results
}

// Keeps the larger of the stored mark and `mark`, and gives the mark after
// and whether this write raised it. A mark that grows bumps `change` of the
// copy, when there is one.
async function storeSeen(
  tx: Orm,
  thread: string,
  mark: number,
  row: CopyRow | null,
): Promise<SeenStore> {
  const [raised] = await run(
    tx
      .insert(threadSeen)
      .values({ threadId: thread, seq: mark })
      .onConflictDoUpdate({
        target: threadSeen.threadId,
        set: { seq: mark },
        setWhere: lt(threadSeen.seq, mark),
      })
      .returning({ seq: threadSeen.seq }),
  )
  if (raised === undefined) {
    const [held] = await run(
      tx
        .select({ seq: threadSeen.seq })
        .from(threadSeen)
        .where(eq(threadSeen.threadId, thread)),
    )
    return { seq: held?.seq ?? mark, raised: false }
  }
  if (row !== null) {
    await lockChanges(tx)
    await run(
      tx
        .update(threadCopies)
        .set({ change: nextChange })
        .where(eq(threadCopies.threadId, thread)),
    )
  }
  return { seq: raised.seq, raised: true }
}

async function lockCopy(tx: Orm, thread: string): Promise<CopyRow | null> {
  const [row] = await run(
    tx
      .select()
      .from(threadCopies)
      .where(eq(threadCopies.threadId, thread))
      .for("update"),
  )
  return row ?? null
}

// Locks the copy rows of `threads`, in the order of their ids, so two runs
// that share a thread wait for each other and never deadlock.
async function lockCopies(
  tx: Orm,
  threads: readonly string[],
): Promise<Map<string, CopyRow>> {
  const rows = await run(
    tx
      .select()
      .from(threadCopies)
      .where(inArray(threadCopies.threadId, [...threads]))
      .orderBy(asc(threadCopies.threadId))
      .for("update"),
  )
  return new Map(rows.map((row) => [row.threadId, row]))
}

// The pure rules read the last entry of a copy (`lastSeq`) and the entries
// that a batch repeats, at the index `seq - 1`. A copy can hold many
// entries, so the view loads only the entries from `from` to `to`, and the
// last one. The other places of the array are holes, which the rules never
// read.
async function viewOf(
  tx: Orm,
  row: CopyRow,
  from: number,
  to: number = from,
): Promise<Log> {
  const entries: Entry[] = []
  if (row.seq === 0) return { id: row.logId, entries }
  const low = Math.min(Math.max(from, 1), row.seq)
  const high = Math.min(Math.max(to, low), row.seq)
  const rows = await run(
    tx
      .select()
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, row.threadId),
          or(
            between(threadEntries.seq, low, high),
            eq(threadEntries.seq, row.seq),
          ),
        ),
      ),
  )
  entries.length = row.seq
  for (const entry of rows) entries[entry.seq - 1] = entryOf(entry)
  return { id: row.logId, entries }
}

// A reset or a gone: the entries, the files that they name and the seen mark
// belong to the old log.
async function dropLog(tx: Orm, thread: string): Promise<void> {
  await run(tx.delete(threadEntries).where(eq(threadEntries.threadId, thread)))
  await run(tx.delete(threadFiles).where(eq(threadFiles.threadId, thread)))
  await run(tx.delete(threadSeen).where(eq(threadSeen.threadId, thread)))
}

// Refuses the whole batch, so the copy of the thread stays as it was and
// the line stays open. `thread_entries.at` is a bigint column, which takes
// a whole number only. The hub keeps an `at` as it came, so it refuses one
// that it would have to round: the next batch that repeats the entry would
// then differ from the copy and drop it (`followEntries`). A text column
// refuses U+0000, and the throw would close the line for each thread. The
// event itself is a json column, which keeps it as the escape `\u0000`.
function refuseStore(frame: LineEntries): Refusal | null {
  if (frame.log.includes("\u0000")) return badText
  for (const entry of frame.entries) {
    if (entry.seq > PG_INTEGER_MAX) return seqTooLarge
    if (!Number.isSafeInteger(entry.at)) return badTime
    if (entry.turn?.includes("\u0000") || entry.event.type.includes("\u0000"))
      return badText
  }
  return null
}

function followedOf(
  reply: readonly HubFrame[],
  added: number,
  dropped: boolean,
): CopyResult {
  return { kind: "followed", reply, added, dropped }
}

function entryRow(
  thread: string,
  entry: Entry,
): typeof threadEntries.$inferInsert {
  const { seq, at, turn, event, ...extra } = entry
  // `at` is a bigint column, and the store keeps it as it came. The runner
  // writes `Date.now()`. `refuseStore` refused a batch with an `at` that is
  // not a safe integer, so the insert takes each one.
  return {
    threadId: thread,
    seq,
    at,
    turn: turn ?? null,
    type: event.type,
    event,
    extra: Object.keys(extra).length > 0 ? extra : null,
  }
}
