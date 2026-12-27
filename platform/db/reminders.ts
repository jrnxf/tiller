// The queries of reminders (reminders spec 4.1 and 4.4). A set, a move and a
// cancel each write the row and its queue job in one transaction, so the two
// agree after any crash: a row never lacks its job, and a cancelled row never
// keeps one. The queue (graphile-worker) has no Drizzle API, so its two SQL
// functions are called through `sql`.

import { and, desc, eq, gte, inArray, sql } from "drizzle-orm"

import { ReminderError, reminderLimits } from "../reminders/check"
import { run, type Db, type Orm } from "./pool"
import { reminders, runs } from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type { Json } from "@jrnxf/tiller/chat/protocol"
import type { PoolClient } from "pg"

import type { CheckedReminder, ReminderKind } from "../reminders/check"

/** The task of the queue that fires a reminder. */
export const REMINDER_TASK = "reminder"

// The queue retries a failed fire with a growing delay of e^n seconds. Ten
// tries cover about 3h35m, inside the catch-up window of a wake (12h). The
// fire task does nothing for a row that is not pending, so a retry is safe,
// and the last try ends the row, so it never stays pending for good.
const REMINDER_MAX_ATTEMPTS = 10

/** The job key of the queue job of a reminder. */
export function reminderJobKey(id: string): string {
  return `reminder:${id}`
}

export type ReminderStatus =
  | "pending"
  | "fired"
  | "cancelled"
  | "missed"
  | "failed"

export type ReminderRecord = {
  id: string
  kind: ReminderKind
  fireAt: Date
  text: string
  url: string | null
  agentId: string | null
  input: Json | null
  note: string | null
  /**
   * The repository of the run that a wake starts, for an agent with no fixed
   * repository (M4 6.15). Null for a push and for any other agent.
   */
  repository: string | null
  createdByRunId: string | null
  chainDepth: number
  dedupeKey: string | null
  status: ReminderStatus
  failure: string | null
  firedRunId: string | null
  createdAt: Date
  firedAt: Date | null
}

/** A checked reminder and who set it. */
export type NewReminder = CheckedReminder & {
  /** Run A, or null when the owner, the CLI or the API set it. */
  createdByRunId: string | null
  /** 0 when a person set it, else the depth of run A plus 1 (spec 4.6). */
  chainDepth: number
  /** With `createdByRunId`, a second set with this key returns the first. */
  dedupeKey: string | null
}

type Row = typeof reminders.$inferSelect

function toRecord(row: Row): ReminderRecord {
  return {
    ...row,
    kind: row.kind as ReminderKind,
    status: row.status as ReminderStatus,
    input: (row.input ?? null) as Json | null,
  }
}

// Writes the queue job of a reminder. The `replace` mode of the job key
// moves a job that waits, so a move is the same call as a set.
async function addJob(tx: Orm, id: string, fireAt: Date): Promise<void> {
  await run(
    tx.execute(
      sql`SELECT graphile_worker.add_job(
        ${REMINDER_TASK},
        json_build_object('id', ${id}::text),
        run_at := ${fireAt.toISOString()}::timestamptz,
        max_attempts := ${REMINDER_MAX_ATTEMPTS}::int,
        job_key := ${reminderJobKey(id)},
        job_key_mode := 'replace'
      )`,
    ),
  )
}

/**
 * The count that caps a new reminder (spec 4.6): the pending wakes of the
 * agent of a wake, or the pending pushes that the runs of the agent of run A
 * set. A push that a person sets has no cap. Each set checks one count, and
 * the rows of that count are the ones that it adds to.
 */
type Cap = { kind: ReminderKind; agentId: string }

async function capOf(tx: Orm, reminder: NewReminder): Promise<Cap | null> {
  if (reminder.kind === "wake") {
    return { kind: "wake", agentId: reminder.agentId }
  }
  if (reminder.createdByRunId === null) return null
  const rows = await run(
    tx
      .select({ agentId: runs.agentId })
      .from(runs)
      .where(eq(runs.id, reminder.createdByRunId)),
  )
  const agentId = rows[0]?.agentId
  return agentId === undefined ? null : { kind: "push", agentId }
}

async function countPendingIn(tx: Orm, cap: Cap): Promise<number> {
  const pending = and(
    eq(reminders.status, "pending"),
    eq(reminders.kind, cap.kind),
  )
  const query =
    cap.kind === "wake"
      ? tx
          .select({ count: sql<number>`count(*)::int` })
          .from(reminders)
          .where(and(pending, eq(reminders.agentId, cap.agentId)))
      : tx
          .select({ count: sql<number>`count(*)::int` })
          .from(reminders)
          .innerJoin(runs, eq(runs.id, reminders.createdByRunId))
          .where(and(pending, eq(runs.agentId, cap.agentId)))
  const rows = await run(query)
  return rows[0]?.count ?? 0
}

