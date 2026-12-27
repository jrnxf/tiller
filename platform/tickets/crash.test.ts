// The bugs: a kill of the service while it claims a ticket, starts its run,
// ends its run or retries it leaves a ticket that runs two times, or a
// ticket that is stuck with a claim and no run (ticket loop spec 5.3,
// criteria 74 and 75). Each test kills a real service process with SIGKILL
// at one point between two writes of spec 5.3, then starts it again on the
// same database. The service (tests/support/ticket-service.ts) runs the real
// executor, the real queue with the dispatcher line, and the recovery at the
// start, on Postgres. GitHub and the model are fakes.
//
// The kill point is a gate: a test trigger on the table of one write waits
// for an advisory lock that the test holds. The service waits there, in the
// middle of its transaction, until the test kills it. A dead client never
// sends its COMMIT, so Postgres rolls the transaction back once the gate
// opens. The product code has no hook for the test.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { runMigrations } from "graphile-worker"
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { endRun } from "@/platform/db/approvals"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { moveRun } from "@/platform/db/runs"
import {
  answerTicketList,
  claimTicket,
  insertTicketList,
} from "@/platform/db/tickets"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { waitForLockWait } from "@/tests/support/lock-wait"
import {
  spawnService,
  until,
  type ServiceProcess,
} from "@/tests/support/service-process"

import type { Subprocess } from "bun"
import type { PoolClient } from "pg"

import type { FakeIssue, FakePullRequest } from "@/platform/tickets/fake-github"

const root = realpathSync(mkdtempSync(join(tmpdir(), "ticket-crash-")))
const support = join(import.meta.dir, "../../tests/support")
const prUrl = "https://github.com/acme/shop/pull/7"

let postgres: TestPostgres
const children: Subprocess[] = []
const pools: Db[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  // The stream of a ticket run that ends with its pull request: the
  // structured output recording, with a `url` in its result.
  const lines = readFileSync(
    join(import.meta.dir, "../../tests/fixtures/sdk/structured-output.jsonl"),
    "utf8",
  )
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const message = JSON.parse(line) as Record<string, unknown>
      if (message.type !== "result") return line
      const output = { sentence: "Opened the pull request.", url: prUrl }
      return JSON.stringify({
        ...message,
        result: JSON.stringify(output),
        structured_output: output,
      })
    })
  writeFileSync(join(root, "ticket-pr.jsonl"), `${lines.join("\n")}\n`)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await child.exited
    }
  }
  for (const pool of pools) await pool.close()
  await postgres?.stop()
  rmSync(root, { recursive: true, force: true })
})

// GitHub as the service reads it: ticket 2 is open, with the ready label from
// the owner. Pull request 7 is open from the branch of the attempt that the
// test names, so a tick (also a cron fire at a minute) leaves a `pr_open`
// claim as it is. One ticket alone keeps a later legal claim out of a test.
function github(attempt: number) {
  const issues: Record<number, FakeIssue> = { 2: {} }
  const pulls: Record<number, FakePullRequest> = {
    7: { state: "OPEN", headRefName: `agent/coder/issue-2-${attempt}` },
  }
  return { issues, pulls }
}

type Setup = { databaseUrl: string; db: Db; listId: string }

// A fresh database with an approved list of ticket 2.
async function setup(): Promise<Setup> {
  const databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  const db = createDb(databaseUrl)
  pools.push(db)
  const list = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue: 1,
    items: [
      {
        issueNumber: 2,
        nodeId: "I_2",
        title: "Ticket 2",
        body: "Do the thing.",
        blockedBy: [],
      },
    ],
  })
  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  if (!approved.answered) throw new Error(`not approved: ${approved.reason}`)
  return { databaseUrl, db, listId: list.id }
}

