// The queries of the tool call ledger (spec 5.6). The logic is in
// platform/runtime/ledger.ts and platform/runs/interrupted.ts.

import { and, eq, inArray, sql, type SQL } from "drizzle-orm"

import { openApprovalsIn, type NewApproval } from "./approvals"
import { run, type Db, type Orm } from "./pool"
import { type RunRecord } from "./runs"
import { approvals as approvalRows, toolCalls } from "./schema"
import { inTransaction, ormOf } from "./transaction"

import type { JsonObject, StoredEvent } from "@jrnxf/tiller/chat/protocol"
import type { PoolClient } from "pg"

import type { ToolEffect } from "../define"
import type { ToolFailureFacts } from "../runtime/tool-failure"

export type ToolCallState =
  | "started"
  | "done"
  | "failed"
  | "interrupted"
  | "not_applied"
  | "asked"
  | "abandoned"

export type ToolCallSource = "handler" | "reconcile"

export type ToolCallRecord = {
  runId: string
  toolUseId: string
  toolName: string
  effect: ToolEffect
  /** The input of the model without `reason`. */
  input: JsonObject
  attempt: number
  state: ToolCallState
  source: ToolCallSource | null
  /** The text that the model gets for the call. */
  output: string | null
  isError: boolean
  /** The first line of the error of a failed handler. */
  error: string | null
  /** The note of the owner for an abandoned call. */
  note: string | null
  startedAt: Date
  endedAt: Date | null
}

export type NewToolCall = {
  runId: string
  toolUseId: string
  toolName: string
  effect: ToolEffect
  input: JsonObject
}

/** The end of one run of the handler, or of a reconcile. */
export type ToolCallEnd = {
  state: "done" | "failed"
  source: ToolCallSource
  output: string
  isError: boolean
  error: string | null
  /**
   * The typed facts of a handler that threw, for the failure cause of the
   * run. Not stored.
   */
  facts?: ToolFailureFacts
}

type ToolCallRow = typeof toolCalls.$inferSelect

function toToolCall(row: ToolCallRow): ToolCallRecord {
  return {
    runId: row.runId,
    toolUseId: row.toolUseId,
    toolName: row.toolName,
    effect: row.effect as ToolEffect,
    input: row.input as JsonObject,
    attempt: row.attempt,
    state: row.state as ToolCallState,
    source: row.source as ToolCallSource | null,
    output: row.output,
    isError: row.isError,
    error: row.error,
    note: row.note,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  }
}

function first(rows: ToolCallRow[]): ToolCallRecord | null {
  const row = rows[0]
  return row ? toToolCall(row) : null
}

// The one call of a run.
function callIs(runId: string, toolUseId: string): SQL | undefined {
  return and(eq(toolCalls.runId, runId), eq(toolCalls.toolUseId, toolUseId))
}

// The next attempt of a call: it starts again now.
const nextAttempt = {
  attempt: sql`${toolCalls.attempt} + 1`,
  state: "started",
  startedAt: sql`now()`,
  endedAt: null,
} as const

/**
 * Writes the start of a call. A call id that the ledger has already is not
 * written again: the result is then the row that it has.
 */
export async function beginToolCall(
  db: Db,
  call: NewToolCall,
): Promise<{ begun: boolean; call: ToolCallRecord }> {
  const inserted = await run(
    db.orm
      .insert(toolCalls)
      .values({
        runId: call.runId,
        toolUseId: call.toolUseId,
        toolName: call.toolName,
        effect: call.effect,
        input: call.input,
      })
      .onConflictDoNothing({ target: [toolCalls.runId, toolCalls.toolUseId] })
      .returning(),
  )
  const begun = first(inserted)
  if (begun !== null) return { begun: true, call: begun }
  const known = await getToolCall(db, call.runId, call.toolUseId)
  if (known === null) throw new Error("The tool call is gone.")
  return { begun: false, call: known }
}

/**
 * Starts the next attempt of a read call that has no result. Null when the
 * call is not at that attempt in one of those states any more, so two
 * callers cannot both start it.
 */
export async function restartReadCall(
  db: Db,
  runId: string,
  toolUseId: string,
  attempt: number,
): Promise<ToolCallRecord | null> {
  const rows = await run(
    db.orm
      .update(toolCalls)
      .set(nextAttempt)
      .where(
        and(
          callIs(runId, toolUseId),
          eq(toolCalls.attempt, attempt),
          eq(toolCalls.effect, "read"),
          inArray(toolCalls.state, ["started", "interrupted"]),
        ),
      )
      .returning(),
  )
  return first(rows)
}

