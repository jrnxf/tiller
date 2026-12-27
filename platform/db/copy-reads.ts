// The reads of the hub copy for the copy routes (hub copy spec 5.7), and the
// fold of its gap fields (spec 5.6). platform/db/copy.ts writes the copy.
// Each read is one query of one index, and each one that can grow with a
// log reads a bounded page.

import {
  emptySummaryFold,
  type Entry,
  NO_SUMMARY_FACTS,
  summaryFacts,
  type SummaryFacts,
  type SummaryFold,
} from "@jrnxf/tiller/chat/protocol"
import {
  and,
  asc,
  between,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm"

import { runnerRemoved } from "./hub-line"
import { run, type Db, type Orm } from "./pool"
import { hubRunners, threadCopies, threadEntries, threadSeen } from "./schema"

export type CopyRow = typeof threadCopies.$inferSelect

/** A copy with what the routes add to it: the runner and the seen mark. */
export type CopyListRow = {
  copy: CopyRow
  /** The name of the runner, as its `hello` gave it. Null: no runner row. */
  runnerName: string | null
  /** When the hub last heard from the runner. Null: no runner row. */
  heardAt: Date | null
  /** When the last line of the runner opened. Null: no runner row. */
  openedAt: Date | null
  /** The owner removed the runner, and it has not paired again (spec 5.9). */
  removed: boolean | null
  /** The seen mark of the hub. Null: the hub holds none. */
  seen: number | null
}

// The copies that match `where`, with their runner and their seen mark.
async function readRows(
  orm: Orm,
  where: SQL | undefined,
  order: SQL[],
  limit: number,
): Promise<CopyListRow[]> {
  return run(
    orm
      .select({
        copy: threadCopies,
        runnerName: hubRunners.name,
        heardAt: hubRunners.heardAt,
        openedAt: hubRunners.openedAt,
        removed: runnerRemoved,
        seen: threadSeen.seq,
      })
      .from(threadCopies)
      .leftJoin(hubRunners, eq(hubRunners.id, threadCopies.runnerId))
      .leftJoin(threadSeen, eq(threadSeen.threadId, threadCopies.threadId))
      .where(where)
      .orderBy(...order)
      .limit(limit),
  )
}

/** The copy of one thread, gone or not, or null when the hub holds none. */
export async function readCopyRow(
  db: Pick<Db, "orm">,
  thread: string,
): Promise<CopyListRow | null> {
  const [row] = await readRows(db.orm, eq(threadCopies.threadId, thread), [], 1)
  return row ?? null
}

/** Where a page of `GET /v1/threads` goes on: after this thread. */
export type ListKey = { lastAt: number | null; thread: string }

// The `lastAt` of the summary. The line checks the summary of an `index`
// with its schema, so the value is a number or null.
const lastAtOf = sql<
  number | null
>`(${threadCopies.summary}->>'lastAt')::double precision`

/**
 * A page of the copies that are not gone, newest `lastAt` first and a copy
 * with no entry last, with the archived ones or without them. `after` is
 * the key of the last copy of the page before.
 */
export async function readCopyPage(
  db: Db,
  options: { archived: boolean; after: ListKey | null; limit: number },
): Promise<CopyListRow[]> {
  const archived = sql`coalesce((${threadCopies.summary}->>'archived')::boolean, false)`
  return readRows(
    db.orm,
    and(
      isNull(threadCopies.goneAt),
      eq(archived, options.archived),
      options.after === null ? undefined : afterKey(options.after),
    ),
    [sql`${lastAtOf} DESC NULLS LAST`, asc(threadCopies.threadId)],
    options.limit,
  )
}

function afterKey(key: ListKey): SQL | undefined {
  const sameAt =
    key.lastAt === null ? isNull(lastAtOf) : eq(lastAtOf, key.lastAt)
  const later = and(sameAt, gt(threadCopies.threadId, key.thread))
  if (key.lastAt === null) return later
  return or(lt(lastAtOf, key.lastAt), isNull(lastAtOf), later)
}

/**
 * The repository that the place of a copy names. Null for a thread with no
 * folder, and for a folder that its runner sent with no name.
 */
export const copyRepository = sql<
  string | null
>`${threadCopies.summary}#>>'{place,repository}'`

/** The copies whose `change` is after `after`, gone ones too, in `change` order. */
export async function readCopyChanges(
  db: Db,
  after: number,
  limit: number,
): Promise<CopyListRow[]> {
  return readRows(
    db.orm,
    gt(threadCopies.change, after),
    [asc(threadCopies.change)],
    limit,
  )
}

/**
 * A page of the live copies of these runners whose `change` is at most
 * `upTo`, in thread order, after the thread `after`. A list stream sends
 * them again when the line of their runner opens or closes (issue 13).
 */
export async function readRunnerCopies(
  db: Db,
  options: {
    runners: readonly string[]
    upTo: number
    after: string | null
    limit: number
  },
): Promise<CopyListRow[]> {
  if (options.runners.length === 0) return []
  return readRows(
    db.orm,
    and(
      isNull(threadCopies.goneAt),
      inArray(threadCopies.runnerId, [...options.runners]),
      lte(threadCopies.change, options.upTo),
      options.after === null
        ? undefined
        : gt(threadCopies.threadId, options.after),
    ),
    [asc(threadCopies.threadId)],
    options.limit,
  )
}

/** The highest `change` of a copy that the hub holds, or 0 for none. */
export async function readLastChange(db: Db): Promise<number> {
  const [row] = await run(
    db.orm.select({ change: max(threadCopies.change) }).from(threadCopies),
  )
  return row?.change == null ? 0 : Number(row.change)
}

/** The last entry of a copy: its `seq` and its `at`, or null for none. */
export async function readLastEntry(
  db: Db,
  thread: string,
  seq: number,
): Promise<{ seq: number; at: number } | null> {
  if (seq < 1) return null
  const [row] = await run(
    db.orm
      .select({ seq: threadEntries.seq, at: threadEntries.at })
      .from(threadEntries)
      .where(
        and(eq(threadEntries.threadId, thread), eq(threadEntries.seq, seq)),
      ),
  )
  return row ?? null
}

/** The most entries of one page of a stream. */
const PAGE_ROWS = 200

/** A page of a stream stops after the entry that passes these bytes. */
const PAGE_BYTES = 1_000_000

/**
 * The entries of a copy from `from` to `to`, in `seq` order: a page of at
 * most 200 entries, which stops after the entry that passes 1,000,000 bytes
 * of event JSON. A page holds at least one entry when the range holds one.
 */
export async function readEntryPage(
  db: Db,
  thread: string,
  from: number,
  to: number,
): Promise<Entry[]> {
  if (from > to) return []
  const range = and(
    eq(threadEntries.threadId, thread),
    between(threadEntries.seq, from, to),
  )
  // The sizes first, with no event: a page of large entries reads only
  // what it sends.
  const sizes = await run(
    db.orm
      .select({
        seq: threadEntries.seq,
        bytes: sql<number>`sum(octet_length(${threadEntries.event}::text)) over (order by ${threadEntries.seq})`,
      })
      .from(threadEntries)
      .where(range)
      .orderBy(asc(threadEntries.seq))
      .limit(PAGE_ROWS),
  )
  const first = sizes[0]
  if (first === undefined) return []
  let last = first.seq
  for (const size of sizes) {
    last = size.seq
    if (Number(size.bytes) > PAGE_BYTES) break
  }
  return readEntries(db.orm, thread, from, last)
}

/** Each entry of a copy from `from` to `to`, in `seq` order. */
export async function readEntryRange(
  db: Db,
  thread: string,
  from: number,
  to: number,
): Promise<Entry[]> {
  if (from > to) return []
  return readEntries(db.orm, thread, from, to)
}

async function readEntries(
  orm: Orm,
  thread: string,
  from: number,
  to: number,
): Promise<Entry[]> {
  const rows = await run(
    orm
      .select()
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          between(threadEntries.seq, from, to),
        ),
      )
      .orderBy(asc(threadEntries.seq)),
  )
  return rows.map(entryOf)
}