async function findByDedupe(
  tx: Orm,
  runId: string,
  key: string,
): Promise<ReminderRecord | null> {
  const rows = await run(
    tx
      .select()
      .from(reminders)
      .where(
        and(eq(reminders.createdByRunId, runId), eq(reminders.dedupeKey, key)),
      ),
  )
  return rows[0] ? toRecord(rows[0]) : null
}

/**
 * Stores a checked reminder and its queue job in one transaction (spec 4.4,
 * steps 5 to 7). A reminder of run A with a dedupe key that run A already
 * used returns that row, and `created` is false. Throws ReminderError when
 * the agent has its cap of pending reminders.
 */
export async function setReminder(
  db: Db,
  reminder: NewReminder,
): Promise<{ reminder: ReminderRecord; created: boolean }> {
  const dedupe =
    reminder.createdByRunId !== null && reminder.dedupeKey !== null
      ? { runId: reminder.createdByRunId, key: reminder.dedupeKey }
      : null
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const cap = await capOf(tx, reminder)
    // Two sets under one cap at one time must not both pass it, and two
    // replays of one call must not both insert. The lock ends with the
    // transaction.
    // Two keys, in a fixed order: the cap, then the dedupe of run A. Two
    // calls of one run with one key and two kinds take different caps.
    const lockKeys = [
      cap === null ? null : `${cap.kind}:${cap.agentId}`,
      dedupe === null ? null : `run:${dedupe.runId}`,
    ].filter((key) => key !== null)
    for (const key of lockKeys) {
      await run(
        tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`reminders:${key}`}))`,
        ),
      )
    }
    if (dedupe) {
      const found = await findByDedupe(tx, dedupe.runId, dedupe.key)
      if (found) return { reminder: found, created: false }
    }
    if (cap !== null) {
      const pending = await countPendingIn(tx, cap)
      if (pending >= reminderLimits.pendingPerAgent) {
        throw new ReminderError(
          cap.kind === "wake"
            ? `The agent "${cap.agentId}" has ${pending} pending wakes, the cap. Wait for one to fire, or ask the owner to cancel one.`
            : `The runs of "${cap.agentId}" have ${pending} pending pushes, the cap. Wait for one to fire, or ask the owner to cancel one.`,
        )
      }
    }
    const [row] = await run(
      tx
        .insert(reminders)
        .values({
          kind: reminder.kind,
          fireAt: reminder.fireAt,
          text: reminder.text,
          url: reminder.kind === "push" ? reminder.url : null,
          agentId: reminder.kind === "wake" ? reminder.agentId : null,
          input: reminder.kind === "wake" ? reminder.input : null,
          note: reminder.kind === "wake" ? reminder.note : null,
          repository: reminder.kind === "wake" ? reminder.repository : null,
          createdByRunId: reminder.createdByRunId,
          chainDepth: reminder.chainDepth,
          dedupeKey: reminder.dedupeKey,
        })
        .returning(),
    )
    if (!row) throw new Error("The insert of a reminder returned no row.")
    await addJob(tx, row.id, row.fireAt)
    return { reminder: toRecord(row), created: true }
  })
}

export async function getReminder(
  db: Db,
  id: string,
): Promise<ReminderRecord | null> {
  const rows = await run(
    db.orm.select().from(reminders).where(eq(reminders.id, id)),
  )
  return rows[0] ? toRecord(rows[0]) : null
}

/** Why a move or a cancel changed nothing. */
export type ReminderChangeError = "not_found" | "not_pending"

async function changeError(tx: Orm, id: string): Promise<ReminderChangeError> {
  const rows = await run(
    tx.select({ id: reminders.id }).from(reminders).where(eq(reminders.id, id)),
  )
  return rows.length === 0 ? "not_found" : "not_pending"
}

/**
 * Moves a pending reminder to `fireAt`, and its job with it, in one
 * transaction. The note stays (owner decision 4). The caller checks the time.
 */
export async function moveReminder(
  db: Db,
  id: string,
  fireAt: Date,
): Promise<ReminderRecord | ReminderChangeError> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [row] = await run(
      tx
        .update(reminders)
        .set({ fireAt })
        .where(and(eq(reminders.id, id), eq(reminders.status, "pending")))
        .returning(),
    )
    if (!row) return changeError(tx, id)
    await addJob(tx, row.id, row.fireAt)
    return toRecord(row)
  })
}

/**
 * Cancels a pending reminder and removes its job, in one transaction. The
 * note and the input go with it (owner decision 4). A job that the queue
 * holds at that moment finds the row cancelled and does nothing.
 */
export async function cancelReminder(
  db: Db,
  id: string,
): Promise<ReminderRecord | ReminderChangeError> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [row] = await run(
      tx
        .update(reminders)
        .set({ status: "cancelled", note: null, input: null })
        .where(and(eq(reminders.id, id), eq(reminders.status, "pending")))
        .returning(),
    )
    if (!row) return changeError(tx, id)
    await run(
      tx.execute(sql`SELECT graphile_worker.remove_job(${reminderJobKey(id)})`),
    )
    return toRecord(row)
  })
}

/**
 * The reminders of the screens (spec 4.9): every pending one, soonest first,
 * then the ones that ended since `since`, newest first. An ended reminder
 * counts from the time it fired, or else from its fire time.
 */
export async function listReminders(
  db: Db,
  since: Date,
): Promise<ReminderRecord[]> {
  const pending = await run(
    db.orm
      .select()
      .from(reminders)
      .where(eq(reminders.status, "pending"))
      .orderBy(reminders.fireAt, reminders.id),
  )
  const endedAt = sql`coalesce(${reminders.firedAt}, ${reminders.fireAt})`
  const ended = await run(
    db.orm
      .select()
      .from(reminders)
      .where(
        and(
          inArray(reminders.status, ["fired", "cancelled", "missed", "failed"]),
          gte(endedAt, since),
        ),
      )
      .orderBy(desc(endedAt), reminders.id),
  )
  return [...pending, ...ended].map(toRecord)
}

/**
 * Locks a pending reminder until the end of the open transaction, and returns
 * it, or null when it is not pending. A cancel or a move waits for the lock,
 * so the fire and the change cannot both win.
 */
export async function lockPendingReminderIn(
  client: PoolClient,
  id: string,
): Promise<ReminderRecord | null> {
  const rows = await run(
    ormOf(client)
      .select()
      .from(reminders)
      .where(and(eq(reminders.id, id), eq(reminders.status, "pending")))
      .for("update"),
  )
  return rows[0] ? toRecord(rows[0]) : null
}

/**
 * Sets a reminder `fired`, with the run that it started (none for a push), in
 * the open transaction. The caller holds the lock of the row, so it is still
 * pending.
 */
export async function markReminderFiredIn(
  client: PoolClient,
  id: string,
  fired: { at: Date; runId: string | null },
): Promise<void> {
  await run(
    ormOf(client)
      .update(reminders)
      .set({ status: "fired", firedAt: fired.at, firedRunId: fired.runId })
      .where(and(eq(reminders.id, id), eq(reminders.status, "pending"))),
  )
}

/**
 * Ends a pending reminder as `missed` or `failed`, with the reason for the
 * owner. Returns false when the row was no longer pending.
 */
export async function markReminderEnded(
  db: Db,
  id: string,
  status: "missed" | "failed",
  failure: string,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .update(reminders)
      .set({ status, failure })
      .where(and(eq(reminders.id, id), eq(reminders.status, "pending")))
      .returning({ id: reminders.id }),
  )
  return rows.length > 0
}

/**
 * The newest reminder that one of `runIds` set with this dedupe key, or
 * null. The runs are run A and the runs that it retries or follows up.
 */
export async function findReminderByKey(
  db: Db,
  runIds: readonly string[],
  dedupeKey: string,
): Promise<ReminderRecord | null> {
  if (runIds.length === 0) return null
  const rows = await run(
    db.orm
      .select()
      .from(reminders)
      .where(
        and(
          inArray(reminders.createdByRunId, [...runIds]),
          eq(reminders.dedupeKey, dedupeKey),
        ),
      )
      .orderBy(desc(reminders.createdAt))
      .limit(1),
  )
  return rows[0] ? toRecord(rows[0]) : null
}

/** The numbers of the runs that set these reminders, by run id. */
export async function sourceNumbers(
  db: Db,
  list: readonly Pick<ReminderRecord, "createdByRunId">[],
): Promise<Map<string, number>> {
  const ids = [...new Set(list.flatMap((each) => each.createdByRunId ?? []))]
  if (ids.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select({ id: runs.id, number: runs.number })
      .from(runs)
      .where(inArray(runs.id, ids)),
  )
  return new Map(rows.map((row) => [row.id, row.number]))
}

/** Run A of a reminder: its id and number. */
export type ReminderSource = { id: string; number: number }

/** The run that set a reminder, or null when a person set it. */
export async function reminderSource(
  db: Db,
  reminder: Pick<ReminderRecord, "createdByRunId">,
): Promise<ReminderSource | null> {
  if (reminder.createdByRunId === null) return null
  const rows = await run(
    db.orm
      .select({ id: runs.id, number: runs.number })
      .from(runs)
      .where(eq(runs.id, reminder.createdByRunId)),
  )
  return rows[0] ?? null
}
