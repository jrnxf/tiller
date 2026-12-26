// The queries of runs, steps and the event log (spec 5.3, 5.4). The state
// machine is in platform/runs/lifecycle.ts. The functions here call it, so no
// caller moves a run in a way that spec 5.3 forbids.

import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  notExists,
  sql,
  type SQL,
} from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import {
  alias,
  type PgColumn,
  type PgUpdateSetSource,
} from "drizzle-orm/pg-core"
import { randomUUID } from "node:crypto"

import {
  factsOf,
  type FailureCause,
  type FailureFacts,
  type FailureLayer,
} from "../runs/failure-cause"
import {
  deriveResult,
  isRunState,
  isTerminalState,
  transition,
  type DerivedResult,
  type FailureKind,
  type MoveDetail,
  type RunState,
  type StoredHandoff,
} from "../runs/lifecycle"
import { run, type Db, type Orm } from "./pool"
import * as schema from "./schema"
import { agentRunCounters, runEvents, runs, runSteps, threads } from "./schema"

import type {
  ApprovalEvent,
  ApprovalUpdateEvent,
  Json,
  ModelSpendEvent,
  NoteEvent,
  RunCancelEvent,
  SandboxEvent,
  SandboxNetworkEvent,
  SandboxProfileEvent,
  StepKind,
  StepEndEvent,
  StepStatus,
  SteerDropEvent,
  StoredEvent,
  TokenCounts,
} from "@jrnxf/tiller/chat/protocol"
import type { PoolClient } from "pg"
import type { z } from "zod"

import type { AgentResult, Effort, ResultLevel } from "../define"
import type { RunSubject } from "../define/triggers"

export type TriggerKind =
  | "schedule"
  | "webhook"
  | "manual"
  | "retry"
  | "ticket"
  | "followup"
  | "reminder"
  | "finding"
export type RunTrigger = { kind: TriggerKind; detail?: Json }
export type RunPool = "plan" | "api"

export type NewRun = {
  agentId: string
  trigger: RunTrigger
  input?: Json
  title: string
  pool: RunPool
  /** Runs of one agent with the same key do not run at one time (M2 5.3). */
  groupKey?: string
  /** The failed run that a retry follows (spec 5.8). */
  retryOf?: string
  /** A retry from the failed step: what the new run starts with. */
  fork?: RunFork
  /** The ticket of a ticket run. Only the claim code of the service sets it. */
  ticket?: RunTicket
  /**
   * The issue that the pull request of the run closes (M4 6.13). Only the
   * issue label trigger sets it, and a retry or a follow-up keeps it.
   */
  issue?: number
  /**
   * The repository of a run of an agent with a workspace (M4 6.15), as
   * `owner/name`. The first open of the run copies it to the workspace row.
   */
  repository?: string
  /** The model of the run, from the allowed list of its agent (interactive session spec 5.6). */
  model?: string
  /** The effort of the run. None: `claude` picks its default. */
  effort?: Effort
  /** The pick of the router that set the model (model pick spec 6). */
  modelPickId?: string
  /**
   * The spend cap of the run, in USD. Only a ticket retry sets it (retry
   * from a workspace spec 3.4). None: the cap of the agent.
   */
  maxUsd?: number
  /** The ended run that a follow-up goes on from (interactive session 5.2). */
  continues?: string
  /** The first run of the chat. With none, the new run starts a chat. */
  chain?: string
  /**
   * The run whose handoff the owner started this run from (M4 6.16). Only
   * the start route sets it, after its check, and a retry keeps it.
   */
  handoffFrom?: string
  /** What a webhook run is about, from the select of its agent. */
  subject?: RunSubject
}

/**
 * The ticket of a ticket run (ticket loop spec 5.3): the issue and the attempt
 * of its claim. `pr.open` names its branch after them (M4 6.7). It is never a
 * tool input, so the model cannot choose it.
 */
export type RunTicket = { issue: number; attempt: number }

/**
 * The start of a run that forks the session of a failed run (spec 5.8). The
 * run is stored with these, so a fork that waits in the queue still forks
 * after a restart.
 */
export type RunFork = {
  /** The failed session. The fork gets a new id when it starts. */
  sessionId: string
  /** The MapperState the fork goes on from. */
  mapperState: Json
  /** The copied events of the reused steps, with seq 1 to n. */
  events: StoredEvent[]
  /** The rows of the reused steps. */
  steps: StepWrite[]
}

export type RetryLink = { id: string; number: number; state: RunState }

export type RunRecord = {
  id: string
  agentId: string
  number: number
  state: RunState
  trigger: { kind: TriggerKind; detail: Json | null }
  retryOf: string | null
  /** The ended run that this follow-up goes on from. */
  continues: string | null
  /** The first run of the chat of this run. The first run names itself. */
  chain: string
  input: Json | null
  title: string
  pool: RunPool
  groupKey: string | null
  ticket: RunTicket | null
  /** The issue that the pull request of the run closes (M4 6.13). */
  issue: number | null
  /**
   * The repository that the run asked for at its start (M4 6.15). Null for
   * an agent with no workspace, and for a run from before migration 0051.
   * The workspace row holds the repository that the run works on.
   */
  repository: string | null
  resultSentence: string | null
  label: string | null
  /** Null when the run picked no model: it uses the model of its agent. */
  model: string | null
  effort: Effort | null
  /** The pick of the router that set the model (model pick spec 9). */
  modelPickId: string | null
  /** The spend cap of the run. Null: the cap of its agent. */
  maxUsd: number | null
  /** As stored. The API checks it again before it sends it. */
  resultUrl: string | null
  resultLevel: ResultLevel | null
  /** What the run gives to the start form of another agent (M4 6.14). */
  handoff: StoredHandoff | null
  /** The run whose handoff the owner started this run from (M4 6.16). */
  handoffFrom: string | null
  /** When the owner dismissed the handoff offer (findings spec 5.9). */
  handoffDismissedAt: Date | null
  failedStep: number | null
  failureMessage: string | null
  /** Null for a run that is not failed, or that failed before the kind was kept. */
  failureKind: FailureKind | null
  /** The error of the SDK when the message is the last text of the model. */
  failureDetail: string | null
  /** Null for a run that is not failed, or that failed before it was kept. */
  failureCause: FailureCause | null
  sessionId: string | null
  /** The saved MapperState of the runner. This module does not read it. */
  mapperState: Json | null
  costUsd: number
  tokens: TokenCounts
  createdAt: Date
  startedAt: Date | null
  endedAt: Date | null
}