/** The bytes of the event JSON of the entries of a copy from `from` to `to`. */
export async function readRangeBytes(
  db: Db,
  thread: string,
  from: number,
  to: number,
): Promise<number> {
  if (from > to) return 0
  const [row] = await run(
    db.orm
      .select({
        bytes: sql<number>`coalesce(sum(octet_length(${threadEntries.event}::text)), 0)`,
      })
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          between(threadEntries.seq, from, to),
        ),
      ),
  )
  return Number(row?.bytes ?? 0)
}

/**
 * The last turn starts of a copy before `before` (the first entry of each
 * `turn` id), at most `last` of them in `seq` order, and the count of the
 * turn starts before `before` that are older than them. It reads the
 * index `thread_entries_turn`, one row for each turn.
 */
export async function readTurnStarts(
  db: Db,
  thread: string,
  before: number,
  last: number,
): Promise<{ starts: number[]; earlier: number }> {
  if (last < 1) {
    const [row] = await run(
      db.orm
        .select({ count: sql<number>`count(distinct ${threadEntries.turn})` })
        .from(threadEntries)
        .where(
          and(
            eq(threadEntries.threadId, thread),
            isNotNull(threadEntries.turn),
            lt(threadEntries.seq, before),
          ),
        ),
    )
    return { starts: [], earlier: Number(row?.count ?? 0) }
  }
  const start = sql<number>`min(${threadEntries.seq})`
  const rows = await run(
    db.orm
      .select({ start, total: sql<number>`count(*) over ()` })
      .from(threadEntries)
      .where(
        and(eq(threadEntries.threadId, thread), isNotNull(threadEntries.turn)),
      )
      .groupBy(threadEntries.turn)
      .having(lt(start, before))
      .orderBy(desc(start))
      .limit(last),
  )
  const total = Number(rows[0]?.total ?? 0)
  return {
    starts: rows.map((row) => Number(row.start)).toSorted((a, b) => a - b),
    earlier: total - rows.length,
  }
}