/**
 * Writes the result of an attempt. Null when the call is not in `started`
 * at that attempt, and then nothing is written.
 */
export async function finishToolCall(
  db: Db,
  runId: string,
  toolUseId: string,
  attempt: number,
  end: ToolCallEnd,
): Promise<ToolCallRecord | null> {
  const rows = await run(
    db.orm
      .update(toolCalls)
      .set({
        state: end.state,
        source: end.source,
        output: end.output,
        isError: end.isError,
        error: end.error,
        endedAt: sql`now()`,
      })
      .where(
        and(
          callIs(runId, toolUseId),
          eq(toolCalls.attempt, attempt),
          eq(toolCalls.state, "started"),
        ),
      )
      .returning(),
  )
  return first(rows)
}

export async function getToolCall(
  db: Db,
  runId: string,
  toolUseId: string,
): Promise<ToolCallRecord | null> {
  const rows = await run(
    db.orm.select().from(toolCalls).where(callIs(runId, toolUseId)),
  )
  return first(rows)
}

// The calls of a run, or of a run in one state, in the order of their first
// start.
async function listCalls(
  db: Db,
  runId: string,
  state?: ToolCallState,
): Promise<ToolCallRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(toolCalls)
      .where(
        and(
          eq(toolCalls.runId, runId),
          state === undefined ? undefined : eq(toolCalls.state, state),
        ),
      )
      .orderBy(toolCalls.startedAt, toolCalls.toolUseId),
  )
  return rows.map(toToolCall)
}

/** The run that a retry from the failed step forked, or null. */
const FORKED_FROM = sql.raw(`CASE WHEN trigger_kind = 'retry'
  AND trigger_detail->>'from' = 'step' THEN retry_of END`)

/**
 * The URL of the last pull request that `pr.open` of the run opened, from the
 * result that the service itself recorded, or null (M4 6.7). A retry from
 * the failed step works on a copy of the workspace of the failed run, and does
 * not call `pr.open` again for a pull request that the failed run opened, so
 * the run that it retries counts too. A retry from the start makes a new
 * workspace and a new branch, so the chain stops there.
 */
export async function openedPullRequest(
  db: Db,
  runId: string,
): Promise<string | null> {
  // Drizzle has no recursive CTE, so the query is SQL.
  const { rows } = await run(
    db.orm.execute<{ output: string }>(
      sql`WITH RECURSIVE chain (id, forked_from) AS (
            SELECT id, ${FORKED_FROM} FROM runs WHERE id = ${runId}
            UNION
            SELECT r.id, ${FORKED_FROM} FROM runs r
            JOIN chain c ON r.id = c.forked_from
          )
          SELECT output FROM tool_calls
          WHERE run_id IN (SELECT id FROM chain) AND tool_name = 'pr.open'
            AND state = 'done' AND NOT is_error AND output IS NOT NULL
          ORDER BY ended_at DESC LIMIT 1`,
    ),
  )
  const output = rows[0]?.output
  if (output === undefined) return null
  try {
    const { url } = JSON.parse(output) as { url?: unknown }
    return typeof url === "string" ? url : null
  } catch {
    return null
  }
}

/** The calls of a run, in the order of their first start. */
export async function listToolCalls(
  db: Db,
  runId: string,
): Promise<ToolCallRecord[]> {
  return listCalls(db, runId)
}

/**
 * The calls of a run with a start and no result, in the order of their
 * start. Recovery (T31) settles these before the run goes on.
 */
export async function listOpenToolCalls(
  db: Db,
  runId: string,
): Promise<ToolCallRecord[]> {
  return listCalls(db, runId, "started")
}

/**
 * Ends a call that has no result, after a crash: a read is interrupted, a
 * write took effect (with the result of the reconcile) or did not, or its
 * reconcile could not check and the call failed. Null when
 * the call is not in `started` any more.
 */
export async function settleToolCall(
  db: Db,
  runId: string,
  toolUseId: string,
  to: { state: "interrupted" | "not_applied" } | ToolCallEnd,
): Promise<ToolCallRecord | null> {
  const end =
    to.state === "done" || to.state === "failed"
      ? to
      : { source: null, output: null, isError: false, error: null }
  const rows = await run(
    db.orm
      .update(toolCalls)
      .set({
        state: to.state,
        source: end.source,
        output: end.output,
        isError: end.isError,
        error: end.error,
        endedAt: sql`now()`,
      })
      .where(and(callIs(runId, toolUseId), eq(toolCalls.state, "started")))
      .returning(),
  )
  return first(rows)
}

