// The queries of approvals (spec 5.7). Each write that changes what the
// transcript shows also appends its event in the same transaction, so the
// table and the event log cannot disagree.

import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  lt,
  sql,
} from "drizzle-orm"

import {
  InvalidRunMoveError,
  isTerminalState,
  type MoveDetail,
  type RunState,
} from "../runs/lifecycle"
import { run, type Db } from "./pool"
import {
  appendServiceEventsIn,
  lockRunIn,
  moveRunIn,
  readPendingNotesIn,
  stopOpenStepsIn,
  type RunRecord,
} from "./runs"
import { approvalChanges, approvals, runs, runSteps, toolCalls } from "./schema"
import { settleTicketClaimIn, type TicketClaim } from "./tickets"
import { inTransaction, ormOf } from "./transaction"

import type {
  ApprovalField,
  ApprovalPullRequest,
  ApprovalState,
  ChangeSummary,
  FileChange,
  JsonObject,
  StoredEvent,
} from "@jrnxf/tiller/chat/protocol"
import type { PoolClient } from "pg"

/**
 * A call approval asks before an `ask` call runs (spec 5.7). A rerun
 * approval asks if an interrupted write call runs again (spec 5.6). A budget
 * approval asks if a run goes on past its budget or the ceiling, or waits
 * for the reset of the plan after a rejection (spec 5.10). Only a call
 * approval answers a repeat call of the model.
 */
export type ApprovalKind = "call" | "rerun" | "budget"

export type ApprovalRecord = {
  id: string
  runId: string
  kind: ApprovalKind
  /** The wait of the run that opened it: 1 for the first wait. */
  wait: number
  step: number | null
  toolName: string
  toolUseId: string
  /** The input without `reason`. */
  input: JsonObject
  reason: string | null
  question: string
  effect: string
  fields: ApprovalField[]
  body: string | null
  /**
   * The commit that the service imported for the card, which the approval
   * binds to (M4 6.7). Null for a tool whose card names no commit.
   */
  commit: string | null
  /** The target that the card binds to (interactive session 5.8), or null. */
  target: JsonObject | null
  /** The pull request of a `pr.open` card, or null. */
  pullRequest: ApprovalPullRequest | null
  /** The size of the changed files of the card, or null with none. */
  changes: ChangeSummary | null
  /** The calls of the wait that this one answer covers. */
  calls: number
  /** The repeat calls that took the answer. */
  uses: number
  state: ApprovalState
  note: string | null
  /** When the service answers it by itself, or null. */
  resumeAt: Date | null
  createdAt: Date
  answeredAt: Date | null
}

/** An approval to open, with the view of the tool already built. */
export type NewApproval = {
  /** The default is "call". */
  kind?: ApprovalKind
  toolName: string
  toolUseId: string
  input: JsonObject
  matchKey: string
  reason: string | null
  question: string
  effect: string
  fields: ApprovalField[]
  body: string | null
  /** The imported commit that the card binds to. The default is none. */
  commit?: string | null
  /** The target that the card binds to. The default is none. */
  target?: JsonObject | null
  /**
   * The changed files of the card, for its review. The default is none. The
   * row keeps their summary, and approval_changes keeps the files.
   */
  changes?: readonly FileChange[] | null
  /** The pull request of a `pr.open` card. The default is none. */
  pullRequest?: ApprovalPullRequest | null
  calls: number
  /** The service approves it by itself at this time. */
  resumeAt?: Date
}

type ApprovalRow = typeof approvals.$inferSelect

function toApproval(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    runId: row.runId,
    kind: row.kind as ApprovalKind,
    wait: row.wait,
    step: row.step,
    toolName: row.toolName,
    toolUseId: row.toolUseId,
    input: row.input as JsonObject,
    reason: row.reason,
    question: row.question,
    effect: row.effect,
    fields: row.fields as ApprovalField[],
    body: row.body,
    commit: row.commitSha,
    target: (row.target ?? null) as JsonObject | null,
    pullRequest: (row.pullRequest ?? null) as ApprovalPullRequest | null,
    changes: (row.changes ?? null) as ChangeSummary | null,
    calls: row.calls,
    uses: row.uses,
    state: row.state as ApprovalState,
    note: row.note,
    resumeAt: row.resumeAt,
    createdAt: row.createdAt,
    answeredAt: row.answeredAt,
  }
}