export type StepWrite = {
  step: number
  kind: StepKind
  status: StepStatus | "running"
  toolName?: string
  toolUseId?: string
  /** The Agent call of a step of a subagent (M4 8, E6). */
  parentToolUseId?: string
  durationMs?: number
  tokens?: TokenCounts
  costUsd?: number
}

export type StepRecord = {
  step: number
  kind: StepKind
  status: StepStatus | "running"
  toolName: string | null
  toolUseId: string | null
  /** The Agent call of a step of a subagent (M4 8, E6). */
  parentToolUseId: string | null
  durationMs: number | null
  tokens: TokenCounts | null
  costUsd: number | null
}

export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`The run ${runId} does not exist.`)
    this.name = "RunNotFoundError"
  }
}

export class RunNotInStateError extends Error {
  readonly state: RunState

  constructor(runId: string, state: RunState, wanted: RunState) {
    super(`The run ${runId} is ${state}, not ${wanted}.`)
    this.name = "RunNotInStateError"
    this.state = state
  }
}

type RunRow = typeof runs.$inferSelect

export function toRun(row: RunRow): RunRecord {
  if (!isRunState(row.state)) {
    throw new Error(`The run ${row.id} has an unknown state "${row.state}".`)
  }
  return {
    id: row.id,
    agentId: row.agentId,
    number: row.number,
    state: row.state,
    trigger: {
      kind: row.triggerKind as TriggerKind,
      detail: row.triggerDetail as Json | null,
    },
    retryOf: row.retryOf,
    continues: row.continues,
    chain: row.chain,
    input: row.input as Json | null,
    title: row.title,
    pool: row.pool as RunPool,
    groupKey: row.groupKey,
    ticket:
      row.ticketIssue === null || row.ticketAttempt === null
        ? null
        : { issue: row.ticketIssue, attempt: row.ticketAttempt },
    issue: row.issueNumber,
    repository: row.repository,
    resultSentence: row.resultSentence,
    label: row.label,
    model: row.model,
    effort: row.effort as Effort | null,
    modelPickId: row.modelPickId,
    maxUsd: row.maxUsd,
    resultUrl: row.resultUrl,
    resultLevel: row.resultLevel as ResultLevel | null,
    handoff:
      row.handoffTask === null
        ? null
        : { task: row.handoffTask, repository: row.handoffRepository },
    handoffFrom: row.handoffFrom,
    handoffDismissedAt: row.handoffDismissedAt,
    failedStep: row.failedStep,
    failureMessage: row.failureMessage,
    failureKind: row.failureKind as FailureKind | null,
    failureDetail: row.failureDetail,
    failureCause:
      row.failureLayer === null
        ? null
        : {
            ...(row.failureFacts as FailureFacts),
            layer: row.failureLayer as FailureLayer,
            requestId: row.failureRequest,
          },
    sessionId: row.sessionId,
    mapperState: row.mapperState as Json | null,
    costUsd: row.costUsd,
    tokens: {
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheReadTokens: row.cacheReadTokens,
      cacheCreationTokens: row.cacheCreationTokens,
      thinkingTokens: row.thinkingTokens,
    },
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  }
}

type StepRow = typeof runSteps.$inferSelect

function toStep(row: StepRow): StepRecord {
  return {
    step: row.step,
    kind: row.kind as StepKind,
    status: row.status as StepStatus | "running",
    toolName: row.toolName,
    toolUseId: row.toolUseId,
    parentToolUseId: row.parentToolUseId,
    durationMs: row.durationMs,
    tokens:
      row.inputTokens === null
        ? null
        : {
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens ?? 0,
            cacheReadTokens: row.cacheReadTokens ?? 0,
            cacheCreationTokens: row.cacheCreationTokens ?? 0,
            thinkingTokens: row.thinkingTokens ?? 0,
          },
    costUsd: row.costUsd,
  }
}

// A Json value that must stay JSON, also when it is null: the json columns of
// the schema write a null value as SQL NULL.
function jsonValue(value: Json): SQL {
  return sql`${JSON.stringify(value)}::json`
}

/** Runs `work` in one transaction on one client of the pool. */
export async function inTransaction<T>(
  db: Db,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect()
  let broken: Error | true | undefined
  // BEGIN, COMMIT and ROLLBACK wrap the Drizzle queries of `work`. Drizzle's
  // own transaction() would hand `work` a builder, not this pool client.
  try {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("BEGIN")
    const result = await work(client)
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("COMMIT")
    return result
  } catch (error) {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("ROLLBACK").catch((rollbackError: unknown) => {
      broken = rollbackError instanceof Error ? rollbackError : true
    })
    throw error
  } finally {
    // A client whose ROLLBACK failed is broken: the pool drops it.
    client.release(broken)
  }
}

/**
 * Runs the reads of `work` on one snapshot of the database, so a write that
 * commits between two of them shows in all or in none. The transaction is
 * read-only.
 */
export async function inSnapshot<T>(
  db: Db,
  work: (tx: Orm) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect()
  let broken: Error | true | undefined
  try {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const result = await work(ormOf(client))
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("COMMIT")
    return result
  } catch (error) {
    // oxlint-disable-next-line tiller/no-raw-sql -- transaction control
    await client.query("ROLLBACK").catch((rollbackError: unknown) => {
      broken = rollbackError instanceof Error ? rollbackError : true
    })
    throw error
  } finally {
    // A client whose ROLLBACK failed is broken: the pool drops it.
    client.release(broken)
  }
}

/**
 * The Drizzle query builder on a client of a transaction. Name it `tx`, so
 * the lint rule asks for run().
 */
export function ormOf(client: PoolClient): Orm {
  return drizzle({ client, schema })
}

/**
 * Runs `work` in the transaction of `tx`. A throw of `work` takes back only
 * its own writes, and the transaction can go on. Without the savepoint, one
 * failed statement ends the whole transaction.
 */
export async function inSavepoint<T>(
  tx: Orm,
  work: () => Promise<T>,
): Promise<T> {
  await run(tx.execute(sql`SAVEPOINT work`))
  try {
    return await work()
  } catch (error) {
    await run(tx.execute(sql`ROLLBACK TO SAVEPOINT work`))
    throw error
  }
}

