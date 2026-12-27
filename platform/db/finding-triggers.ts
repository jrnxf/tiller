// The queries of the finding trigger (findings spec 5.6). A report queues
// one job for each agent that the finding starts, in the transaction of the
// report. The job locks the finding, checks it again, and stores the run
// with its row in finding_trigger_runs in one transaction. The queue
// (graphile-worker) has no Drizzle API, so its SQL function is called
// through `sql`.

import { and, desc, eq, gte, sql } from "drizzle-orm"

import { run, type Orm } from "./pool"
import { findings, findingSightings, findingTriggerRuns } from "./schema"
import { ormOf } from "./transaction"

import type { PoolClient } from "pg"

import type { FindingRecord, SightingRecord } from "./findings"

/** The task of the queue that starts a finding run. */
export const FINDING_TASK = "finding"

// A job that fails tries again with a growing delay. The job checks the
// finding each time, so a retry starts no second run.
const FINDING_MAX_ATTEMPTS = 5

/** The job key of the queue job of a finding and an agent. */
export function findingJobKey(findingId: string, agentId: string): string {
  return `finding:${findingId}:${agentId}`
}

export type FindingJob = { findingId: string; agentId: string }

/**
 * True when the agent has a trigger run of the finding since `since`, the
 * time the finding last became `open`.
 */
async function hasTriggerRunSince(
  tx: Orm,
  findingId: string,
  agentId: string,
  since: Date,
): Promise<boolean> {
  const [row] = await run(
    tx
      .select({ runId: findingTriggerRuns.runId })
      .from(findingTriggerRuns)
      .where(
        and(
          eq(findingTriggerRuns.findingId, findingId),
          eq(findingTriggerRuns.agentId, agentId),
          gte(findingTriggerRuns.createdAt, since),
        ),
      )
      .limit(1),
  )
  return row !== undefined
}

/**
 * Queues the job of each agent that the report starts, in the transaction
 * of the report. An agent that already has a trigger run of this open
 * finding gets no job. The job key folds two reports into one job.
 */
export async function queueFindingJobs(
  tx: Orm,
  finding: Pick<FindingRecord, "id" | "stateChangedAt">,
  agentIds: readonly string[],
): Promise<void> {
  for (const agentId of agentIds) {
    if (
      await hasTriggerRunSince(tx, finding.id, agentId, finding.stateChangedAt)
    ) {
      continue
    }
    await run(
      tx.execute(
        sql`SELECT graphile_worker.add_job(
          ${FINDING_TASK},
          json_build_object('findingId', ${finding.id}::text, 'agentId', ${agentId}::text),
          max_attempts := ${FINDING_MAX_ATTEMPTS}::int,
          job_key := ${findingJobKey(finding.id, agentId)}
        )`,
      ),
    )
  }
}

/** The finding, or null when it is gone. It locks nothing. */
export async function readFinding(
  tx: Orm,
  id: string,
): Promise<FindingRecord | null> {
  const [row] = await run(tx.select().from(findings).where(eq(findings.id, id)))
  // The CHECK of the table holds state to FindingState.
  return row === undefined
    ? null
    : { ...row, state: row.state as FindingRecord["state"] }
}

/** The newest sightings of a finding, newest first. */
export async function newestSightings(
  tx: Orm,
  findingId: string,
  limit: number,
): Promise<SightingRecord[]> {
  const rows = await run(
    tx
      .select()
      .from(findingSightings)
      .where(eq(findingSightings.findingId, findingId))
      .orderBy(desc(findingSightings.seenAt), findingSightings.runId)
      .limit(limit),
  )
  // The CHECK of the table holds outcome to FindingOutcome.
  return rows.map((row) => ({
    ...row,
    outcome: row.outcome as SightingRecord["outcome"],
  }))
}

/**
 * Locks the finding for the submit of a run, and returns it when the agent
 * has no trigger run since it last became open. Null when the finding is
 * gone or that run exists.
 */
export async function lockFindingForRunIn(
  client: PoolClient,
  findingId: string,
  agentId: string,
): Promise<FindingRecord | null> {
  const tx = ormOf(client)
  const [row] = await run(
    tx.select().from(findings).where(eq(findings.id, findingId)).for("update"),
  )
  if (row === undefined) return null
  if (await hasTriggerRunSince(tx, findingId, agentId, row.stateChangedAt)) {
    return null
  }
  return { ...row, state: row.state as FindingRecord["state"] }
}

/** Records the run that a finding started, in the transaction of the run. */
export async function recordFindingRunIn(
  client: PoolClient,
  job: FindingJob & { runId: string },
): Promise<void> {
  await run(
    ormOf(client).insert(findingTriggerRuns).values({
      runId: job.runId,
      findingId: job.findingId,
      agentId: job.agentId,
    }),
  )
}