/** The count of the files and the lines of a card. */
export function summaryOf(files: readonly FileChange[]): ChangeSummary {
  let added = 0
  let removed = 0
  for (const file of files) {
    added += file.added ?? 0
    removed += file.removed ?? 0
  }
  return { files: files.length, added, removed }
}

/**
 * The changed files of an approval, for its review. Null when the approval
 * does not exist. An empty list for an approval with no changes.
 */
export async function readApprovalChanges(
  db: Db,
  approvalId: string,
): Promise<{ runId: string; files: FileChange[] } | null> {
  const [row] = await run(
    db.orm
      .select({ runId: approvals.runId, files: approvalChanges.files })
      .from(approvals)
      .leftJoin(approvalChanges, eq(approvalChanges.approvalId, approvals.id))
      .where(eq(approvals.id, approvalId)),
  )
  if (!row) return null
  return { runId: row.runId, files: (row.files ?? []) as FileChange[] }
}

/** The approvals of a run, in the order of the waits and the calls. */
export async function listApprovals(
  db: Db,
  runId: string,
): Promise<ApprovalRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(approvals)
      .where(eq(approvals.runId, runId))
      .orderBy(approvals.wait, approvals.position),
  )
  return rows.map(toApproval)
}

/**
 * Opens the approvals of the deferred calls of a stream as a new wait,
 * appends their events, and moves the run to `waiting`, in one transaction.
 */
export async function openApprovals(
  db: Db,
  runId: string,
  opening: readonly NewApproval[],
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  return inTransaction(db, (client) => openApprovalsIn(client, runId, opening))
}

/** openApprovals in a transaction of the caller. */
export async function openApprovalsIn(
  client: PoolClient,
  runId: string,
  opening: readonly NewApproval[],
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  await lockRunIn(client, runId)
  const tx = ormOf(client)
  const [last] = await run(
    tx
      .select({ wait: sql<number>`COALESCE(MAX(${approvals.wait}), 0)` })
      .from(approvals)
      .where(eq(approvals.runId, runId)),
  )
  const wait = (last?.wait ?? 0) + 1
  const opened: ApprovalRecord[] = []
  for (const [index, approval] of opening.entries()) {
    const [row] = await run(
      tx
        .insert(approvals)
        .values({
          runId,
          wait,
          position: index + 1,
          // The step of the call, from its step row.
          step: sql`(SELECT ${runSteps.step} FROM ${runSteps}
            WHERE ${runSteps.runId} = ${runId}
              AND ${runSteps.toolUseId} = ${approval.toolUseId}
            ORDER BY ${runSteps.step} DESC LIMIT 1)`,
          toolName: approval.toolName,
          toolUseId: approval.toolUseId,
          input: approval.input,
          matchKey: approval.matchKey,
          reason: approval.reason,
          question: approval.question,
          effect: approval.effect,
          fields: approval.fields,
          body: approval.body,
          calls: approval.calls,
          kind: approval.kind ?? "call",
          resumeAt: approval.resumeAt ?? null,
          commitSha: approval.commit ?? null,
          target: approval.target ?? null,
          pullRequest: approval.pullRequest ?? null,
          changes:
            approval.changes == null ? null : summaryOf(approval.changes),
        })
        .returning(),
    )
    if (!row) throw new Error("The insert of the approval returned no row.")
    if (approval.changes != null) {
      await run(
        tx
          .insert(approvalChanges)
          .values({ approvalId: row.id, files: approval.changes }),
      )
    }
    opened.push(toApproval(row))
  }
  const events = await appendServiceEventsIn(
    client,
    runId,
    opened.map((approval) => ({
      type: "approval" as const,
      id: approval.id,
      step: approval.step,
      toolName: approval.toolName,
      toolUseId: approval.toolUseId,
      input: approval.input,
      reason: approval.reason,
      question: approval.question,
      effect: approval.effect,
      fields: approval.fields,
      body: approval.body,
      pullRequest: approval.pullRequest,
      changes: approval.changes,
      calls: approval.calls,
      state: "pending" as const,
    })),
  )
  const moved = await moveRunIn(client, runId, "waiting")
  return { run: moved, events }
}

/**
 * Stores the approval that the service gives by itself, as an owner approval
 * with its commit and target and one use taken by the call (ticket loop spec
 * 5.5). It opens no card and writes no event, and it holds no wait of the run:
 * it sits at the end of wait 1, because the wait column has no 0, and the next
 * card still opens at the wait after the last one. So a rerun after a crash
 * takes this row, as it takes an answer of the owner, and publishes the
 * approved commit and not the workspace commit of that time. A call that has its row already gets that row back unchanged.
 */