async function start(
  { databaseUrl }: Setup,
  runner: "finish" | "hang",
  attempt = 1,
): Promise<ServiceProcess> {
  const service = await spawnService(join(support, "ticket-service.ts"), {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    TICKET_FIXTURES: root,
    TICKET_GITHUB: JSON.stringify(github(attempt)),
    TICKET_RUNNER: runner,
  })
  children.push(service.process)
  return service
}

// Waits for a state, and fails with its name before the test times out.
function waitUntil<T>(
  what: string,
  check: () => Promise<T | null>,
): Promise<T> {
  return until(what, check, 45_000)
}

// The kill of the service, and the end of its lock on the queue, so the
// next start can take it.
async function kill(db: Db, service: ServiceProcess): Promise<void> {
  service.process.kill("SIGKILL")
  await service.process.exited
  await waitUntil("the end of the dead service's queue lock", async () => {
    const [row] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database()
         AND application_name = 'tiller-queue-lock'`,
    )
    return row?.n === 0 ? true : null
  })
}

// The fire that the cron of the queue adds each minute, added now, with the
// job key and the one attempt of the dispatcher line.
async function tick(db: Db): Promise<void> {
  await db.query(
    `SELECT graphile_worker.add_job('tickets:dispatch', '{}'::json,
       max_attempts := 1, job_key := 'tickets-dispatch')`,
  )
}

// The advisory lock of the gates. It differs from the locks of the service.
const gateKey = 740_407_404

type Gate = {
  /** Resolves with the backend that waits at the gate. */
  reached(): Promise<number>
  /** Lets the waiting backend go on, and waits until it has gone. */
  open(): Promise<void>
}

// A trigger that waits at the gate after one write, in the transaction of
// that write. The gate is shut until open().
async function gate(
  db: Db,
  name: string,
  on: string,
  when = "true",
): Promise<Gate> {
  await db.query(
    `CREATE OR REPLACE FUNCTION crash_gate() RETURNS trigger
     LANGUAGE plpgsql AS $$
     BEGIN
       PERFORM pg_advisory_lock_shared(${gateKey});
       PERFORM pg_advisory_unlock_shared(${gateKey});
       RETURN NULL;
     END $$`,
  )
  await db.query(
    `CREATE TRIGGER ${name} ${on} FOR EACH ROW WHEN (${when})
     EXECUTE FUNCTION crash_gate()`,
  )
  const holder: PoolClient = await db.pool.connect()
  await holder.query("SELECT pg_advisory_lock($1)", [gateKey])
  let waiting: number | undefined
  return {
    async reached() {
      waiting = await waitForLockWait(db, {
        what: `backend at the gate ${name}`,
        advisory: { key: gateKey },
        ms: 45_000,
      })
      return waiting
    },
    async open() {
      await holder.query("SELECT pg_advisory_unlock($1)", [gateKey])
      holder.release()
      if (waiting === undefined) return
      const pid = waiting
      await waitUntil("the end of the backend at the gate", async () => {
        const rows = await db.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid = $1",
          [pid],
        )
        return rows.length === 0 ? true : null
      })
    },
  }
}

type ClaimRow = {
  issue_number: number
  state: string
  attempt: number
  run_id: string
  pr_url: string | null
}
type RunRow = { id: string; state: string }

// The claims and the runs in one statement, so both come from one snapshot.
// The end of a run moves its claim in the same transaction, but two reads
// with a commit between them see the claim before the end and the run after
// it: a running claim beside an ended run.
async function claimsAndRuns(db: Db) {
  const [row] = await db.query<{ claims: ClaimRow[]; runs: RunRow[] }>(
    `SELECT
       (SELECT coalesce(json_agg(json_build_object(
          'issue_number', issue_number, 'state', state, 'attempt', attempt,
          'run_id', run_id, 'pr_url', pr_url) ORDER BY issue_number), '[]')
        FROM ticket_claims) AS claims,
       (SELECT coalesce(json_agg(json_build_object('id', id, 'state', state)
          ORDER BY number), '[]')
        FROM runs) AS runs`,
  )
  return { claims: row?.claims ?? [], runs: row?.runs ?? [] }
}

// Criterion 74: no claim and no run, or each claim with its own one run.
function expectNoStrandedClaim(state: {
  claims: ClaimRow[]
  runs: RunRow[]
}): void {
  expect(state.runs.length).toBeLessThanOrEqual(state.claims.length)
  for (const claim of state.claims) {
    expect(state.runs.map((run) => run.id)).toContain(claim.run_id)
  }
}

// Waits until no run is live, and gives the claims and the runs.
async function settled(db: Db) {
  return waitUntil("the end of the runs", async () => {
    const state = await claimsAndRuns(db)
    const live = state.runs.some((run) =>
      ["queued", "running", "waiting"].includes(run.state),
    )
    return state.runs.length > 0 && !live ? state : null
  })
}

// The run of ticket 2 ended with its pull request, and it is the one run.
function expectOneRunWithItsPullRequest(state: {
  claims: ClaimRow[]
  runs: RunRow[]
}): void {
  expect(state.runs).toEqual([
    { id: state.claims[0]?.run_id ?? "", state: "succeeded" },
  ])
  expect(state.claims).toEqual([
    {
      issue_number: 2,
      state: "pr_open",
      attempt: 1,
      run_id: state.runs[0]?.id ?? "",
      pr_url: prUrl,
    },
  ])
}

// A gate on the move of a run from one state to another.
async function runMoveGate(db: Db, name: string, from: string, to: string[]) {
  const states = to.map((state) => `'${state}'`).join(", ")
  return gate(
    db,
    name,
    "AFTER UPDATE ON runs",
    `OLD.state = '${from}' AND NEW.state IN (${states})`,
  )
}

test.each([
  ["the run counter", "AFTER INSERT OR UPDATE ON agent_run_counters"],
  ["the run", "AFTER INSERT ON runs"],
  ["the claim", "AFTER INSERT ON ticket_claims"],
])(
  "a kill in the claim write after %s leaves no claim and no run, and a tick of the next start claims the ticket once, also while the dead write still holds the lock of the loop",
  async (_write, on) => {
    const setupDone = await setup()
    const { db } = setupDone
    const shut = await gate(db, "claim_gate", on)
    const first = await start(setupDone, "finish")
    await tick(db)
    const dead = await shut.reached()
    await kill(db, first)
    // The write of the dead service waits at the gate and holds the lock
    // of the loop. It never commits.
    expect(await claimsAndRuns(db)).toEqual({ claims: [], runs: [] })

    // The new start ticks while the dead write still waits: its claim waits
    // for the lock of the loop, so the two writes never both commit.
    const second = await start(setupDone, "finish")
    expect(second.recovered).toEqual([])
    await tick(db)
    await waitForLockWait(db, {
      what: "tick that waits for the lock of the loop",
      advisory: { notKey: gateKey },
      notPid: dead,
      ms: 45_000,
    })
    await shut.open()

    const state = await settled(db)
    expectNoStrandedClaim(state)
    expectOneRunWithItsPullRequest(state)
  },
  60_000,
)

test("a kill after the claim commits and before its run starts keeps the queued run, and the next start runs it with no user action", async () => {
  const setupDone = await setup()
  const { db } = setupDone
  const shut = await runMoveGate(db, "start_gate", "queued", ["running"])
  const first = await start(setupDone, "finish")
  await tick(db)
  await shut.reached()
  await kill(db, first)
  await shut.open()
  const killed = await claimsAndRuns(db)
  expect(killed.claims.map((claim) => claim.state)).toEqual(["running"])
  expect(killed.runs.map((run) => run.state)).toEqual(["queued"])

  const second = await start(setupDone, "finish")
  expect(second.recovered).toEqual(killed.runs.map((run) => run.id))
  // A tick while the run goes on claims nothing more.
  await tick(db)
  const state = await settled(db)
  expectNoStrandedClaim(state)
  expectOneRunWithItsPullRequest(state)
}, 60_000)

test("a kill after the queue worker takes the job of a tick and before the tick runs leaves no claim and no run, and after the next start the next tick claims the ticket once", async () => {
  const setupDone = await setup()
  const { db } = setupDone
  // The gate goes on the queue's table before the start, so no cron fire
  // runs past it. The worker takes a job with one UPDATE that sets the id
  // of its pool in locked_by.
  await runMigrations({ connectionString: setupDone.databaseUrl })
  const shut = await gate(
    db,
    "job_gate",
    "AFTER UPDATE ON graphile_worker._private_jobs",
    "OLD.locked_by IS NULL AND NEW.locked_by IS NOT NULL",
  )
  const first = await start(setupDone, "finish")
  await tick(db)
  await shut.reached()
  await kill(db, first)
  await shut.open()
  // The take committed, so the dead worker holds the job. The queue keeps
  // such a job for 4 hours unless the start frees it.
  // A cron fire while the worker waited at the gate adds a free job beside
  // it, so only the held job counts.
  const held = await db.query<{ locked_by: string | null }>(
    "SELECT locked_by FROM graphile_worker.jobs WHERE locked_by IS NOT NULL",
  )
  const dead = held[0]?.locked_by ?? null
  expect(held.length).toBe(1)
  expect(dead).not.toBeNull()
  expect(await claimsAndRuns(db)).toEqual({ claims: [], runs: [] })

  // The job used its one attempt, so the fire of the next minute claims.
  await start(setupDone, "finish")
  await tick(db)
  const state = await settled(db)
  expectNoStrandedClaim(state)
  expectOneRunWithItsPullRequest(state)
  // The start freed the lock of the dead worker.
  expect(
    await db.query("SELECT 1 FROM graphile_worker.jobs WHERE locked_by = $1", [
      dead,
    ]),
  ).toEqual([])
}, 60_000)

test("a kill while the run of a claim streams resumes the run at the next start, and a tick in the meantime claims no second run", async () => {
  const setupDone = await setup()
  const { db } = setupDone
  const first = await start(setupDone, "hang")
  await tick(db)
  const runId = await waitUntil("the start of the stream", async () => {
    const [row] = await db.query<{ run_id: string }>(
      "SELECT run_id FROM run_events WHERE type = 'run.start'",
    )
    return row?.run_id ?? null
  })
  await kill(db, first)
  const killed = await claimsAndRuns(db)
  expect(killed.claims.map((claim) => claim.state)).toEqual(["running"])
  expect(killed.runs.map((run) => [run.id, run.state])).toEqual([
    [runId, "running"],
  ])

  const second = await start(setupDone, "finish")
  expect(second.recovered).toEqual([runId])
  await tick(db)
  const state = await settled(db)
  expectNoStrandedClaim(state)
  expectOneRunWithItsPullRequest(state)
}, 60_000)

test("a kill in the end write of a run, between the run's end and the move of its claim, keeps both open, and the next start ends the run and moves the claim", async () => {
  const setupDone = await setup()
  const { db } = setupDone
  const shut = await runMoveGate(db, "end_gate", "running", [
    "succeeded",
    "failed",
    "cancelled",
  ])
  const first = await start(setupDone, "finish")
  await tick(db)
  await shut.reached()
  await kill(db, first)
  await shut.open()
  const killed = await claimsAndRuns(db)
  expect(killed.claims.map((claim) => claim.state)).toEqual(["running"])
  expect(killed.runs.map((run) => run.state)).toEqual(["running"])

  const second = await start(setupDone, "finish")
  expect(second.recovered).toEqual(killed.runs.map((run) => run.id))
  const state = await settled(db)
  expectNoStrandedClaim(state)
  expectOneRunWithItsPullRequest(state)
}, 60_000)

// A claim at `needs_human` after its first run failed.
async function failedClaim(setupDone: Setup): Promise<string> {
  const { db, listId } = setupDone
  const claimed = await claimTicket(db, {
    listId,
    issueNumber: 2,
    run: {
      agentId: "coder",
      input: {
        issue: {
          repository: "acme/shop",
          number: 2,
          title: "Ticket 2",
          body: "Do the thing.",
        },
        attempt: 1,
      },
      title: "Ticket run",
      pool: "plan",
    },
  })
  if (!claimed.claimed) throw new Error(`not claimed: ${claimed.reason}`)
  await moveRun(db, claimed.run.id, "running")
  const ended = await endRun(db, claimed.run.id, "failed", {
    failure: { message: "The model gave up.", step: 1 },
  })
  expect(ended.ticket?.state).toBe("needs_human")
  return claimed.run.id
}

async function retry(service: ServiceProcess, attempt: number) {
  return fetch(`${service.url}/retry`, {
    method: "POST",
    body: JSON.stringify({ repository: "acme/shop", issueNumber: 2, attempt }),
  })
}

test("a kill in the retry write after its new run leaves the claim at needs_human with its attempt, so the owner's next retry runs attempt 2", async () => {
  const setupDone = await setup()
  const { db } = setupDone
  const failedRun = await failedClaim(setupDone)
  const shut = await gate(db, "retry_gate", "AFTER INSERT ON runs")
  const first = await start(setupDone, "finish", 2)
  const answer = retry(first, 1).catch(() => null)
  await shut.reached()
  await kill(db, first)
  await shut.open()
  expect(await answer).toBeNull()
  const killed = await claimsAndRuns(db)
  expect(killed.claims).toEqual([
    {
      issue_number: 2,
      state: "needs_human",
      attempt: 1,
      run_id: failedRun,
      pr_url: null,
    },
  ])
  expect(killed.runs).toEqual([{ id: failedRun, state: "failed" }])

  const second = await start(setupDone, "finish", 2)
  const retried = (await (await retry(second, 1)).json()) as {
    applied: boolean
  }
  expect(retried.applied).toBe(true)
  const state = await settled(db)
  expect(state.runs.map((run) => run.state)).toEqual(["failed", "succeeded"])
  expect(state.claims).toEqual([
    {
      issue_number: 2,
      state: "pr_open",
      attempt: 2,
      run_id: state.runs[1]?.id ?? "",
      pr_url: prUrl,
    },
  ])
}, 60_000)

test("a kill after the retry commits and before its run starts keeps attempt 2 with its queued run, and the next start runs it with no user action", async () => {
  const setupDone = await setup()
  const { db } = setupDone
  await failedClaim(setupDone)
  const shut = await runMoveGate(db, "retry_start_gate", "queued", ["running"])
  const first = await start(setupDone, "finish", 2)
  // The answer comes before the kill: the retry committed.
  const [answer] = await Promise.all([retry(first, 1), shut.reached()])
  expect(answer.status).toBe(200)
  await kill(db, first)
  await shut.open()
  const killed = await claimsAndRuns(db)
  expect(
    killed.claims.map((claim) => [claim.state, claim.attempt, claim.run_id]),
  ).toEqual([["running", 2, killed.runs[1]?.id ?? ""]])
  expect(killed.runs.map((run) => run.state)).toEqual(["failed", "queued"])

  const second = await start(setupDone, "finish", 2)
  expect(second.recovered).toEqual([killed.runs[1]?.id ?? ""])
  await tick(db)
  const state = await settled(db)
  expect(state.runs.map((run) => run.state)).toEqual(["failed", "succeeded"])
  expect(state.claims).toEqual([
    {
      issue_number: 2,
      state: "pr_open",
      attempt: 2,
      run_id: state.runs[1]?.id ?? "",
      pr_url: prUrl,
    },
  ])
}, 60_000)
