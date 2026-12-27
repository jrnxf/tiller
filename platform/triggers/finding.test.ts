import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"

import { updateFinding } from "../db/findings"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, createRunIn } from "../db/runs"
import { inTransaction } from "../db/transaction"
import { createRunFindings } from "../findings/run-findings"
import { FINDING_TASK, handleFindingJob } from "./finding"
import { defineAgent, finding, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { SubmitInput, SubmitLock } from "../runs/executor"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  // A report adds its queue jobs in its own transaction, so it needs the
  // schema of the queue.
  await runMigrations({ connectionString: postgres.url })
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const fixer: Agent = defineAgent({
  id: "flake-fixer",
  description: "Fixes a flaky test.",
  model: "haiku",
  pool: "api",
  triggers: [manual(), finding({ kind: "flake", atCount: 3 })],
  tools: [],
  budget: { usdPerMonth: 1, atBudget: "queue" },
  limits: { maxTurns: 2 },
  title: () => "Fix the flake",
  prompt: () => "Fix the flaky test.",
})

/**
 * Stores a queued run as the executor does: with a lock, the checks, the
 * insert and the after step share one transaction.
 */
function storeRun(input: SubmitInput, lock?: SubmitLock) {
  const newRun = {
    agentId: input.agentId,
    trigger: input.trigger,
    title: "Fix the flake",
    pool: "api" as const,
    ...(input.input === undefined ? {} : { input: input.input }),
  }
  if (lock === undefined) return createRun(db, newRun)
  return inTransaction(db, async (client) => {
    await lock.before(client)
    const created = await createRunIn(client, newRun)
    await lock.after?.(client, created)
    return created
  })
}

/** One run of the triage agent that reports the flake. */
async function reportFlake(signature: string) {
  const triage = await createRun(db, {
    agentId: "ci-triage",
    trigger: { kind: "webhook" },
    title: "Triage",
    pool: "api",
  })
  const tools = createRunFindings(db, {
    runId: triage.id,
    agentId: "ci-triage",
    agents: () => [fixer],
  })
  return tools.report({
    kind: "flake",
    repository: "example/shop",
    signature,
    title: `Flaky test ${signature}`,
  })
}

/** Runs the queued finding jobs as the worker would, then removes them. */
async function runQueuedJobs(): Promise<void> {
  const jobs = await db.query<{ key: string; payload: unknown }>(
    `SELECT job.key, job.payload FROM graphile_worker._private_jobs job
     JOIN graphile_worker._private_tasks task ON task.id = job.task_id
     WHERE task.identifier = $1`,
    [FINDING_TASK],
  )
  for (const job of jobs) {
    await handleFindingJob(
      {
        db,
        registry: { getAgent: (id) => (id === fixer.id ? fixer : undefined) },
        submit: storeRun,
        log: () => undefined,
      },
      job.payload,
    )
    await db.query("SELECT graphile_worker.remove_job($1)", [job.key])
  }
}

async function fixerRuns(findingId: string): Promise<number> {
  const [row] = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM runs
     WHERE agent_id = 'flake-fixer' AND trigger_kind = 'finding'
       AND trigger_detail->>'findingId' = $1`,
    [findingId],
  )
  return row?.count ?? 0
}

test("a flake starts the fixer at each report after the third", async () => {
  const signature = "platform/tickets/watch.test.ts"
  const counts: number[] = []
  let id = ""
  for (let report = 1; report <= 5; report++) {
    const reported = await reportFlake(signature)
    id = reported.finding.id
    await runQueuedJobs()
    counts.push(await fixerRuns(id))
  }
  // One run, at the third report, and none at the fourth or the fifth.
  expect(counts).toEqual([0, 0, 1, 1, 1])

  // A fix that does not hold reopens the finding, and the fixer starts once
  // more.
  await updateFinding(db, id, { state: "fixed" })
  const back = await reportFlake(signature)
  expect(back.outcome).toBe("reopened")
  await runQueuedJobs()
  await reportFlake(signature)
  await runQueuedJobs()
  expect(await fixerRuns(id)).toBe(2)
})

test("a finding marked known in between still starts the fixer", async () => {
  const signature = "platform/runs/executor.test.ts"
  let id = ""
  for (let report = 1; report <= 3; report++) {
    id = (await reportFlake(signature)).finding.id
  }
  const [queued] = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE key = $1",
    [`finding:${id}:flake-fixer`],
  )
  expect(queued?.count).toBe(1)

  // The owner marks it known before the job runs.
  await updateFinding(db, id, { state: "known", note: "Ticket #301" })
  await runQueuedJobs()
  expect(await fixerRuns(id)).toBe(0)

  // A report of a known finding queues nothing.
  await reportFlake(signature)
  await runQueuedJobs()
  expect(await fixerRuns(id)).toBe(0)
})