/**
 * Creates a queued run with the next number of its agent. A run with a fork
 * gets its session, its mapper state, the copied events and the step rows
 * in the same transaction, so no reader sees a fork without its steps.
 */
export async function createRun(db: Db, newRun: NewRun): Promise<RunRecord> {
  return inTransaction(db, (client) => createRunIn(client, newRun))
}

/**
 * `createRun` in the open transaction of the caller. The run commits or rolls
 * back with the other writes of that transaction, as the claim of a ticket
 * needs (ticket loop spec 5.3). The caller must call it after `BEGIN`.
 */
export async function createRunIn(
  client: PoolClient,
  newRun: NewRun,
): Promise<RunRecord> {
  const tx = ormOf(client)
  // The upsert takes a row lock until the commit, so two creates for one
  // agent run one after the other. A rollback gives the number back.
  const [counter] = await run(
    tx
      .insert(agentRunCounters)
      .values({ agentId: newRun.agentId, lastNumber: 1 })
      .onConflictDoUpdate({
        target: agentRunCounters.agentId,
        set: { lastNumber: sql`${agentRunCounters.lastNumber} + 1` },
      })
      .returning({ lastNumber: agentRunCounters.lastNumber }),
  )
  if (!counter) throw new Error("The run counter returned no row.")
  // The id is made here, so the first run of a chat can name itself.
  const id = randomUUID()
  const [row] = await run(
    tx
      .insert(runs)
      .values({
        id,
        chain: newRun.chain ?? id,
        continues: newRun.continues ?? null,
        agentId: newRun.agentId,
        number: counter.lastNumber,
        triggerKind: newRun.trigger.kind,
        triggerDetail: newRun.trigger.detail ?? null,
        retryOf: newRun.retryOf ?? null,
        input: newRun.input ?? null,
        title: newRun.title,
        pool: newRun.pool,
        sessionId: newRun.fork?.sessionId ?? null,
        mapperState: newRun.fork?.mapperState ?? null,
        groupKey: newRun.groupKey ?? null,
        ticketIssue: newRun.ticket?.issue ?? null,
        ticketAttempt: newRun.ticket?.attempt ?? null,
        issueNumber: newRun.issue ?? null,
        repository: newRun.repository ?? null,
        handoffFrom: newRun.handoffFrom ?? null,
        model: newRun.model ?? null,
        effort: newRun.effort ?? null,
        modelPickId: newRun.modelPickId ?? null,
        maxUsd: newRun.maxUsd ?? null,
        subjectRepository: newRun.subject?.repository ?? null,
        subjectBranch: newRun.subject?.branch ?? null,
        subjectPullRequest: newRun.subject?.pullRequest ?? null,
      })
      .returning(),
  )
  if (!row) throw new Error("The insert of the run returned no row.")
  // A new run of a thread is new information, so it ends a snooze
  // (needs-you sidebar, decision 5). A follow-up joins the chain. A retry
  // starts its own chain, so it ends the snooze of the thread it retries.
  if (newRun.chain !== undefined) {
    await run(
      tx
        .update(threads)
        .set({ snoozedUntil: null })
        .where(eq(threads.chain, newRun.chain)),
    )
  }
  if (newRun.retryOf !== undefined) {
    const retried = tx
      .select({ chain: runs.chain })
      .from(runs)
      .where(eq(runs.id, newRun.retryOf))
    await run(
      tx
        .update(threads)
        .set({ snoozedUntil: null })
        .where(inArray(threads.chain, retried)),
    )
  }
  if (newRun.fork !== undefined) {
    await appendEventsWith(tx, row.id, newRun.fork.events)
    for (const step of newRun.fork.steps) {
      await upsertStepWith(tx, row.id, step)
    }
  }
  return toRun(row)
}

/**
 * True when another run of the same agent with the same group key has started
 * and not ended. False for a run with no key.
 */
export async function isGroupKeyTaken(db: Db, runId: string): Promise<boolean> {
  const other = alias(runs, "other")
  const rows = await run(
    db.orm
      .select({ one: sql`1` })
      .from(runs)
      .innerJoin(
        other,
        and(eq(other.agentId, runs.agentId), eq(other.groupKey, runs.groupKey)),
      )
      .where(
        and(
          eq(runs.id, runId),
          ne(other.id, runs.id),
          sql`${other.state} IN ('running', 'waiting')`,
        ),
      )
      .limit(1),
  )
  return rows.length > 0
}

/**
 * True for the error of a move that would start a second run of one group key:
 * another worker started one after the check of isGroupKeyTaken.
 */
export function isGroupKeyConflict(error: unknown): boolean {
  const { code, constraint } = (error ?? {}) as {
    code?: string
    constraint?: string
  }
  return code === "23505" && constraint === "runs_group_key_idx"
}

/** The retries of a run, oldest first: the other end of `retryOf`. */
export async function listRetries(db: Db, runId: string): Promise<RetryLink[]> {
  const rows = await run(
    db.orm
      .select({ id: runs.id, number: runs.number, state: runs.state })
      .from(runs)
      .where(eq(runs.retryOf, runId))
      .orderBy(runs.number),
  )
  return rows.map((row) => {
    if (!isRunState(row.state)) {
      throw new Error(`The run ${row.id} has an unknown state "${row.state}".`)
    }
    return { id: row.id, number: row.number, state: row.state }
  })
}

export async function getRun(db: Db, runId: string): Promise<RunRecord | null> {
  const [row] = await run(db.orm.select().from(runs).where(eq(runs.id, runId)))
  return row ? toRun(row) : null
}

/** The runs of these ids, in no order. An id with no run is left out. */
export async function listRunsById(
  db: Db,
  ids: readonly string[],
): Promise<RunRecord[]> {
  if (ids.length === 0) return []
  const rows = await run(
    db.orm
      .select()
      .from(runs)
      .where(inArray(runs.id, [...ids])),
  )
  return rows.map(toRun)
}

export async function getRunWithSteps(
  db: Db,
  runId: string,
): Promise<{ run: RunRecord; steps: StepRecord[] } | null> {
  const found = await getRun(db, runId)
  if (!found) return null
  const rows = await run(
    db.orm
      .select()
      .from(runSteps)
      .where(eq(runSteps.runId, runId))
      .orderBy(runSteps.step),
  )
  return { run: found, steps: rows.map(toStep) }
}

/**
 * Moves a run through the state machine. The row lock makes two writers wait
 * for each other: the second one sees the new state, and throws
 * InvalidRunMoveError if the move from it is not allowed.
 */