export async function storeServiceApproval(
  db: Db,
  runId: string,
  approval: NewApproval,
): Promise<ApprovalRecord> {
  const [known] = await run(
    db.orm
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.runId, runId),
          eq(approvals.toolUseId, approval.toolUseId),
          eq(approvals.kind, "call"),
          eq(approvals.state, "approved"),
        ),
      )
      .limit(1),
  )
  if (known) return toApproval(known)
  const [row] = await run(
    db.orm
      .insert(approvals)
      .values({
        runId,
        wait: 1,
        position: sql`(SELECT COUNT(*) + 1 FROM ${approvals}
          WHERE ${approvals.runId} = ${runId} AND ${approvals.wait} = 1)`,
        toolName: approval.toolName,
        toolUseId: approval.toolUseId,
        input: approval.input,
        matchKey: approval.matchKey,
        reason: approval.reason,
        question: approval.question,
        effect: approval.effect,
        fields: approval.fields,
        body: approval.body,
        calls: approval.calls,
        uses: 1,
        takenBy: [approval.toolUseId],
        state: "approved",
        answeredAt: sql`now()`,
        commitSha: approval.commit ?? null,
        target: approval.target ?? null,
        pullRequest: approval.pullRequest ?? null,
        changes: approval.changes == null ? null : summaryOf(approval.changes),
      })
      .returning(),
  )
  if (!row) throw new Error("The insert of the approval returned no row.")
  return toApproval(row)
}

/**
 * Takes one use of the answer for a repeat call: an answered approval of the
 * run with the same tool name and match key and a use left. An approval of
 * the same call id goes first. Null when no answer is left, and then the
 * call needs a new approval. Two calls cannot take one use.
 */
export async function takeAnswer(
  db: Db,
  runId: string,
  call: { toolName: string; matchKey: string; toolUseId: string },
): Promise<ApprovalRecord | null> {
  // The first answer with a use left. The plain names in the subquery are
  // the columns of its own FROM.
  const next = sql`(SELECT id FROM ${approvals}
    WHERE run_id = ${runId} AND tool_name = ${call.toolName}
      AND match_key = ${call.matchKey} AND kind = 'call'
      AND state IN ('approved', 'denied') AND uses < calls
    ORDER BY (tool_use_id = ${call.toolUseId}) DESC, wait, position
    LIMIT 1
    FOR UPDATE)`
  const [row] = await run(
    db.orm
      .update(approvals)
      .set({
        uses: sql`${approvals.uses} + 1`,
        takenBy: sql`array_append(${approvals.takenBy}, ${call.toolUseId})`,
      })
      .where(
        and(
          eq(approvals.id, next),
          // Checked again after a wait for the row lock, so a use is never
          // given two times.
          lt(approvals.uses, approvals.calls),
        ),
      )
      .returning(),
  )
  return row ? toApproval(row) : null
}

/**
 * The answer that a call took already, for a read that runs again after a
 * stop. It gives no new use. Only a call that took a use counts, so a forged
 * call with another id gets nothing.
 */
export async function takenAnswer(
  db: Db,
  runId: string,
  call: { toolName: string; matchKey: string; toolUseId: string },
): Promise<ApprovalRecord | null> {
  const [row] = await run(
    db.orm
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.runId, runId),
          eq(approvals.toolName, call.toolName),
          eq(approvals.matchKey, call.matchKey),
          sql`${call.toolUseId} = ANY(${approvals.takenBy})`,
          eq(approvals.kind, "call"),
          inArray(approvals.state, ["approved", "denied"]),
        ),
      )
      .orderBy(desc(approvals.wait), desc(approvals.position))
      .limit(1),
  )
  return row ? toApproval(row) : null
}

/**
 * Gives back each approved use that a call took and never started: the
 * ledger has no row for its id. The decider takes the use before the call
 * reaches the ledger, so a stop for a deploy or a crash between the two
 * leaves the use spent on nothing. The call then comes again at the resume,
 * and finds its answer, with no second card for the owner.
 *
 * Only an approved use goes back. A denied call never reaches the ledger,
 * so a denied use stays spent. Call it only when no stream of the run is
 * live: a live stream can still start a call that took its use. Returns the
 * number of approvals that got a use back.
 */