export function entryOf(row: typeof threadEntries.$inferSelect): Entry {
  return {
    ...(row.extra as Record<string, unknown> | null),
    seq: row.seq,
    at: row.at,
    ...(row.turn === null ? {} : { turn: row.turn }),
    event: row.event as Entry["event"],
  }
}

// --- The gap fields (spec 5.6) ----------------------------------------------

/**
 * The fold of a log that the hub keeps in memory, by thread: its log id and
 * the `seq` of the last entry that it folded. `summaryFacts` changes a fold
 * in place and a fold holds maps, so it lives here and not in a column.
 */
type HeldFold = { log: string; seq: number; fold: SummaryFold }

/** The most folds that the hub keeps. Each other copy folds its log again at its next batch. */
const FOLDS_HELD_MAX = 256

/** The page of a fold of a whole log. */
const FOLD_PAGE_ROWS = 500

const heldFolds = new WeakMap<Db, Map<string, HeldFold>>()

function foldsOf(db: Db): Map<string, HeldFold> {
  let folds = heldFolds.get(db)
  if (folds === undefined) {
    folds = new Map()
    heldFolds.set(db, folds)
  }
  return folds
}

/**
 * The four gap fields of a copy after a batch, with `summaryFacts` of
 * chat/protocol, the fold of the runner: so the hub list shows the same
 * facts as the Mac list (spec 6.2, item 6). It runs in the transaction of
 * the batch, after the drop of the log and before the insert of the
 * entries, and before the batch takes the lock of the `change` order: a
 * fold of a whole log holds up no write of another thread.
 *
 * The hub folds only the new entries onto the fold that it holds for the
 * copy, when that fold is of the same log and ends at the `seq` that the
 * copy held before the batch. Else, after a drop and after a start of the
 * hub, it folds the entries of the copy before the batch again, then the
 * batch. It takes the fold out before it changes it: a batch that fails
 * half way leaves no fold, and the next one folds the log again. The row
 * lock of the copy keeps two batches of one thread apart.
 *
 * Two hub processes on one database each hold their own folds. A fold is
 * used only when the copy still ends at its `seq`, so a batch of the other
 * process makes the next batch fold the log again.
 */
export async function foldGaps(
  db: Db,
  tx: Orm,
  batch: {
    thread: string
    /** The log id and the last `seq` of the copy before the batch. */
    held: { log: string; seq: number }
    /** The log id of the copy after the batch. */
    log: string
    added: readonly Entry[]
    dropped: boolean
  },
): Promise<SummaryFacts> {
  const folds = foldsOf(db)
  const held = folds.get(batch.thread)
  folds.delete(batch.thread)
  let fold: SummaryFold
  if (
    held !== undefined &&
    !batch.dropped &&
    held.log === batch.held.log &&
    held.log === batch.log &&
    held.seq === batch.held.seq
  ) {
    fold = held.fold
  } else {
    // After a drop, the copy holds no entry until the insert.
    fold = await foldLog(tx, batch.thread, batch.dropped ? 0 : batch.held.seq)
  }
  for (const entry of batch.added) summaryFacts(fold, entry)
  const seq = batch.added.at(-1)?.seq ?? (batch.dropped ? 0 : batch.held.seq)
  if (seq === 0) return NO_SUMMARY_FACTS
  folds.set(batch.thread, { log: batch.log, seq, fold })
  // The oldest fold goes first: a Map keeps the order of the sets.
  for (const thread of folds.keys()) {
    if (folds.size <= FOLDS_HELD_MAX) break
    folds.delete(thread)
  }
  return fold.facts
}

// Folds each entry of a copy up to `to`, one page at a time.
async function foldLog(
  tx: Orm,
  thread: string,
  to: number,
): Promise<SummaryFold> {
  const fold = emptySummaryFold()
  let after = 0
  while (after < to) {
    const rows = await run(
      tx
        .select()
        .from(threadEntries)
        .where(
          and(
            eq(threadEntries.threadId, thread),
            between(threadEntries.seq, after + 1, to),
          ),
        )
        .orderBy(asc(threadEntries.seq))
        .limit(FOLD_PAGE_ROWS),
    )
    const lastRow = rows.at(-1)
    if (lastRow === undefined) break
    for (const row of rows) summaryFacts(fold, entryOf(row))
    after = lastRow.seq
  }
  return fold
}