export async function moveRun(
  db: Db,
  runId: string,
  to: RunState,
  detail: MoveDetail = {},
): Promise<RunRecord> {
  return inTransaction(db, (client) => moveRunIn(client, runId, to, detail))
}

/** Locks the row of a run until the end of the transaction of `client`. */
export async function lockRunIn(
  client: PoolClient,
  runId: string,
): Promise<RunRecord> {
  const tx = ormOf(client)
  const [row] = await run(
    tx.select().from(runs).where(eq(runs.id, runId)).for("update"),
  )
  if (!row) throw new RunNotFoundError(runId)
  return toRun(row)
}

/** moveRun in the transaction of `client`. */
export async function moveRunIn(
  client: PoolClient,
  runId: string,
  to: RunState,
  detail: MoveDetail = {},
): Promise<RunRecord> {
  const from = (await lockRunIn(client, runId)).state
  const next = transition(from, to, detail)
  const message = next.failure?.message ?? null
  const tx = ormOf(client)
  const [updated] = await run(
    tx
      .update(runs)
      .set({
        state: next.state,
        ...(next.state === "running"
          ? { startedAt: sql`COALESCE(${runs.startedAt}, now())` }
          : {}),
        ...(isTerminalState(next.state) ? { endedAt: sql`now()` } : {}),
        failedStep: next.failure?.step ?? null,
        failureMessage: message,
        failureKind:
          next.failure === null ? null : (next.failure.kind ?? "platform"),
        failureDetail: next.failure?.detail ?? null,
        failureLayer: next.failure?.cause?.layer ?? null,
        failureRequest: next.failure?.cause?.requestId ?? null,
        failureFacts:
          next.failure?.cause === undefined
            ? null
            : factsOf(next.failure.cause),
        // A failed run shows its failure when no result sentence came first.
        resultSentence: sql`COALESCE(${runs.resultSentence}, ${message}::text)`,
      })
      .where(eq(runs.id, runId))
      .returning(),
  )
  if (!updated) throw new RunNotFoundError(runId)
  // A run that resumes after the owner answered is new work on the thread, so
  // it ends a snooze, as a new run does (needs-you sidebar, decision 5).
  if (next.state === "running" && from !== "running") {
    await run(
      tx
        .update(threads)
        .set({ snoozedUntil: null })
        .where(eq(threads.chain, updated.chain)),
    )
  }
  return toRun(updated)
}

/**
 * Stores the result sentence, the label and the link when the result arrives
 * (spec 5.3). A later call replaces an earlier one, as a resumed run ends with
 * a new result.
 */
export async function storeRunResult(
  db: Db,
  runId: string,
  result: {
    structuredOutput: unknown
    text: string | null
    schema?: z.ZodType<AgentResult>
    /**
     * The link that the service itself found, in place of the link of the
     * result. A run with a workspace passes the pull request that `pr.open`
     * opened, or null (M4 6.7).
     */
    url?: string | null
  },
): Promise<DerivedResult> {
  const derived = {
    ...deriveResult(result),
    ...(result.url === undefined ? {} : { url: result.url }),
  }
  await updateRun(db, runId, {
    resultSentence: derived.sentence,
    label: derived.label,
    resultUrl: derived.url,
    resultLevel: derived.level,
    handoffTask: derived.handoff?.task ?? null,
    handoffRepository: derived.handoff?.repository ?? null,
  })
  return derived
}

type UpdateValues = PgUpdateSetSource<typeof runs>

/** Updates one run, and throws RunNotFoundError when it does not exist. */
async function updateRun(
  db: Db,
  runId: string,
  values: UpdateValues,
): Promise<void> {
  const rows = await run(
    db.orm
      .update(runs)
      .set(values)
      .where(eq(runs.id, runId))
      .returning({ id: runs.id }),
  )
  if (rows.length === 0) throw new RunNotFoundError(runId)
}

/** Saves what a resume needs (spec 5.5): the session and the mapper state. */
export async function setRunSession(
  db: Db,
  runId: string,
  session: { sessionId: string | null; mapperState: Json },
): Promise<void> {
  await updateRun(db, runId, {
    sessionId: session.sessionId,
    mapperState: jsonValue(session.mapperState),
  })
}

/** Sets the totals of a run. The SDK reports running totals, so it replaces. */
export async function setRunUsage(
  db: Db,
  runId: string,
  usage: { costUsd: number; tokens: TokenCounts },
): Promise<void> {
  await updateRun(db, runId, {
    costUsd: usage.costUsd,
    inputTokens: usage.tokens.inputTokens,
    outputTokens: usage.tokens.outputTokens,
    cacheReadTokens: usage.tokens.cacheReadTokens,
    cacheCreationTokens: usage.tokens.cacheCreationTokens,
    thinkingTokens: usage.tokens.thinkingTokens,
  })
}

/**
 * Adds USD to the cost of a run. For a stream that ended with no result,
 * whose settled queries still cost money.
 */
export async function addRunCost(
  db: Db,
  runId: string,
  costUsd: number,
): Promise<void> {
  await updateRun(db, runId, {
    costUsd: sql`${runs.costUsd} + ${costUsd}`,
  })
}

/** The milliseconds that a run spent in `running` so far (M4 6.9). */
export async function getRunningMs(db: Db, runId: string): Promise<number> {
  const [row] = await run(
    db.orm
      .select({ runningMs: runs.runningMs })
      .from(runs)
      .where(eq(runs.id, runId)),
  )
  if (row === undefined) throw new RunNotFoundError(runId)
  return row.runningMs
}

/** Marks the start of a stream, for the recovery after a crash. */
export async function markRunningSince(db: Db, runId: string): Promise<void> {
  await updateRun(db, runId, { runningSince: sql`now()` })
}

/** Adds the time of one stream to the running time of a run. */
export async function addRunningMs(
  db: Db,
  runId: string,
  ms: number,
): Promise<void> {
  await updateRun(db, runId, {
    runningMs: sql`${runs.runningMs} + ${Math.max(0, Math.round(ms))}`,
    runningSince: null,
  })
}

/**
 * Adds the time of a stream that a crash cut off: from its start to the
 * last event of the run, as the time of the crash is not known. A stream
 * that ended its own way has no start left, so a second call adds nothing.
 */
