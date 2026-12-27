// The outcomes of the runs of each agent in a window (run outcomes spec
// 5.2 to 5.4): runs, cost, pull requests, time in each state and handoffs.
// Each number comes from stored rows at read time, so the history counts
// with no backfill. The window selects runs by `created_at`, and every
// number comes from those runs.

import {
  and,
  count,
  eq,
  exists,
  gte,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  sum,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { run, type Db, type Orm } from "./pool"
import { approvals, pullRequestStates, runs, workspaces } from "./schema"
import { inSnapshot } from "./transaction"

export type OutcomeWindow = {
  from: Date
  to: Date
  /** One agent, or all agents with a run in the window. */
  agentId?: string
}

export type AgentOutcomes = {
  agentId: string
  runs: {
    total: number
    succeeded: number
    failed: number
    cancelled: number
    /** Queued, running or waiting. */
    live: number
  }
  costUsd: number
  pullRequests: {
    merged: number
    closed: number
    open: number
    /** No stored state yet. */
    unknown: number
  }
  /** Null with no merged pull request. */
  usdPerMergedPullRequest: number | null
  /** Milliseconds, summed over the runs. */
  time: {
    queuedMs: number
    workedMs: number
    waitedOnOwnerMs: number
    waitedOnBudgetMs: number
    /** Wall clock minus the four above: a stop, a resume. */
    otherMs: number
  }
  handoffs: {
    offered: number
    /** Offered runs that at least one run names in `handoff_from`. */
    taken: number
  }
}

function windowOf(window: OutcomeWindow): SQL | undefined {
  return and(
    gte(runs.createdAt, window.from),
    lt(runs.createdAt, window.to),
    window.agentId === undefined ? undefined : eq(runs.agentId, window.agentId),
  )
}

export function emptyOutcomes(agentId: string): AgentOutcomes {
  return {
    agentId,
    runs: { total: 0, succeeded: 0, failed: 0, cancelled: 0, live: 0 },
    costUsd: 0,
    pullRequests: { merged: 0, closed: 0, open: 0, unknown: 0 },
    usdPerMergedPullRequest: null,
    time: {
      queuedMs: 0,
      workedMs: 0,
      waitedOnOwnerMs: 0,
      waitedOnBudgetMs: 0,
      otherMs: 0,
    },
    handoffs: { offered: 0, taken: 0 },
  }
}

/** Match the millisecond precision of the timestamps in a run record. */
function millis(timestamp: SQLWrapper) {
  return sql`floor(extract(epoch from ${timestamp}) * 1000)`
}

/**
 * Cards of the same wait overlap. Count from the first card until every
 * card has an answer, or until the run ends (now for a live run). The
 * service answers its own approvals at creation, so they hold no wait.
 */
function waitsByRun(tx: Orm, inWindow: SQL | undefined, end: SQL) {
  const last = sql`case when bool_or(${approvals.answeredAt} is null)
    then ${end} else ${millis(sql`max(${approvals.answeredAt})`)} end`
  const first = millis(sql`min(${approvals.createdAt})`)
  const waits = tx
    .select({
      runId: approvals.runId,
      owner: sql<boolean>`bool_or(${approvals.kind} <> 'budget')`.as("owner"),
      span: sql<number>`greatest(0, (${last}) - ${first})`.as("span"),
    })
    .from(approvals)
    .innerJoin(runs, eq(runs.id, approvals.runId))
    .where(
      and(
        inWindow,
        or(
          isNull(approvals.answeredAt),
          ne(approvals.answeredAt, approvals.createdAt),
        ),
      ),
    )
    .groupBy(approvals.runId, approvals.wait, runs.endedAt)
    .as("waits")

  // One row per run before joining to costs and counts.
  const totals = tx
    .select({
      runId: waits.runId,
      owner: sql`sum(${waits.span}) filter (where ${waits.owner})`.as(
        "owner_ms",
      ),
      budget: sql`sum(${waits.span}) filter (where not ${waits.owner})`.as(
        "budget_ms",
      ),
    })
    .from(waits)
    .groupBy(waits.runId)
    .as("wait_totals")
  return totals
}

/**
 * The outcomes of each agent with a run in the window, by agent id. With an
 * agent id, the map holds that agent only, and it is empty when the agent
 * has no run in the window.
 */
export async function readOutcomes(
  db: Db,
  window: OutcomeWindow,
  now: Date = new Date(),
): Promise<Map<string, AgentOutcomes>> {
  const inWindow = windowOf(window)
  const taker = alias(runs, "taker")
  // One snapshot, so a run that starts between two reads counts in all or
  // in none.
  const { runRows, pullRows, takenRows } = await inSnapshot(db, async (tx) => {
    const end = sql`coalesce(${millis(runs.endedAt)}, ${now.getTime()}::bigint)`
    const start = sql`coalesce(${millis(runs.startedAt)}, ${end})`
    const waits = waitsByRun(tx, inWindow, end)
    const owner = sql`coalesce(${waits.owner}, 0)`
    const budget = sql`coalesce(${waits.budget}, 0)`
    // Clamp the unaccounted time for each run before summing. One run
    // with overlapping spans cannot reduce the time of a different run.
    const other = sql`greatest(0, ${end} - ${start} - ${runs.runningMs} - ${owner} - ${budget})`
    const runRows = await run(
      tx
        .select({
          agentId: runs.agentId,
          total: count(),
          succeeded: sql<number>`count(*) filter (where ${runs.state} = 'succeeded')::int`,
          failed: sql<number>`count(*) filter (where ${runs.state} = 'failed')::int`,
          cancelled: sql<number>`count(*) filter (where ${runs.state} = 'cancelled')::int`,
          offered: count(runs.handoffTask),
          costUsd: sum(runs.costUsd).mapWith(Number),
          queuedMs: sum(sql`${start} - ${millis(runs.createdAt)}`).mapWith(
            Number,
          ),
          workedMs: sum(runs.runningMs).mapWith(Number),
          ownerMs: sum(owner).mapWith(Number),
          budgetMs: sum(budget).mapWith(Number),
          otherMs: sum(other).mapWith(Number),
        })
        .from(runs)
        .leftJoin(waits, eq(waits.runId, runs.id))
        .where(inWindow)
        .groupBy(runs.agentId),
    )
    // A pull request that many runs of one thread touched counts once.
    const pullRows = await run(
      tx
        .select({
          agentId: runs.agentId,
          state: pullRequestStates.state,
          total: sql<number>`count(distinct (${workspaces.repository}, ${workspaces.pullRequest}))::int`,
        })
        .from(workspaces)
        .innerJoin(runs, eq(runs.id, workspaces.runId))
        .leftJoin(
          pullRequestStates,
          and(
            eq(pullRequestStates.repository, workspaces.repository),
            eq(pullRequestStates.number, workspaces.pullRequest),
          ),
        )
        .where(
          and(
            inWindow,
            isNotNull(workspaces.repository),
            isNotNull(workspaces.pullRequest),
          ),
        )
        .groupBy(runs.agentId, pullRequestStates.state),
    )
    // A retry of a taken handoff keeps `handoff_from`, so this counts the
    // source runs, not the runs that they started.
    const takenRows = await run(
      tx
        .select({ agentId: runs.agentId, taken: sql<number>`count(*)::int` })
        .from(runs)
        .where(
          and(
            inWindow,
            isNotNull(runs.handoffTask),
            exists(
              tx
                .select({ one: sql`1` })
                .from(taker)
                .where(eq(taker.handoffFrom, runs.id)),
            ),
          ),
        )
        .groupBy(runs.agentId),
    )
    return { runRows, pullRows, takenRows }
  })

  const outcomes = new Map<string, AgentOutcomes>()
  for (const row of runRows) {
    const { agentId, total, succeeded, failed, cancelled } = row
    const agent = emptyOutcomes(agentId)
    agent.runs = {
      total,
      succeeded,
      failed,
      cancelled,
      live: total - succeeded - failed - cancelled,
    }
    agent.costUsd = row.costUsd ?? 0
    agent.handoffs.offered = row.offered
    agent.time = {
      queuedMs: row.queuedMs,
      workedMs: row.workedMs,
      waitedOnOwnerMs: row.ownerMs,
      waitedOnBudgetMs: row.budgetMs,
      otherMs: row.otherMs,
    }
    outcomes.set(agentId, agent)
  }

  for (const row of pullRows) {
    const counts = outcomes.get(row.agentId)?.pullRequests
    if (!counts) continue
    const state = row.state
    if (state === "merged" || state === "closed" || state === "open")
      counts[state] = row.total
    else counts.unknown += row.total
  }
  for (const row of takenRows) {
    const agent = outcomes.get(row.agentId)
    if (agent) agent.handoffs.taken = row.taken
  }

  for (const agent of outcomes.values()) {
    const merged = agent.pullRequests.merged
    agent.usdPerMergedPullRequest =
      merged === 0 ? null : Math.round((agent.costUsd / merged) * 1e6) / 1e6
  }
  return outcomes
}

/** True when the agent has a run, in any window. */
export async function agentHasRuns(db: Db, agentId: string): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(eq(runs.agentId, agentId))
      .limit(1),
  )
  return rows.length > 0
}
