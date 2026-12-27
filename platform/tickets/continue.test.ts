// The bugs: a continued ticket attempt pushes to the branch of the failed
// attempt, so the merge of its pull request never closes the claim. A ticket
// that failed by a bug of the platform, with no failed step, can only retry
// fresh. A continue whose workspace goes before its copy strands the claim in
// running (retry from a workspace spec 7). Each test runs the real executor
// and the ticket loop on Postgres, with a fake sandbox, a fake mirror, the
// fake runner, and GitHub as GraphQL fixtures.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { getRun, readEventsAfter, type RunRecord } from "../db/runs"
import {
  answerTicketList,
  getTicketClaim,
  insertTicketList,
} from "../db/tickets"
import { getWorkspace } from "../db/workspaces"
import { defineAgent, manual, type Agent } from "../define"
import { tickets } from "../define/triggers"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { createFakeSandbox, type Egress, type Sandbox } from "../sandbox"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { dispatchTickets } from "./dispatch"
import { fakeGraphQL } from "./fake-github"
import { createGitHubTicketReader } from "./github"
import { retryTicket } from "./retry"
import { approveLimits } from "@/platform/testing/profile"
import { failOn, readNote } from "@/tests/fixtures/agents/failing-tool/agent"
import { fakeMirrors } from "@/tests/support/mirrors"

import type { Registry } from "../registry"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await approveLimits(db, "acme/shop", { diskGb: 1 })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

beforeEach(() => {
  failOn.note = "groceries"
})

// The failing-tool agent as the coder of the loop, with a workspace. Its
// first run fails at step 4 (notes-plan). A fork plays echo-read. The
// tickets trigger is added after the checks of defineAgent, as in
// tests/support/ticket-service.ts.
const coder: Agent = {
  ...defineAgent({
    id: "coder",
    description: "The coding agent of the continue tests.",
    model: "claude-haiku-5-5",
    pool: "api",
    triggers: [manual()],
    tools: [readNote],
    budget: { usdPerMonth: 5, atBudget: "queue" },
    limits: { maxTurns: 6 },
    title: () => "Ticket run",
    prompt: () => "Make the plan.",
    workspace: {
      repository: "acme/shop",
      image: "tiller-sandbox:2",
    },
  }),
  triggers: [
    tickets({ label: "ready-for-builder", repositories: ["acme/shop"] }),
  ],
}
const agents = [coder]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const work = "repo/work.txt"

const egress: Egress = {
  start: async (runId, network) =>
    network.level === "none" ? undefined : { socketDir: `/proxy/${runId}` },
  stop: async () => {},
  remove: async () => {},
  log: async () => [],
  list: async () => [],
}

// The fake sandbox. A new volume gets a file that names its run, so a test
// can tell a copy from a new volume. `seen` keeps that file of each run at
// the start of its container. `beforeCopy` runs before each copy.
function setup(options: { beforeCopy?: (from: string) => Promise<void> } = {}) {
  const fake = createFakeSandbox()
  const seen = new Map<string, string | undefined>()
  const decode = (bytes: Uint8Array | undefined) =>
    bytes === undefined ? undefined : new TextDecoder().decode(bytes)
  const sandbox: Sandbox = {
    ...fake,
    async create(runId, spec) {
      await fake.create(runId, spec)
      if ((await fake.readFile(runId, work)) === undefined) {
        await fake.writeFile(
          runId,
          work,
          new TextEncoder().encode(`made by ${runId}`),
        )
      }
      seen.set(runId, decode(await fake.readFile(runId, work)))
    },
    async copyVolume(from, to, image) {
      await options.beforeCopy?.(from)
      await fake.copyVolume(from, to, image)
    },
  }
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: 2,
    log: () => undefined,
    sandbox,
    egress,
    mirrors: fakeMirrors().mirrors,
    runner: createFakeRunner({
      recordings: { start: "notes-plan", resumes: ["echo-read"] },
      runTools: true,
    }),
  })
  return { fake, seen, executor }
}

// An approved list of one ticket, and its first attempt, which fails at
// step 4. Each test has its own issue, so its own claim.
async function failedAttempt(
  executor: Executor,
  issueNumber: number,
): Promise<RunRecord> {
  const list = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue: issueNumber + 100,
    items: [
      {
        issueNumber,
        nodeId: `I_${issueNumber}`,
        title: `Ticket ${issueNumber}`,
        body: "Do the thing.",
        blockedBy: [],
      },
    ],
  })
  await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  const report = await dispatchTickets({
    db,
    registry,
    reader: createGitHubTicketReader(fakeGraphQL({ [issueNumber]: {} }, {})),
    executor,
    ownerLogin: "owner",
    log: () => undefined,
  })
  if (report.claimed?.issueNumber !== issueNumber) {
    throw new Error(`#${issueNumber} was not claimed`)
  }
  await executor.idle()
  const failed = await getRun(db, report.claimed.runId)
  expect(failed).toMatchObject({ state: "failed", failedStep: 4 })
  expect(await getTicketClaim(db, "acme/shop", issueNumber)).toMatchObject({
    state: "needs_human",
    attempt: 1,
  })
  if (failed === null) throw new Error("no failed run")
  return failed
}