export async function addCutRunningMs(db: Db, runId: string): Promise<void> {
  const lastEvent = sql`(SELECT max(${runEvents.createdAt}) FROM ${runEvents}
    WHERE ${runEvents.runId} = ${runs.id})`
  await run(
    db.orm
      .update(runs)
      .set({
        runningMs: sql`${runs.runningMs} + GREATEST(0, round(1000 * extract(epoch FROM
          COALESCE(${lastEvent}, ${runs.runningSince}) - ${runs.runningSince})))::bigint`,
        runningSince: null,
      })
      .where(and(eq(runs.id, runId), isNotNull(runs.runningSince))),
  )
}

/**
 * Writes a step, or updates it. A field that is not given keeps its value,
 * so the start of a step and its end can write one row in two calls.
 */
export async function upsertStep(
  db: Db,
  runId: string,
  step: StepWrite,
): Promise<void> {
  await upsertStepWith(db.orm, runId, step)
}

// The new value of an upsert, or the stored one when the new one is null.
function newOrKept(column: PgColumn): SQL {
  return sql`COALESCE(excluded.${sql.identifier(column.name)}, ${column})`
}

async function upsertStepWith(
  orm: Orm,
  runId: string,
  step: StepWrite,
): Promise<void> {
  const tokens = step.tokens
  await run(
    orm
      .insert(runSteps)
      .values({
        runId,
        step: step.step,
        kind: step.kind,
        status: step.status,
        toolName: step.toolName ?? null,
        toolUseId: step.toolUseId ?? null,
        parentToolUseId: step.parentToolUseId ?? null,
        durationMs: step.durationMs ?? null,
        inputTokens: tokens?.inputTokens ?? null,
        outputTokens: tokens?.outputTokens ?? null,
        cacheReadTokens: tokens?.cacheReadTokens ?? null,
        cacheCreationTokens: tokens?.cacheCreationTokens ?? null,
        thinkingTokens: tokens?.thinkingTokens ?? null,
        costUsd: step.costUsd ?? null,
      })
      .onConflictDoUpdate({
        target: [runSteps.runId, runSteps.step],
        set: {
          kind: sql`excluded.kind`,
          status: sql`excluded.status`,
          toolName: newOrKept(runSteps.toolName),
          toolUseId: newOrKept(runSteps.toolUseId),
          parentToolUseId: newOrKept(runSteps.parentToolUseId),
          durationMs: newOrKept(runSteps.durationMs),
          inputTokens: newOrKept(runSteps.inputTokens),
          outputTokens: newOrKept(runSteps.outputTokens),
          cacheReadTokens: newOrKept(runSteps.cacheReadTokens),
          cacheCreationTokens: newOrKept(runSteps.cacheCreationTokens),
          thinkingTokens: newOrKept(runSteps.thinkingTokens),
          costUsd: newOrKept(runSteps.costUsd),
        },
      }),
  )
}

/**
 * Writes a step end to the log and to its step row in one transaction, so a
 * crash cannot leave the end in the log and the row open: the next rebuild
 * of the log would not list that step again.
 */
export async function appendStepEnd(
  db: Db,
  runId: string,
  event: Extract<StoredEvent, { type: "step.end" }>,
): Promise<void> {
  await inTransaction(db, async (client) => {
    const tx = ormOf(client)
    await appendEventsWith(tx, runId, [event])
    await upsertStepWith(tx, runId, {
      step: event.step,
      kind: event.kind,
      status: event.status,
      durationMs: event.durationMs,
    })
  })
}

/**
 * Ends each open step of a run as `stopped`, in the log and in its row, in
 * the transaction of `client`. A run that ends gets no more events, so a
 * step that its end cut off would look live for good: the call of a child
 * that died, or a call that waited for an answer. The log is the truth, as
 * in recovery: a step is open when it has a start and no end there, and it
 * counts from its start, or from the last start of the stream, to the last
 * event. So a wait for the owner or a stop of the service is not part of it.
 */
export async function stopOpenStepsIn(
  client: PoolClient,
  runId: string,
): Promise<StoredEvent[]> {
  const tx = ormOf(client)
  const ended = alias(runEvents, "ended")
  const starts = await run(
    tx
      .select({
        step: sql<number>`(${runEvents.event}->>'step')::int`,
        kind: sql<StepKind>`${runEvents.event}->>'kind'`,
        at: runEvents.createdAt,
      })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          eq(runEvents.type, "step.start"),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(ended)
              .where(
                and(
                  eq(ended.runId, runId),
                  eq(ended.type, "step.end"),
                  sql`${ended.event}->>'step' = ${runEvents.event}->>'step'`,
                ),
              ),
          ),
        ),
      )
      .orderBy(runEvents.seq),
  )
  if (starts.length === 0) return []
  const [bounds] = await run(
    tx
      .select({
        lastAt: max(runEvents.createdAt),
        streamAt:
          sql`max(${runEvents.createdAt}) FILTER (WHERE ${runEvents.type} = 'run.start')`.mapWith(
            runEvents.createdAt,
          ),
      })
      .from(runEvents)
      .where(eq(runEvents.runId, runId)),
  )
  const lastMs = bounds?.lastAt?.getTime() ?? 0
  const streamMs = bounds?.streamAt?.getTime() ?? 0
  // A fork copies the start of a step, so one step can have two.
  const open = new Map(starts.map((start) => [start.step, start]))
  const ends: StepEndEvent[] = [...open.values()].map(({ step, kind, at }) => ({
    type: "step.end",
    step,
    kind,
    status: "stopped",
    durationMs: Math.min(
      MAX_INTEGER,
      Math.max(0, lastMs - Math.max(at.getTime(), streamMs)),
    ),
  }))
  const events = await appendServiceEventsIn(client, runId, ends)
  for (const end of ends) {
    await upsertStepWith(tx, runId, {
      step: end.step,
      kind: end.kind,
      status: end.status,
      durationMs: end.durationMs,
    })
  }
  return events
}

// The largest value of a Postgres integer column.
const MAX_INTEGER = 2 ** 31 - 1

// The given value, or the stored one when the value is null.
function givenOrKept(value: number | undefined, column: PgColumn): SQL {
  return sql`COALESCE(${value ?? null}, ${column})`
}

/**
 * Adds the tokens or the cost of a step to its row and changes nothing else.
 * The usage of a step can come after the end of the step, so this does not
 * need the kind or the status. Returns false when the step has no row.
 */