export async function releaseCutAnswers(
  db: Db,
  runId: string,
): Promise<number> {
  // The ids that a call took and that the ledger knows, in their order. The
  // plain names in the subquery are the columns of tool_calls, so the outer
  // row is named in full.
  const started = sql`array(SELECT taken.call
    FROM unnest(approvals.taken_by) WITH ORDINALITY AS taken(call, n)
    WHERE EXISTS (SELECT 1 FROM ${toolCalls}
      WHERE ${toolCalls.runId} = approvals.run_id
        AND ${toolCalls.toolUseId} = taken.call)
    ORDER BY taken.n)`
  const rows = await run(
    db.orm
      .update(approvals)
      .set({
        uses: sql`${approvals.uses} - (cardinality(${approvals.takenBy}) - cardinality(${started}))`,
        takenBy: started,
      })
      .where(
        and(
          eq(approvals.runId, runId),
          eq(approvals.kind, "call"),
          eq(approvals.state, "approved"),
          sql`cardinality(${started}) < cardinality(${approvals.takenBy})`,
        ),
      )
      .returning({ id: approvals.id }),
  )
  return rows.length
}

export type AnswerResult =
  | { kind: "not_found" }
  | { kind: "run_ended"; run: RunRecord }
  | { kind: "not_waiting"; run: RunRecord }
  | { kind: "already_answered"; approval: ApprovalRecord }
  | {
      kind: "answered"
      approval: ApprovalRecord
      run: RunRecord
      event: StoredEvent
      /** The approvals of the run that still wait for the owner. */
      pendingLeft: number
    }

/**
 * Stores the answer of the owner and its event. The note is the notes that
 * the owner sent while the run waited, then the typed note. The event takes
 * those notes, so the next answer does not get them again.
 */
export async function answerApproval(
  db: Db,
  approvalId: string,
  answer: { state: "approved" | "denied"; note: string | null },
): Promise<AnswerResult> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [found] = await run(
      tx
        .select({ runId: approvals.runId })
        .from(approvals)
        .where(eq(approvals.id, approvalId)),
    )
    const runId = found?.runId
    if (runId === undefined) return { kind: "not_found" }
    // The run lock first, as every writer of the run takes it first.
    const locked = await lockRunIn(client, runId)
    if (isTerminalState(locked.state)) {
      return { kind: "run_ended", run: locked }
    }
    const [current] = await run(
      tx
        .select()
        .from(approvals)
        .where(eq(approvals.id, approvalId))
        .for("update"),
    )
    if (!current) return { kind: "not_found" }
    if (current.state !== "pending") {
      return { kind: "already_answered", approval: toApproval(current) }
    }
    if (locked.state !== "waiting") return { kind: "not_waiting", run: locked }
    // A note with attachments only has no text (interactive session spec
    // 5.5). Its attachments go with the resume, not in this note.
    const notes = (await readPendingNotesIn(client, runId))
      .map((note) => note.text)
      .filter((text) => text !== "")
    if (answer.note !== null) notes.push(answer.note)
    const note = notes.length === 0 ? null : notes.join("\n\n")
    const [row] = await run(
      tx
        .update(approvals)
        .set({ state: answer.state, note, answeredAt: sql`now()` })
        .where(eq(approvals.id, approvalId))
        .returning(),
    )
    if (!row) throw new Error("The update of the approval returned no row.")
    const [event] = await appendServiceEventsIn(client, runId, [
      { type: "approval.update", id: approvalId, state: answer.state, note },
    ])
    if (event === undefined)
      throw new Error("The answer event was not written.")
    const [left] = await run(
      tx
        .select({ count: count() })
        .from(approvals)
        .where(and(eq(approvals.runId, runId), eq(approvals.state, "pending"))),
    )
    return {
      kind: "answered",
      approval: toApproval(row),
      run: locked,
      event,
      pendingLeft: left?.count ?? 0,
    }
  })
}