// --- The run of an automation (automations spec 5.4) ------------------------

/**
 * The `user.message` that a command wrote in a copy: its turn and its time.
 * Null while the copy holds none. It reads from the end of the log, where the
 * message of a run that is open is.
 */
export async function readCommandMessage(
  tx: Orm,
  thread: string,
  command: string,
): Promise<{ turn: string; at: number } | null> {
  const [row] = await run(
    tx
      .select({ turn: threadEntries.turn, at: threadEntries.at })
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          eq(threadEntries.type, "user.message"),
          eq(sql`${threadEntries.event}->>'command'`, command),
        ),
      )
      .orderBy(desc(threadEntries.seq))
      .limit(1),
  )
  return row === undefined || row.turn === null
    ? null
    : { turn: row.turn, at: row.at }
}

/**
 * The entries of a turn that say how it ended (`foldTurn`), what it asked the
 * owner, and which notes it left for the next run, in order.
 */
export async function readTurnFacts(
  tx: Orm,
  thread: string,
  turn: string,
): Promise<Entry[]> {
  const rows = await run(
    tx
      .select()
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          eq(threadEntries.turn, turn),
          inArray(threadEntries.type, [
            "approval",
            "approval.update",
            "automation.note",
            "automation.quiet",
            "question",
            "question.update",
            "rate_limit.sample",
            "result",
            "run.cancel",
            "run.start",
            "steer",
            "user.message",
          ]),
        ),
      )
      .orderBy(asc(threadEntries.seq)),
  )
  return rows.map(entryOf)
}

/** The turn that goes on with a cut turn after the entry `after`, or null. */
export async function readResumedTurn(
  tx: Orm,
  thread: string,
  after: number,
): Promise<string | null> {
  const [row] = await run(
    tx
      .select({ turn: threadEntries.turn })
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          gt(threadEntries.seq, after),
          eq(threadEntries.type, "run.start"),
          eq(sql`${threadEntries.event}->>'resumed'`, "true"),
        ),
      )
      .orderBy(asc(threadEntries.seq))
      .limit(1),
  )
  return row?.turn ?? null
}

// --- The push of runner threads (spec 5.11) ---------------------------------

/** The entry types that the push rule of a runner thread reads. */
export const PUSH_ENTRY_TYPES = [
  "approval",
  "approval.update",
  "question",
  "question.update",
  "restart.failed",
  "result",
] as const

/** The most entries that the push rule reads of one thread. */
export const PUSH_ENTRY_ROWS = 32

/**
 * The newest card and result entries of a copy, at most `PUSH_ENTRY_ROWS`,
 * in the order of the log. The push rule finds the open card and the last
 * result in them.
 */
export async function readPushEntries(
  db: Db,
  thread: string,
): Promise<Entry[]> {
  const rows = await run(
    db.orm
      .select()
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          inArray(threadEntries.type, [...PUSH_ENTRY_TYPES]),
        ),
      )
      .orderBy(desc(threadEntries.seq))
      .limit(PUSH_ENTRY_ROWS),
  )
  return rows.toReversed().map(entryOf)
}

/**
 * True while a child thread of `thread` has a turn. The runner tells the
 * parent when it ends, and that starts a turn of the parent. A child lives
 * on the runner of its parent, so the read takes the index of the runner.
 */
export async function hasLiveChild(
  db: Db,
  runner: string,
  thread: string,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ thread: threadCopies.threadId })
      .from(threadCopies)
      .where(
        and(
          eq(threadCopies.runnerId, runner),
          isNull(threadCopies.goneAt),
          eq(sql`${threadCopies.summary}->>'parent'`, thread),
          isNotNull(sql`${threadCopies.summary}->>'turn'`),
        ),
      )
      .limit(1),
  )
  return rows.length > 0
}

/**
 * The `seq` of the newest entry of a copy that is not a `thread.update` or
 * the line of a reminder, or null for none. It keys a host stop (spec 5.11): a rename or a model
 * change on a stopped host writes a `thread.update`, which is no new fact.
 * A reminder that comes then says nothing of the stop.
 */
export async function readStopSeq(
  db: Db,
  thread: string,
): Promise<number | null> {
  const [row] = await run(
    db.orm
      .select({ seq: threadEntries.seq })
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, thread),
          notInArray(threadEntries.type, ["thread.update", "reminder"]),
        ),
      )
      .orderBy(desc(threadEntries.seq))
      .limit(1),
  )
  return row?.seq ?? null
}