export async function addStepMetrics(
  db: Db,
  runId: string,
  step: number,
  metrics: { tokens?: TokenCounts; costUsd?: number },
): Promise<boolean> {
  const tokens = metrics.tokens
  const rows = await run(
    db.orm
      .update(runSteps)
      .set({
        inputTokens: givenOrKept(tokens?.inputTokens, runSteps.inputTokens),
        outputTokens: givenOrKept(tokens?.outputTokens, runSteps.outputTokens),
        cacheReadTokens: givenOrKept(
          tokens?.cacheReadTokens,
          runSteps.cacheReadTokens,
        ),
        cacheCreationTokens: givenOrKept(
          tokens?.cacheCreationTokens,
          runSteps.cacheCreationTokens,
        ),
        thinkingTokens: givenOrKept(
          tokens?.thinkingTokens,
          runSteps.thinkingTokens,
        ),
        costUsd: givenOrKept(metrics.costUsd, runSteps.costUsd),
      })
      .where(and(eq(runSteps.runId, runId), eq(runSteps.step, step)))
      .returning({ step: runSteps.step }),
  )
  return rows.length > 0
}

/**
 * The queued, running and waiting runs, oldest first. The predicate is the one
 * of `runs_live_idx`, so the index serves the query.
 */
export async function listLiveRuns(db: Db): Promise<RunRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(runs)
      .where(sql`${runs.state} IN ('queued', 'running', 'waiting')`)
      .orderBy(runs.createdAt, runs.number, runs.id),
  )
  return rows.map(toRun)
}

/** The runs in one state, oldest first: the order of a queue. */
export async function listRunsInState(
  db: Db,
  state: RunState,
): Promise<RunRecord[]> {
  const rows = await run(
    db.orm
      .select()
      .from(runs)
      .where(eq(runs.state, state))
      .orderBy(runs.createdAt, runs.number, runs.id),
  )
  return rows.map(toRun)
}

/**
 * Appends stored events in seq order. An event whose (run, seq) is in the log
 * is skipped, so a replay adds nothing. Returns the number of new rows.
 */
export async function appendEvents(
  db: Db,
  runId: string,
  events: readonly StoredEvent[],
): Promise<number> {
  return (await appendEventsWith(db.orm, runId, events)).size
}

// The time that the log took each event object that this module wrote: the
// `created_at` of its row, which a replay of the event gives too. A live
// notice of the event reads it here, so a live client and a replay show one
// time. A WeakMap, so an event that nobody holds any more is not kept.
const loggedTimes = new WeakMap<StoredEvent, Date>()

// The time of an event row: the time of the insert. The column default
// now() is the start of the transaction, and a service write can wait on
// the run lock first. Then its event would have a time before an event with
// a lower seq, and a duration between them would read too short.
const loggedNow = sql`clock_timestamp()`

/**
 * The time that the log took an event that this module wrote or found in the
 * log. Undefined for any other event object.
 */
export function loggedAt(event: StoredEvent): Date | undefined {
  return loggedTimes.get(event)
}

/**
 * Appends one stored event and returns the time that the log took it: the
 * time that a replay of the event gives too. When the log had the event
 * already, this is the time of that row. Undefined when the row of the seq
 * holds another type of event, or is gone: then no time is known.
 */
export async function appendEvent(
  db: Db,
  runId: string,
  event: StoredEvent,
): Promise<Date | undefined> {
  const logged = await appendEventsWith(db.orm, runId, [event])
  const at = logged.get(event.seq)
  if (at !== undefined) return at
  const [row] = await run(
    db.orm
      .select({ type: runEvents.type, at: runEvents.createdAt })
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), eq(runEvents.seq, event.seq))),
  )
  if (row === undefined || row.type !== event.type) return undefined
  loggedTimes.set(event, row.at)
  return row.at
}

/**
 * One past the last seq in the log of the run: 1 for a run with no event.
 * A stream starts there, after the events that the service wrote before it.
 */
export async function nextEventSeq(db: Db, runId: string): Promise<number> {
  const [last] = await run(
    db.orm
      .select({ seq: sql<number>`COALESCE(MAX(${runEvents.seq}), 0)` })
      .from(runEvents)
      .where(eq(runEvents.runId, runId)),
  )
  return Number(last?.seq ?? 0) + 1
}

/**
 * The state of the last `sandbox` event of each run (interactive session
 * 5.7). A run with no such event is not in the map. One query per run: the
 * primary key reads the log back from its end to the last `sandbox` event.
 * The `running` event comes at the attach, so the read covers about the
 * current stream, not the whole log. The callers pass the live runs only.
 */
export async function lastSandboxStates(
  db: Db,
  runIds: readonly string[],
): Promise<Map<string, SandboxEvent["state"]>> {
  const states = await Promise.all(
    runIds.map((runId) => lastSandboxState(db, runId)),
  )
  const found = new Map<string, SandboxEvent["state"]>()
  for (const [index, runId] of runIds.entries()) {
    const state = states[index]
    if (state !== undefined) found.set(runId, state)
  }
  return found
}

async function lastSandboxState(
  db: Db,
  runId: string,
): Promise<SandboxEvent["state"] | undefined> {
  const [row] = await run(
    db.orm
      .select({ event: runEvents.event })
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), eq(runEvents.type, "sandbox")))
      .orderBy(desc(runEvents.seq))
      .limit(1),
  )
  return (row?.event as SandboxEvent | undefined)?.state
}

// The time of each new row by its seq.
async function appendEventsWith(
  orm: Orm,
  runId: string,
  events: readonly StoredEvent[],
): Promise<Map<number, Date>> {
  if (events.length === 0) return new Map()
  const sorted = [...events].toSorted((a, b) => a.seq - b.seq)
  for (const [index, event] of sorted.entries()) {
    if (!Number.isInteger(event.seq) || event.seq < 1) {
      throw new Error(`An event needs a seq of 1 or more. Got ${event.seq}.`)
    }
    if (index > 0 && sorted[index - 1]?.seq === event.seq) {
      throw new Error(`Two events in one batch have the seq ${event.seq}.`)
    }
  }
  // One statement with three array parameters, so a batch of any size has
  // four parameters. json keeps a NUL escape and a lone surrogate.
  // JSON.stringify writes a lone surrogate as an escape, so the text has no
  // raw invalid character.
  const seqs = sql.param(sorted.map((event) => event.seq))
  const types = sql.param(sorted.map((event) => event.type))
  const bodies = sql.param(sorted.map((event) => JSON.stringify(event)))
  const inserted = await run(
    orm.execute<{ seq: number; created_at: Date | string }>(
      sql`INSERT INTO ${runEvents} (run_id, seq, type, event, created_at)
        SELECT ${runId}, t.seq, t.type, t.event::json, ${loggedNow}
        FROM unnest(${seqs}::int[], ${types}::text[], ${bodies}::text[])
          AS t(seq, type, event)
        ORDER BY t.seq
        ON CONFLICT (run_id, seq) DO NOTHING
        RETURNING seq, created_at`,
    ),
  )
  const logged = new Map(
    inserted.rows.map((row) => [Number(row.seq), new Date(row.created_at)]),
  )
  for (const event of sorted) {
    const at = logged.get(event.seq)
    if (at !== undefined) loggedTimes.set(event, at)
  }
  return logged
}