// Marks the approvals of a run that ends: an approved call that the model
// did not make again is not used, and an approval with no answer is
// cancelled. An approved budget is not a call, so it keeps its answer.
async function endApprovalsIn(
  client: PoolClient,
  runId: string,
): Promise<StoredEvent[]> {
  const tx = ormOf(client)
  const rows = await run(
    tx
      .update(approvals)
      .set({
        state: sql`CASE WHEN ${approvals.state} = 'pending'
          THEN 'cancelled' ELSE 'not_used' END`,
      })
      .where(
        and(
          eq(approvals.runId, runId),
          sql`(${approvals.state} = 'pending'
            OR (${approvals.state} = 'approved' AND ${approvals.uses} = 0
                AND ${approvals.kind} <> 'budget'))`,
        ),
      )
      .returning(),
  )
  // RETURNING gives no order, so the events follow the waits and the calls.
  rows.sort((a, b) => a.wait - b.wait || a.position - b.position)
  return appendServiceEventsIn(
    client,
    runId,
    rows.map(toApproval).map((approval) => ({
      type: "approval.update" as const,
      id: approval.id,
      state: approval.state === "cancelled" ? "cancelled" : "not_used",
      note: approval.note,
    })),
  )
}

/**
 * Moves a run to its end, stops its open steps and marks its open approvals,
 * in one transaction. The events of the stops and the marks are in the log
 * before the run ends. The claim of a
 * ticket run moves in the same transaction (ticket loop spec 5.3), so a run
 * never ends with its claim left at `running`. `ticket` is the moved claim,
 * or null.
 */
export async function endRun(
  db: Db,
  runId: string,
  to: Extract<RunState, "succeeded" | "failed" | "cancelled">,
  detail: MoveDetail = {},
  /** Throws InvalidRunMoveError when the run is not in this state. */
  expectedFrom?: RunState,
  /** The `url` of the result of a run that succeeded, or null. */
  resultUrl: string | null = null,
): Promise<{
  run: RunRecord
  events: StoredEvent[]
  ticket: TicketClaim | null
}> {
  const ended = await inTransaction(db, async (client) => {
    if (expectedFrom !== undefined) {
      const current = await lockRunIn(client, runId)
      if (current.state !== expectedFrom) {
        throw new InvalidRunMoveError(
          `The run is ${current.state}, not ${expectedFrom}.`,
        )
      }
    }
    const moved = await moveRunIn(client, runId, to, detail)
    const events = [
      ...(await stopOpenStepsIn(client, runId)),
      ...(await endApprovalsIn(client, runId)),
    ]
    const ticket = await settleTicketClaimIn(client, moved, resultUrl)
    return { run: moved, events, ticket }
  })
  return ended
}

/**
 * Moves a waiting run to running for its resume, when the owner answered
 * every approval of the run. Null when the run is not waiting, or still
 * waits for an answer, or has no approval: then there is nothing to resume.
 */
export async function claimResume(
  db: Db,
  runId: string,
): Promise<RunRecord | null> {
  return inTransaction(db, async (client) => {
    const locked = await lockRunIn(client, runId)
    if (locked.state !== "waiting") return null
    const tx = ormOf(client)
    const [counts] = await run(
      tx
        .select({
          pending: count(
            sql`CASE WHEN ${approvals.state} = 'pending' THEN 1 END`,
          ),
          total: count(),
        })
        .from(approvals)
        .where(eq(approvals.runId, runId)),
    )
    if (counts === undefined || counts.total === 0 || counts.pending > 0) {
      return null
    }
    return moveRunIn(client, runId, "running")
  })
}

/** The waiting runs whose approvals all have an answer, in creation order. */
export async function listResumableRuns(db: Db): Promise<string[]> {
  const rows = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.state, "waiting"),
          sql`EXISTS (SELECT 1 FROM ${approvals} a WHERE a.run_id = ${runs.id})`,
          sql`NOT EXISTS (SELECT 1 FROM ${approvals} a
            WHERE a.run_id = ${runs.id} AND a.state = 'pending')`,
        ),
      )
      .orderBy(runs.createdAt),
  )
  return rows.map((row) => row.id)
}

/**
 * The pending approvals that the service answers by itself, of the runs
 * that wait, in the order of their times.
 */
export async function listTimedApprovals(db: Db): Promise<ApprovalRecord[]> {
  const rows = await run(
    db.orm
      .select(getTableColumns(approvals))
      .from(approvals)
      .innerJoin(runs, eq(runs.id, approvals.runId))
      .where(
        and(
          eq(approvals.state, "pending"),
          isNotNull(approvals.resumeAt),
          eq(runs.state, "waiting"),
        ),
      )
      .orderBy(approvals.resumeAt, approvals.createdAt),
  )
  return rows.map(toApproval)
}