function retry(executor: Executor, issueNumber: number, attempt = 1) {
  return retryTicket(
    {
      db,
      registry,
      reader: createGitHubTicketReader(fakeGraphQL({ [issueNumber]: {} }, {})),
      executor,
    },
    { repository: "acme/shop", issueNumber, attempt },
    { from: "continue" },
  )
}

async function stepStarts(runId: string) {
  return (await readEventsAfter(db, runId, 0)).flatMap((event) =>
    event.type === "step.start"
      ? [{ step: event.step, reused: event.reused === true }]
      : [],
  )
}

test("a continued attempt pushes to the branch of the failed attempt, and its merge never closes the claim", async () => {
  const { executor, seen } = setup()
  const failed = await failedAttempt(executor, 31)

  failOn.note = null
  const outcome = await retry(executor, 31)
  if (!outcome.applied) throw new Error(`no continue: ${outcome.message}`)
  const next = outcome.run
  expect(outcome.claim).toMatchObject({
    state: "running",
    attempt: 2,
    runId: next.id,
  })
  // One more attempt of the same claim, linked to the failed run in its chat.
  expect(next).toMatchObject({
    retryOf: failed.id,
    chain: failed.chain,
    ticket: { issue: 31, attempt: 2 },
    trigger: {
      kind: "ticket",
      detail: {
        repository: "acme/shop",
        issue: 31,
        from: "continue",
        retryOfNumber: failed.number,
        continuesAttempt: 1,
        step: 4,
        reusedSteps: [1, 2, 3],
        cause: "other",
      },
    },
  })
  await executor.idle()

  const ran = await getRun(db, next.id)
  expect(ran?.state).toBe("succeeded")
  // A fork of the failed session, on a copy of the failed workspace.
  expect(ran?.sessionId).not.toBeNull()
  expect(ran?.sessionId).not.toBe(failed.sessionId)
  expect(seen.get(next.id)).toBe(`made by ${failed.id}`)
  const starts = await stepStarts(next.id)
  expect(starts.filter((start) => start.reused).map((s) => s.step)).toEqual([
    1, 2, 3,
  ])
  expect(starts[3]).toEqual({ step: 4, reused: false })
  // The branch of the new attempt, which the claim looks for at the merge,
  // and no pull request of the failed attempt.
  const kept = await getWorkspace(db, failed.id)
  expect(await getWorkspace(db, next.id)).toMatchObject({
    branch: "agent/coder/issue-31-2",
    baseCommit: kept?.baseCommit,
    pullRequest: null,
    pushedCommit: null,
  })
  await executor.close()
})

test("a ticket that failed by a platform bug can only retry fresh", async () => {
  const { executor, seen } = setup()
  const failed = await failedAttempt(executor, 32)
  // A failure of the platform ends a run with no failed step, though it
  // made steps (spec 2.1, run 26).
  await db.query(
    `UPDATE runs SET failed_step = NULL, failure_layer = 'platform',
       failure_facts = '{"status": null, "errorType": null, "upstreamRequestId": null, "limits": []}'
     WHERE id = $1`,
    [failed.id],
  )

  failOn.note = null
  const outcome = await retry(executor, 32)
  if (!outcome.applied) throw new Error(`no continue: ${outcome.message}`)
  // It goes on after the last stored step, with all stored steps reused.
  expect(outcome.run.trigger.detail).toMatchObject({
    step: 5,
    reusedSteps: [1, 2, 3, 4],
    cause: "platform",
  })
  await executor.idle()

  expect((await getRun(db, outcome.run.id))?.state).toBe("succeeded")
  expect(seen.get(outcome.run.id)).toBe(`made by ${failed.id}`)
  const starts = await stepStarts(outcome.run.id)
  expect(starts.filter((start) => start.reused)).toHaveLength(4)
  expect(starts[4]).toEqual({ step: 5, reused: false })
  await executor.close()
})

test("a continue strands the claim in running", async () => {
  // The volume of the failed attempt goes after the checks of the continue,
  // before its copy.
  let removeFirst = true
  const { executor, fake } = setup({
    async beforeCopy(from) {
      if (removeFirst) await fake.remove(from)
    },
  })
  await failedAttempt(executor, 33)

  const outcome = await retry(executor, 33)
  if (!outcome.applied) throw new Error(`no continue: ${outcome.message}`)
  await executor.idle()

  const ran = await getRun(db, outcome.run.id)
  expect(ran?.state).toBe("failed")
  expect(ran?.failureMessage).toEndWith("Retry it fresh.")
  // The claim goes back to the owner, who can retry it fresh.
  expect(await getTicketClaim(db, "acme/shop", 33)).toMatchObject({
    state: "needs_human",
    attempt: 2,
    runId: outcome.run.id,
  })
  removeFirst = false
  const again = await retry(executor, 33, 2)
  expect(again).toMatchObject({
    applied: false,
    reason: "refused",
    code: "workspace_gone",
  })
  const fresh = await retryTicket(
    {
      db,
      registry,
      reader: createGitHubTicketReader(fakeGraphQL({ 33: {} }, {})),
      executor,
    },
    { repository: "acme/shop", issueNumber: 33, attempt: 2 },
  )
  expect(fresh).toMatchObject({ applied: true, claim: { attempt: 3 } })
  await executor.idle()
  await executor.close()
})
