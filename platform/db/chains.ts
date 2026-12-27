// The queries of a chat and of its source lease (interactive session 5.1,
// 5.2). A chat is the runs that share `runs.chain`. A follow-up holds the
// workspace of the run that it continues with `workspaces.held_by`, from the
// transaction that creates it to its checkpoint.

import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm"

import { run, type Db, type Orm } from "./pool"
import { type TriggerKind } from "./runs"
import { runEvents, runs, threads, workspaces } from "./schema"
import { threadTitleOf } from "./thread-titles"
import { ormOf } from "./transaction"
import { toWorkspace, type RunWorkspace } from "./workspaces"

import type { PoolClient } from "pg"

import type { RunState } from "../runs/lifecycle"

const ended = ["succeeded", "failed", "cancelled"]

/**
 * A step that the run made itself. A retry from the failed step copies the
 * steps before it with `reused: true` (spec 5.8).
 */
const ownStep = sql`EXISTS (
  SELECT 1 FROM ${runEvents}
  WHERE ${runEvents.runId} = ${runs.id}
    AND ${runEvents.type} = 'step.start'
    AND (${runEvents.event} ->> 'reused') IS NULL
)`

/**
 * The id of the tip of a chat: the newest run of the chain, other than a
 * later run that ended with no step of its own. Such a run never passed a
 * first step, so it changed nothing.
 */
async function tipOf(orm: Orm, chain: string): Promise<string | null> {
  const [row] = await run(
    orm
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.chain, chain),
          sql`NOT (${runs.id} <> ${runs.chain} AND ${inArray(runs.state, ended)} AND NOT ${ownStep})`,
        ),
      )
      // The number breaks a tie of the clock: one agent counts the runs.
      .orderBy(desc(runs.createdAt), desc(runs.number))
      .limit(1),
  )
  return row?.id ?? null
}

/**
 * The tip of a chat in the open transaction of the caller, which locks the
 * first run of the chain first.
 */
export function chainTipIn(
  client: PoolClient,
  chain: string,
): Promise<string | null> {
  return tipOf(ormOf(client), chain)
}

/**
 * The tip of a chat with no lock: a first answer before the transaction,
 * which checks again under the lock.
 */
export function chainTip(db: Db, chain: string): Promise<string | null> {
  return tipOf(db.orm, chain)
}

export type ChainRun = {
  id: string
  number: number
  title: string
  state: RunState
  trigger: TriggerKind
  createdAt: Date
}

/** The runs of a chat, in the order of creation. */
export async function listChain(db: Db, chain: string): Promise<ChainRun[]> {
  const rows = await run(
    db.orm
      .select({
        id: runs.id,
        number: runs.number,
        // The first run names the thread, so it reads the thread title.
        title: sql<string>`CASE WHEN ${runs.id} = ${runs.chain} THEN ${threadTitleOf(runs)} ELSE ${runs.title} END`,
        state: runs.state,
        trigger: runs.triggerKind,
        createdAt: runs.createdAt,
      })
      .from(runs)
      .leftJoin(threads, eq(threads.chain, runs.id))
      .where(eq(runs.chain, chain))
      .orderBy(runs.createdAt, runs.number),
  )
  return rows.map((row) => ({
    ...row,
    state: row.state as RunState,
    trigger: row.trigger as TriggerKind,
  }))
}

/**
 * True when the run stored its `run.start` and a step of its own after it:
 * the checkpoint of a follow-up (interactive session 5.2). A session id alone
 * proves nothing, as the service saves it before it stores `run.start`.
 */
export async function passedCheckpoint(
  db: Db,
  runId: string,
): Promise<boolean> {
  const started = db.orm
    .select({ seq: sql`min(${runEvents.seq})` })
    .from(runEvents)
    .where(and(eq(runEvents.runId, runId), eq(runEvents.type, "run.start")))
  const [row] = await run(
    db.orm
      .select({ seq: runEvents.seq })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          eq(runEvents.type, "step.start"),
          sql`(${runEvents.event} ->> 'reused') IS NULL`,
          sql`${runEvents.seq} > (${started})`,
        ),
      )
      .limit(1),
  )
  return row !== undefined
}

/**
 * Locks the workspace row of a run in the open transaction of the caller, so
 * no removal claims it before the lease is set. Null with no row.
 */
export async function lockWorkspaceIn(
  client: PoolClient,
  runId: string,
): Promise<RunWorkspace | null> {
  const [row] = await run(
    ormOf(client)
      .select()
      .from(workspaces)
      .where(eq(workspaces.runId, runId))
      .for("update"),
  )
  return row === undefined ? null : toWorkspace(row)
}

/**
 * Sets the source lease: the run `holder` copies the workspace of `source`.
 * The caller locked the row and saw it `kept`, or `live` for an ended run
 * whose end keeps it next. A lease of an earlier holder is replaced: that
 * holder ended before its checkpoint, as it is not the tip.
 */
export async function holdWorkspaceIn(
  client: PoolClient,
  source: string,
  holder: string,
): Promise<void> {
  await run(
    ormOf(client)
      .update(workspaces)
      .set({ heldBy: holder })
      .where(
        and(eq(workspaces.runId, source), ne(workspaces.state, "removed")),
      ),
  )
}

/**
 * Ends the lease of `holder`, and keeps the volume to `keepUntil` at least. A
 * lease that another run holds now does not change.
 */
export async function releaseLease(
  db: Db,
  holder: string,
  keepUntil?: Date,
): Promise<string[]> {
  const rows = await run(
    db.orm
      .update(workspaces)
      .set({
        heldBy: null,
        ...(keepUntil === undefined
          ? {}
          : {
              keepUntil: sql`GREATEST(${workspaces.keepUntil}, ${keepUntil.toISOString()}::timestamptz)`,
            }),
      })
      .where(eq(workspaces.heldBy, holder))
      .returning({ runId: workspaces.runId }),
  )
  return rows.map((row) => row.runId)
}

/**
 * Marks the volume that `holder` holds `removed` with the reason
 * `follow_up`, and ends the lease, before the removal of the volume. Returns
 * the run of that volume, or null when no volume is held: a second cleanup
 * changes nothing.
 */
export async function claimFollowUpRemoval(
  db: Db,
  holder: string,
): Promise<string | null> {
  const [row] = await run(
    db.orm
      .update(workspaces)
      .set({
        state: "removed",
        removedReason: "follow_up",
        heldBy: null,
        profileHash: null,
      })
      .where(and(eq(workspaces.heldBy, holder), eq(workspaces.state, "kept")))
      .returning({ runId: workspaces.runId }),
  )
  return row?.runId ?? null
}

/** Each held workspace, with the run that holds it. */
export async function listLeases(
  db: Db,
): Promise<{ source: string; holder: string }[]> {
  const rows = await run(
    db.orm
      .select({ source: workspaces.runId, holder: workspaces.heldBy })
      .from(workspaces)
      .where(isNotNull(workspaces.heldBy)),
  )
  return rows.flatMap((row) =>
    row.holder === null ? [] : [{ source: row.source, holder: row.holder }],
  )
}