/**
 * Appends the end marker of a cancelled run after its last event, with the
 * next seq and the last step of the run. The caller makes sure that no stream
 * of the run writes any more.
 */
export async function appendCancelMarker(
  db: Db,
  runId: string,
  from: RunCancelEvent["from"],
): Promise<StoredEvent> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // The run row lock orders this write against any other writer of the run.
    const locked = await run(
      tx
        .select({ id: runs.id })
        .from(runs)
        .where(eq(runs.id, runId))
        .for("update"),
    )
    if (locked.length === 0) throw new RunNotFoundError(runId)
    const [last] = await run(
      tx
        .select({
          seq: sql<number>`(SELECT COALESCE(MAX(${runEvents.seq}), 0)
            FROM ${runEvents} WHERE ${runEvents.runId} = ${runId})`,
          step: sql<number | null>`(SELECT MAX(${runSteps.step})
            FROM ${runSteps} WHERE ${runSteps.runId} = ${runId})`,
        })
        .from(runs)
        .where(eq(runs.id, runId)),
    )
    const seq = (last?.seq ?? 0) + 1
    const event: StoredEvent = {
      type: "run.cancel",
      from,
      step: last?.step ?? null,
      seq,
    }
    const [row] = await run(
      tx
        .insert(runEvents)
        .values({ runId, seq, type: event.type, event, createdAt: loggedNow })
        .returning({ at: runEvents.createdAt }),
    )
    if (row !== undefined) loggedTimes.set(event, row.at)
    return event
  })
}

/** An event that the service writes into the log of a run, not the runner. */
export type ServiceEventBody =
  | NoteEvent
  | SteerDropEvent
  | ApprovalEvent
  | ApprovalUpdateEvent
  | ModelSpendEvent
  | SandboxEvent
  | SandboxNetworkEvent
  | SandboxProfileEvent
  | StepEndEvent

/**
 * Appends events of the service after the last event of the run. The seq
 * is also at or above the nextSeq of the saved mapper state, which then
 * moves past them, so a resumed stream does not reuse a seq: appendEvents
 * would skip that event. With `inState`, a run in another state gets
 * nothing and the call throws RunNotInStateError.
 */
export async function appendServiceEvents(
  db: Db,
  runId: string,
  bodies: readonly ServiceEventBody[],
  options: { inState?: RunState } = {},
): Promise<StoredEvent[]> {
  return inTransaction(db, (client) =>
    appendServiceEventsIn(client, runId, bodies, options),
  )
}

/** appendServiceEvents in the transaction of `client`. */
export async function appendServiceEventsIn(
  client: PoolClient,
  runId: string,
  bodies: readonly ServiceEventBody[],
  options: { inState?: RunState } = {},
): Promise<StoredEvent[]> {
  const tx = ormOf(client)
  // The row lock orders this write against a move of the run and against
  // the other writers of the service.
  const [row] = await run(
    tx
      .select({ state: runs.state, mapperState: runs.mapperState })
      .from(runs)
      .where(eq(runs.id, runId))
      .for("update"),
  )
  if (row === undefined) throw new RunNotFoundError(runId)
  if (!isRunState(row.state)) {
    throw new Error(`The run ${runId} has an unknown state "${row.state}".`)
  }
  if (options.inState !== undefined && row.state !== options.inState) {
    throw new RunNotInStateError(runId, row.state, options.inState)
  }
  if (bodies.length === 0) return []
  const [last] = await run(
    tx
      .select({ seq: sql<number>`COALESCE(MAX(${runEvents.seq}), 0)` })
      .from(runEvents)
      .where(eq(runEvents.runId, runId)),
  )
  const mapperState = row.mapperState as Json | null
  const savedNext =
    typeof mapperState === "object" &&
    mapperState !== null &&
    !Array.isArray(mapperState) &&
    typeof mapperState.nextSeq === "number"
      ? mapperState.nextSeq
      : 1
  const first = Math.max((last?.seq ?? 0) + 1, savedNext)
  const events: StoredEvent[] = bodies.map((body, index) => ({
    ...body,
    seq: first + index,
  }))
  for (const event of events) {
    const [row] = await run(
      tx
        .insert(runEvents)
        .values({
          runId,
          seq: event.seq,
          type: event.type,
          event,
          createdAt: loggedNow,
        })
        .returning({ at: runEvents.createdAt }),
    )
    if (row !== undefined) loggedTimes.set(event, row.at)
  }
  if (
    typeof mapperState === "object" &&
    mapperState !== null &&
    !Array.isArray(mapperState)
  ) {
    await run(
      tx
        .update(runs)
        .set({
          mapperState: { ...mapperState, nextSeq: first + events.length },
        })
        .where(eq(runs.id, runId)),
    )
  }
  return events
}

/**
 * The notes after the last result or answer of the run, in order: what the
 * owner sent for the coming answer (spec 5.8). An answer takes them, and a
 * resume takes the notes that came after the last answer.
 */
export async function readPendingNotes(
  db: Db,
  runId: string,
): Promise<(NoteEvent & { seq: number })[]> {
  const client = await db.pool.connect()
  try {
    return await readPendingNotesIn(client, runId)
  } finally {
    client.release()
  }
}