async function askIn(
  client: PoolClient,
  runId: string,
  toolUseId: string,
): Promise<void> {
  const tx = ormOf(client)
  const rows = await run(
    tx
      .update(toolCalls)
      .set({ state: "asked", endedAt: sql`now()` })
      .where(
        and(
          callIs(runId, toolUseId),
          eq(toolCalls.state, "started"),
          eq(toolCalls.effect, "write"),
        ),
      )
      .returning({ toolUseId: toolCalls.toolUseId }),
  )
  if (rows.length !== 1) {
    throw new Error(`The call ${toolUseId} has no open start to ask about.`)
  }
}

/**
 * Asks the owner if each write call runs again: the calls move to `asked`,
 * and their rerun approvals open as one wait of the run, which moves to
 * `waiting`. All in one transaction.
 */
export async function askToRerun(
  db: Db,
  runId: string,
  approvals: readonly Omit<NewApproval, "kind">[],
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  return inTransaction(db, async (client) => {
    const opened = await openApprovalsIn(
      client,
      runId,
      approvals.map((approval) => ({ ...approval, kind: "rerun" as const })),
    )
    for (const approval of approvals) {
      await askIn(client, runId, approval.toolUseId)
    }
    return opened
  })
}

// Uses the one rerun answer of a call, when it has the state and no use yet.
function takeRerun(
  tx: Orm,
  runId: string,
  toolUseId: string,
  state: "approved" | "denied",
) {
  return run(
    tx
      .update(approvalRows)
      .set({ uses: 1 })
      .where(
        and(
          eq(approvalRows.runId, runId),
          eq(approvalRows.toolUseId, toolUseId),
          eq(approvalRows.kind, "rerun"),
          eq(approvalRows.state, state),
          eq(approvalRows.uses, 0),
        ),
      )
      .returning({
        input: approvalRows.input,
        commitSha: approvalRows.commitSha,
        target: approvalRows.target,
        note: approvalRows.note,
      }),
  )
}

/**
 * Takes the approved rerun of a call and starts its next attempt, in one
 * transaction, so the handler runs one time for one answer. Null when the
 * call has no approved rerun left.
 */
export async function claimRerun(
  db: Db,
  runId: string,
  toolUseId: string,
): Promise<{
  call: ToolCallRecord
  approved: {
    input: JsonObject
    commit: string | null
    target: JsonObject | null
  }
} | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const taken = await takeRerun(tx, runId, toolUseId, "approved")
    const answer = taken[0]
    if (taken.length !== 1 || answer === undefined) return null
    const rows = await run(
      tx
        .update(toolCalls)
        .set(nextAttempt)
        .where(and(callIs(runId, toolUseId), eq(toolCalls.state, "asked")))
        .returning(),
    )
    const call = first(rows)
    if (call === null) {
      throw new Error(`The call ${toolUseId} is not waiting for a rerun.`)
    }
    return {
      call,
      approved: {
        input: answer.input as JsonObject,
        commit: answer.commitSha,
        target: (answer.target ?? null) as JsonObject | null,
      },
    }
  })
}

/**
 * Ends a call that the owner chose not to run again, with the note of the
 * owner, and uses the denied rerun. Null when the call has no denied rerun
 * left.
 */
export async function abandonToolCall(
  db: Db,
  runId: string,
  toolUseId: string,
): Promise<ToolCallRecord | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [answer] = await takeRerun(tx, runId, toolUseId, "denied")
    if (answer === undefined) return null
    const rows = await run(
      tx
        .update(toolCalls)
        .set({ state: "abandoned", note: answer.note, endedAt: sql`now()` })
        .where(and(callIs(runId, toolUseId), eq(toolCalls.state, "asked")))
        .returning(),
    )
    const call = first(rows)
    if (call === null) {
      throw new Error(`The call ${toolUseId} is not waiting for a rerun.`)
    }
    return call
  })
}

/** The calls of a run that wait for the answer of the owner on a rerun. */
export async function listAskedToolCalls(
  db: Db,
  runId: string,
): Promise<ToolCallRecord[]> {
  return listCalls(db, runId, "asked")
}