/** readPendingNotes in the transaction of `client`. */
export async function readPendingNotesIn(
  client: PoolClient,
  runId: string,
): Promise<(NoteEvent & { seq: number })[]> {
  const tx = ormOf(client)
  const answered = sql`(SELECT COALESCE(MAX(${runEvents.seq}), 0)
    FROM ${runEvents} WHERE ${runEvents.runId} = ${runId}
      AND ${runEvents.type} IN ('result', 'approval.update'))`
  const rows = await run(
    tx
      .select({ event: runEvents.event })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          eq(runEvents.type, "note"),
          gt(runEvents.seq, answered),
        ),
      )
      .orderBy(runEvents.seq),
  )
  return rows.map((row) => row.event as NoteEvent & { seq: number })
}

/** The events with a seq above `afterSeq`, in order. */
export async function readEventsAfter(
  db: Db,
  runId: string,
  afterSeq: number,
  options: { limit?: number } = {},
): Promise<StoredEvent[]> {
  const log = await readEventLog(db, runId, { ...options, afterSeq })
  return log.map((entry) => entry.event)
}

/** One event of the log with the time that the log took it. */
export type LoggedEvent = { event: StoredEvent; at: Date }

/**
 * The log of a run with the time of each event, in order: for recovery (T31)
 * and the replay of SSE (T15). With no options it is the whole log.
 */
export async function readEventLog(
  db: Db,
  runId: string,
  options: { afterSeq?: number; limit?: number } = {},
): Promise<LoggedEvent[]> {
  const query = db.orm
    .select({ event: runEvents.event, at: runEvents.createdAt })
    .from(runEvents)
    .where(
      and(eq(runEvents.runId, runId), gt(runEvents.seq, options.afterSeq ?? 0)),
    )
    .orderBy(runEvents.seq)
    .$dynamic()
  const rows = await run(
    options.limit === undefined ? query : query.limit(options.limit),
  )
  return rows.map((row) => {
    const event = row.event as StoredEvent
    loggedTimes.set(event, row.at)
    return { event, at: row.at }
  })
}

const defaultPageSize = 50
const maxPageSize = 200

/**
 * The runs of one agent, newest first. `before` is the cursor: the number of
 * the last run of the page before. `nextCursor` is null on the last page.
 */
export async function listRuns(
  db: Db,
  agentId: string,
  options: { limit?: number; before?: number } = {},
): Promise<{ runs: RunRecord[]; nextCursor: number | null }> {
  const limit = options.limit ?? defaultPageSize
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
    throw new Error(`The limit must be from 1 to ${maxPageSize}. Got ${limit}.`)
  }
  const rows = await run(
    db.orm
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.agentId, agentId),
          options.before === undefined
            ? undefined
            : lt(runs.number, options.before),
        ),
      )
      .orderBy(desc(runs.number))
      .limit(limit + 1),
  )
  const page = rows.slice(0, limit).map(toRun)
  const last = page.at(-1)
  return {
    runs: page,
    nextCursor: rows.length > limit && last ? last.number : null,
  }
}

// The count of each state, with 0 for a state with no run.
function countByState(
  rows: readonly { state: string; count: number }[],
): Record<RunState, number> {
  const counts: Record<RunState, number> = {
    queued: 0,
    running: 0,
    waiting: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  }
  for (const row of rows) {
    if (isRunState(row.state)) counts[row.state] = row.count
  }
  return counts
}

/** The number of runs of one agent in each state. A state with none is 0. */
export async function countRunsByState(
  db: Db,
  agentId: string,
): Promise<Record<RunState, number>> {
  return countAllRunsByState(db, { agentId })
}

export type AllRunsFilter = {
  /** Only the runs of this agent. */
  agentId?: string
  /** Only the runs with this trigger. */
  trigger?: TriggerKind
}

/** The cursor of the list of all runs: the time and the id of its last run. */
export type AllRunsCursor = { ms: number; id: string }

// Runs of one millisecond are told apart by id, so a page never cuts between
// two of them and loses one. The zone argument makes the call immutable, so
// `runs_created_ms_idx` holds it and the newest page reads no sort. A cut
// to the millisecond is the same in each zone.
const stamp = sql`date_trunc('milliseconds', ${runs.createdAt}, 'UTC')`

function allRunsWhere(filter: AllRunsFilter): SQL | undefined {
  return and(
    filter.agentId === undefined ? undefined : eq(runs.agentId, filter.agentId),
    filter.trigger === undefined
      ? undefined
      : eq(runs.triggerKind, filter.trigger),
  )
}

/**
 * The runs of all agents, newest first. `before` is the cursor of the last run
 * of the page before. `nextCursor` is null on the last page.
 */
export async function listAllRuns(
  db: Db,
  options: AllRunsFilter & { limit?: number; before?: AllRunsCursor } = {},
): Promise<{ runs: RunRecord[]; nextCursor: AllRunsCursor | null }> {
  const limit = options.limit ?? defaultPageSize
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
    throw new Error(`The limit must be from 1 to ${maxPageSize}. Got ${limit}.`)
  }
  const before = options.before
  const rows = await run(
    db.orm
      .select()
      .from(runs)
      .where(
        and(
          allRunsWhere(options),
          before === undefined
            ? undefined
            : sql`(${stamp}, ${runs.id}) < (${new Date(before.ms).toISOString()}::timestamptz, ${before.id}::uuid)`,
        ),
      )
      .orderBy(desc(stamp), desc(runs.id))
      .limit(limit + 1),
  )
  const page = rows.slice(0, limit).map(toRun)
  const last = page.at(-1)
  return {
    runs: page,
    nextCursor:
      rows.length > limit && last
        ? { ms: last.createdAt.getTime(), id: last.id }
        : null,
  }
}

/** The number of runs in each state over all agents, or the agent and trigger. */
export async function countAllRunsByState(
  db: Db,
  filter: AllRunsFilter = {},
): Promise<Record<RunState, number>> {
  const rows = await run(
    db.orm
      .select({ state: runs.state, count: count() })
      .from(runs)
      .where(allRunsWhere(filter))
      .groupBy(runs.state),
  )
  return countByState(rows)
}

/**
 * Stores the pick of the router on a run that has no model yet (model pick
 * spec 6). A run that has one keeps it, so a second call changes nothing.
 * Returns the run as stored.
 */
export async function storeRunPick(
  db: Db,
  runId: string,
  pick: { model: string; effort: Effort; modelPickId: string },
): Promise<RunRecord> {
  await run(
    db.orm
      .update(runs)
      .set(pick)
      .where(and(eq(runs.id, runId), isNull(runs.model))),
  )
  const stored = await getRun(db, runId)
  if (stored === null) throw new RunNotFoundError(runId)
  return stored
}
