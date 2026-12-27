import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  createRun,
  getRun,
  getRunWithSteps,
  listRetries,
  readEventsAfter,
  setRunUsage,
  type RunRecord,
} from "../db/runs"
import { getWorkspace, markWorkspaceRemoved } from "../db/workspaces"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createWorkspaces } from "../runs/workspace"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  createFakeSandbox,
  createPodmanSandbox,
  type Egress,
  type FakeSandbox,
  type Sandbox,
} from "../sandbox"
import { sweep } from "../sandbox/sweeper"
import { createCanceller } from "./cancel"
import { ChatRefusedError } from "./follow-up"
import { createRetrier, RetryError, type Retrier } from "./retry"
import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  manual as manualTrigger,
  type Agent,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { approveLimits } from "@/platform/testing/profile"
import failingTool, {
  failOn,
  readNote,
} from "@/tests/fixtures/agents/failing-tool/agent"
import { writeHungPodman } from "@/tests/support/hung-podman"
import { fakeMirrors } from "@/tests/support/mirrors"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { StoredEvent } from "@jrnxf/tiller/chat/protocol"

import type {
  ApiError,
  RetryRunResponse,
  RunDetailResponse,
} from "../http/api-types"
import type { Registry } from "../registry"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

// The agent of failing-tool with a workspace: the same steps and the same
// failure, in a sandbox.
const workspaceAgent = defineAgent({
  id: "ws-failing-tool",
  description: "The failing-tool agent with a workspace.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manualTrigger({ input: { label: "Plan", required: false } })],
  tools: [readNote],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 6 },
  title: () => "Failing tool in a workspace",
  prompt: ({ input }) => `Make the plan ${String(input ?? "")}.`.trim(),
  workspace: {
    repository: "example/repo",
    image: "tiller-sandbox:2",
    egress: ["registry.npmjs.org"],
  },
})

const agents: Agent[] = [failingTool, workspaceAgent]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await approveLimits(db, "example/repo", { diskGb: 1 })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

beforeEach(() => {
  failOn.note = "groceries"
})

// The start plays notes-plan and fails at its read of groceries (step 4).
// A resume, and so a fork, plays echo-read: it reads groceries again and
// ends with a text.
function setup(options: { liveRunLimit?: number; delayMs?: number } = {}): {
  executor: Executor
  retrier: Retrier
} {
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: options.liveRunLimit ?? 4,
    log: () => undefined,
    runner: createFakeRunner({
      recordings: { start: "notes-plan", resumes: ["echo-read"] },
      runTools: true,
      delayMs: options.delayMs ?? 0,
    }),
  })
  return { executor, retrier: createRetrier({ db, executor, registry }) }
}

const manual = { kind: "manual" } as const

async function waitFor(
  check: () => Promise<boolean> | boolean,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function mustGet(runId: string): Promise<RunRecord> {
  const run = await getRun(db, runId)
  if (run === null) throw new Error(`No run ${runId}.`)
  return run
}

// A run of the failing-tool agent that failed at step 4.
async function failedRun(executor: Executor): Promise<RunRecord> {
  const run = await executor.submit({
    agentId: "failing-tool",
    trigger: manual,
    input: "for the week",
  })
  await executor.idle()
  const failed = await mustGet(run.id)
  expect(failed.state).toBe("failed")
  expect(failed.failedStep).toBe(4)
  expect(failed.sessionId).not.toBeNull()
  return failed
}

/** The refusal of a retry that a rule of a chat stops. */
async function refusalOf(work: Promise<unknown>): Promise<ChatRefusedError> {
  try {
    await work
  } catch (error) {
    if (error instanceof ChatRefusedError) return error
    throw error
  }
  throw new Error("The retry did not fail.")
}

/** The stored rows of a run as text, for a compare byte for byte. */
async function snapshot(runId: string): Promise<string[]> {
  const run = await db.query<{ row: string }>(
    "SELECT row_to_json(r)::text AS row FROM runs r WHERE id = $1",
    [runId],
  )
  const steps = await db.query<{ row: string }>(
    "SELECT row_to_json(s)::text AS row FROM run_steps s WHERE run_id = $1 ORDER BY step",
    [runId],
  )
  const events = await db.query<{ row: string }>(
    "SELECT row_to_json(e)::text AS row FROM run_events e WHERE run_id = $1 ORDER BY seq",
    [runId],
  )
  return [...run, ...steps, ...events].map((r) => r.row)
}

function stepStarts(events: StoredEvent[]) {
  return events.flatMap((event) =>
    event.type === "step.start"
      ? [{ step: event.step, kind: event.kind, reused: event.reused === true }]
      : [],
  )
}

describe("retry from the failed step", () => {
  test("forks the session, reuses steps 1 to 3 and goes on at step 4", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const before = await snapshot(failed.id)
    const failedEvents = await readEventsAfter(db, failed.id, 0)

    failOn.note = null
    const queued = await retrier.retry(failed.id, "step")
    expect(queued.trigger).toEqual({
      kind: "retry",
      detail: {
        from: "step",
        retryOfNumber: failed.number,
        step: 4,
        reusedSteps: [1, 2, 3],
      },
    })
    expect(queued.retryOf).toBe(failed.id)
    expect(queued.input).toEqual(failed.input)
    expect(queued.agentId).toBe("failing-tool")
    await executor.idle()

    const retry = await mustGet(queued.id)
    expect(retry.state).toBe("succeeded")
    // A fork has its own session. The failed session stays as it was.
    expect(retry.sessionId).not.toBeNull()
    expect(retry.sessionId).not.toBe(failed.sessionId)
    expect(await snapshot(failed.id)).toEqual(before)

    const events = await readEventsAfter(db, retry.id, 0)
    // One log with no gap: the copied steps first, then the new attempt.
    expect(events.map((event) => event.seq)).toEqual(
      events.map((_, index) => index + 1),
    )
    const starts = stepStarts(events)
    expect(starts.slice(0, 3)).toEqual([
      { step: 1, kind: "thinking", reused: true },
      { step: 2, kind: "tool", reused: true },
      { step: 3, kind: "text", reused: true },
    ])
    expect(starts[3]).toEqual({ step: 4, kind: "tool", reused: false })
    expect(starts.slice(3).every((start) => !start.reused)).toBe(true)
    // The copied steps hold what they held in the failed run.
    const copied = (steps: StoredEvent[]) =>
      steps
        .filter(
          (event) =>
            (event.type === "step.end" ||
              event.type === "tool.input" ||
              event.type === "tool.result") &&
            event.step !== null &&
            event.step < 4,
        )
        // The seq differs on purpose: the copy is numbered from 1.
        .map((event) => ({ ...event, seq: 0 }))
    expect(copied(events)).toEqual(copied(failedEvents))
    // The new attempt reads the note again, and the read now works.
    const read = events.find(
      (event) => event.type === "tool.result" && event.step === 4,
    )
    expect(read).toMatchObject({ isError: false })
    // The new run counts only its own spend: no copied usage or cost.
    expect(
      events.some(
        (event) =>
          (event.type === "step.usage" && event.step < 4) ||
          (event.type === "cost" && event.steps.some((s) => s.step < 4)),
      ),
    ).toBe(false)
    expect(events.some((event) => event.type === "approval.request")).toBe(
      false,
    )

    const detail = await getRunWithSteps(db, retry.id)
    expect(detail?.steps.map((step) => [step.step, step.status])).toEqual([
      [1, "done"],
      [2, "done"],
      [3, "done"],
      [4, "done"],
      [5, "done"],
    ])
    expect(detail?.steps.slice(0, 3).every((s) => s.costUsd === null)).toBe(
      true,
    )
    await executor.close()
  })

  test("counts the spend of the fork alone when the totals of the session go on", async () => {
    const { executor, retrier } = setup()
    // A retry that made a step is the newest run of its chat, so each part
    // retries its own failed run.
    const failed = await failedRun(executor)
    const withTotals = await failedRun(executor)
    const overTotals = await failedRun(executor)
    failOn.note = null
    // The failed run saved no result, so there is nothing to take off: the
    // retry has the totals that the recording reports.
    const plain = await retrier.retry(failed.id, "step")
    await executor.idle()
    const reported = await mustGet(plain.id)
    expect(reported.costUsd).toBeGreaterThan(0.0001)

    // As for a failed run that waited for an approval: the session saved a
    // result, and a fork goes on from its totals.
    const base = {
      inputTokens: 2,
      outputTokens: 10,
      cacheReadTokens: 100,
      cacheCreationTokens: 50,
      thinkingTokens: 0,
    }
    await setRunUsage(db, withTotals.id, { costUsd: 0.0001, tokens: base })
    const queued = await retrier.retry(withTotals.id, "step")
    await executor.idle()
    const retry = await mustGet(queued.id)
    // cost_usd keeps six places.
    expect(retry.costUsd).toBeCloseTo(reported.costUsd - 0.0001, 6)
    expect(retry.tokens).toEqual({
      inputTokens: reported.tokens.inputTokens - base.inputTokens,
      outputTokens: reported.tokens.outputTokens - base.outputTokens,
      cacheReadTokens: reported.tokens.cacheReadTokens - base.cacheReadTokens,
      cacheCreationTokens:
        reported.tokens.cacheCreationTokens - base.cacheCreationTokens,
      thinkingTokens: reported.tokens.thinkingTokens,
    })

    // A total below the base is a new count, and it stays as it is.
    await setRunUsage(db, overTotals.id, { costUsd: 1, tokens: base })
    const again = await retrier.retry(overTotals.id, "step")
    await executor.idle()
    expect((await mustGet(again.id)).costUsd).toBe(reported.costUsd)
    await executor.close()
  })

  test("a retry of a retry takes off the totals of the whole session chain", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const probe = await failedRun(executor)
    failOn.note = null
    // The totals that every resume of the fake runner reports.
    const plain = await retrier.retry(probe.id, "step")
    await executor.idle()
    const reported = await mustGet(plain.id)

    const base = {
      inputTokens: 2,
      outputTokens: 10,
      cacheReadTokens: 100,
      cacheCreationTokens: 50,
      thinkingTokens: 0,
    }
    await setRunUsage(db, failed.id, { costUsd: 0.0001, tokens: base })
    // A first fork of the session that fails again. The session now has the
    // reported totals, and the fork stores its part of them.
    failOn.note = "groceries"
    const first = await retrier.retry(failed.id, "step")
    await executor.idle()
    expect((await mustGet(first.id)).state).toBe("failed")
    await setRunUsage(db, first.id, {
      costUsd: reported.costUsd - 0.0001,
      tokens: {
        ...reported.tokens,
        inputTokens: reported.tokens.inputTokens - base.inputTokens,
        outputTokens: reported.tokens.outputTokens - base.outputTokens,
        cacheReadTokens: reported.tokens.cacheReadTokens - base.cacheReadTokens,
        cacheCreationTokens:
          reported.tokens.cacheCreationTokens - base.cacheCreationTokens,
      },
    })

    // The second fork goes on from the whole session of the first fork. The
    // fake reports the same totals again, so this fork spent nothing.
    failOn.note = null
    const second = await retrier.retry(first.id, "step")
    await executor.idle()
    const secondRun = await mustGet(second.id)
    expect(secondRun.state).toBe("succeeded")
    expect(secondRun.costUsd).toBeCloseTo(0, 6)
    expect(secondRun.tokens.outputTokens).toBe(0)
    await executor.close()
  })

  // Bug: a second retry of a run goes on from the same session as the first,
  // so the chat splits and the work of one retry is lost.
  test("a second retry of a run is refused once its first retry is the newest run of the chat", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const before = await snapshot(failed.id)
    failOn.note = null
    const first = await retrier.retry(failed.id, "step")
    // A queued retry is the newest run, from the step and from the start.
    for (const from of ["step", "start"] as const) {
      expect((await refusalOf(retrier.retry(failed.id, from))).code).toBe(
        "not_newest",
      )
    }
    await executor.idle()
    const done = await mustGet(first.id)
    expect(done.state).toBe("succeeded")
    expect(done.sessionId).not.toBe(failed.sessionId)
    // It made a step, so it stays the newest run after its end.
    expect((await refusalOf(retrier.retry(failed.id, "step"))).code).toBe(
      "not_newest",
    )
    expect(await snapshot(failed.id)).toEqual(before)
    expect(await listRetries(db, failed.id)).toEqual([
      { id: first.id, number: first.number, state: "succeeded" },
    ])
    await executor.close()
  })

  test("waits in the queue for a slot", async () => {
    const { executor, retrier } = setup({ liveRunLimit: 1, delayMs: 5 })
    const failed = await failedRun(executor)
    failOn.note = null
    const blocker = await executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(() => executor.slots().live === 1, "a live run")
    const queued = await retrier.retry(failed.id, "step")
    expect(executor.slots()).toEqual({ live: 1, queued: 1 })
    expect((await mustGet(queued.id)).state).toBe("queued")
    await executor.idle()
    expect((await mustGet(blocker.id)).state).toBe("succeeded")
    expect((await mustGet(queued.id)).state).toBe("succeeded")
    await executor.close()
  })

  test("a queued fork still forks after a restart", async () => {
    const first = setup({ liveRunLimit: 1, delayMs: 5 })
    const failed = await failedRun(first.executor)
    failOn.note = null
    const blocker = await first.executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(() => first.executor.slots().live === 1, "a live run")
    const queued = await first.retrier.retry(failed.id, "step")
    // The service stops before the retry gets a slot.
    expect(first.executor.dequeue(queued.id)).toBe(true)
    await createCanceller({ db, executor: first.executor }).cancel(blocker.id)
    await first.executor.close()
    expect((await mustGet(queued.id)).state).toBe("queued")

    const second = setup()
    const report = await second.executor.recover()
    expect(report.requeued).toEqual([queued.id])
    await second.executor.idle()
    const retry = await mustGet(queued.id)
    expect(retry.state).toBe("succeeded")
    expect(retry.sessionId).not.toBe(failed.sessionId)
    const starts = stepStarts(await readEventsAfter(db, retry.id, 0))
    expect(starts.filter((start) => start.reused)).toHaveLength(3)
    expect(starts[3]).toEqual({ step: 4, kind: "tool", reused: false })
    await second.executor.close()
  })
})

describe("retry from the start", () => {
  test("starts a new session with the same input", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    const before = await snapshot(failed.id)
    failOn.note = null
    const queued = await retrier.retry(failed.id, "start")
    expect(queued.trigger).toEqual({
      kind: "retry",
      detail: {
        from: "start",
        retryOfNumber: failed.number,
        step: null,
        reusedSteps: [],
      },
    })
    expect(queued.retryOf).toBe(failed.id)
    expect(queued.input).toEqual(failed.input)
    expect(queued.sessionId).toBeNull()
    await executor.idle()

    const retry = await mustGet(queued.id)
    expect(retry.state).toBe("succeeded")
    const events = await readEventsAfter(db, retry.id, 0)
    // A start, not a resume: the stream begins at step 1 with no reuse.
    expect(events[0]).toMatchObject({ type: "run.start", resumed: false })
    const starts = stepStarts(events)
    expect(starts[0]).toEqual({ step: 1, kind: "thinking", reused: false })
    expect(starts.some((start) => start.reused)).toBe(false)
    expect(await snapshot(failed.id)).toEqual(before)
    await executor.close()
  })
})

describe("what cannot be retried", () => {
  async function reasonOf(work: Promise<unknown>): Promise<string> {
    try {
      await work
    } catch (error) {
      if (error instanceof RetryError) return error.reason
      throw error
    }
    return "no error"
  }

  test("an unknown run is not found", async () => {
    const { executor, retrier } = setup()
    expect(
      await reasonOf(
        retrier.retry("00000000-0000-4000-8000-000000000000", "step"),
      ),
    ).toBe("not_found")
    await executor.close()
  })

  test("a running run is a conflict, and nothing is created", async () => {
    const { executor, retrier } = setup({ delayMs: 20 })
    const run = await executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(
      async () => (await mustGet(run.id)).state === "running",
      "a running run",
    )
    expect(await reasonOf(retrier.retry(run.id, "step"))).toBe("conflict")
    expect(await reasonOf(retrier.retry(run.id, "start"))).toBe("conflict")
    expect(await listRetries(db, run.id)).toEqual([])
    await createCanceller({ db, executor }).cancel(run.id)
    await executor.close()
  })

  test("a cancelled run and a run that succeeded are conflicts", async () => {
    const { executor, retrier } = setup({ delayMs: 20 })
    const cancelled = await executor.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await waitFor(() => executor.slots().live === 1, "a live run")
    await createCanceller({ db, executor }).cancel(cancelled.id)
    expect(await reasonOf(retrier.retry(cancelled.id, "start"))).toBe(
      "conflict",
    )

    failOn.note = null
    const { executor: quick, retrier: quickRetrier } = setup()
    const done = await quick.submit({
      agentId: "failing-tool",
      trigger: manual,
    })
    await quick.idle()
    expect((await mustGet(done.id)).state).toBe("succeeded")
    expect(await reasonOf(quickRetrier.retry(done.id, "start"))).toBe(
      "conflict",
    )
    await executor.close()
    await quick.close()
  })

  // Bug: a generic retry of a ticket run makes a run outside the claim of
  // the ticket, on the branch of the failed attempt, which the service cannot
  // move (M4 6.7, ticket loop spec 5.3).
  test("a ticket run is a conflict from the step and from the start, and nothing is created", async () => {
    const { executor, retrier } = setup()
    const failed = await failedRun(executor)
    await db.query("UPDATE runs SET trigger_kind = 'ticket' WHERE id = $1", [
      failed.id,
    ])
    expect(await reasonOf(retrier.retry(failed.id, "step"))).toBe("conflict")
    expect(await reasonOf(retrier.retry(failed.id, "start"))).toBe("conflict")
    expect(await listRetries(db, failed.id)).toEqual([])
    await executor.close()
  })

  test("a retry from the step needs a failed step and a session", async () => {
    const { executor, retrier } = setup()
    // Each of the three makes the step retry impossible on its own.
    for (const column of ["failed_step", "session_id", "mapper_state"]) {
      const failed = await failedRun(executor)
      await db.query(`UPDATE runs SET ${column} = NULL WHERE id = $1`, [
        failed.id,
      ])
      expect(await reasonOf(retrier.retry(failed.id, "step"))).toBe("conflict")
    }
    // From the start needs none of them.
    const bare = await failedRun(executor)
    await db.query(
      "UPDATE runs SET failed_step = NULL, session_id = NULL, mapper_state = NULL WHERE id = $1",
      [bare.id],
    )
    failOn.note = null
    expect((await retrier.retry(bare.id, "start")).retryOf).toBe(bare.id)
    await executor.idle()
    await executor.close()
  })
})

describe("the retry route", () => {
  let server: HttpServer
  let executor: Executor
  let base: string

  beforeAll(async () => {
    executor = setup().executor
    server = startServer({
      config,
      deps: { db },
      routes: engineRoutes({ config, registry, db, executor }),
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
    api = fetchAs(await signIn(db))
  })

  afterAll(async () => {
    await executor.close()
    await server.stop()
  })

  const post = (path: string, body: unknown) =>
    api(`${base}${path}`, {
      method: "POST",
      headers: {
        host: new URL(origin).host,
        origin,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
  const get = (path: string) =>
    api(`${base}${path}`, { headers: { host: new URL(origin).host } })

  test("creates the retry with 201, and both runs link to each other", async () => {
    const failed = await failedRun(executor)
    failOn.note = null
    const response = await post(`/api/runs/${failed.id}/retry`, {
      from: "step",
    })
    expect(response.status).toBe(201)
    const { run } = (await response.json()) as RetryRunResponse
    expect(run.retryOf).toBe(failed.id)
    expect(run.trigger).toEqual({
      kind: "retry",
      detail: {
        from: "step",
        retryOfNumber: failed.number,
        step: 4,
        reusedSteps: [1, 2, 3],
      },
    })
    await executor.idle()

    const failedDetail = (await (
      await get(`/api/runs/${failed.id}`)
    ).json()) as RunDetailResponse
    expect(failedDetail.retries).toEqual([
      { id: run.id, number: run.number, state: "succeeded" },
    ])
    const retryDetail = (await (
      await get(`/api/runs/${run.id}`)
    ).json()) as RunDetailResponse
    expect(retryDetail.run.retryOf).toBe(failed.id)
    expect(retryDetail.retries).toEqual([])
  })

  test("answers 409 for a run that did not fail, 404 for no run and 400 for a bad body", async () => {
    const failed = await failedRun(executor)
    for (const bad of [{}, { from: "middle" }, { from: "step", extra: true }]) {
      expect((await post(`/api/runs/${failed.id}/retry`, bad)).status).toBe(400)
    }
    expect(await listRetries(db, failed.id)).toEqual([])
    failOn.note = null
    const { run } = (await (
      await post(`/api/runs/${failed.id}/retry`, { from: "start" })
    ).json()) as RetryRunResponse
    await executor.idle()
    const conflict = await post(`/api/runs/${run.id}/retry`, { from: "start" })
    expect(conflict.status).toBe(409)
    expect(((await conflict.json()) as ApiError).error.code).toBe("conflict")
    expect(
      (
        await post("/api/runs/00000000-0000-4000-8000-000000000000/retry", {
          from: "step",
        })
      ).status,
    ).toBe(404)
    expect(
      (await post("/api/runs/not-an-id/retry", { from: "step" })).status,
    ).toBe(404)
  })
})

describe("retry of a run with a workspace", () => {
  const work = "repo/work.txt"
  const text = (bytes: Uint8Array | undefined) =>
    bytes === undefined ? undefined : new TextDecoder().decode(bytes)

  // The fake sandbox. A new volume gets a file that names its run, so a test
  // can tell a copy from a new volume. `seen` keeps that file of each run at
  // the start of its container.
  function workspaceSetup(
    options: {
      duringCopy?: (sandbox: Sandbox, egress: Egress) => Promise<void>
    } = {},
  ) {
    const fake: FakeSandbox = createFakeSandbox()
    const seen = new Map<string, string | undefined>()
    const copies: { from: string; to: string; image: string }[] = []
    const proxies: string[] = []
    const egress: Egress = {
      async start(runId, network) {
        proxies.push(runId)
        return network.level === "none"
          ? undefined
          : { socketDir: `/proxy/${runId}` }
      },
      async stop() {},
      async remove() {},
      async log() {
        return []
      },
      async list() {
        return []
      },
    }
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
        seen.set(runId, text(await fake.readFile(runId, work)))
      },
      async copyVolume(from, to, image) {
        copies.push({ from, to, image })
        await fake.copyVolume(from, to, image)
        await options.duringCopy?.(sandbox, egress)
      },
    }
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      egress,
      mirrors: fakeMirrors().mirrors,
      runner: createFakeRunner({
        recordings: { start: "notes-plan", resumes: ["echo-read"] },
        runTools: true,
      }),
    })
    const retrier = createRetrier({ db, executor, registry, sandbox })
    return { fake, sandbox, egress, executor, retrier, seen, copies, proxies }
  }

  async function failedWorkspaceRun(executor: Executor): Promise<RunRecord> {
    const run = await executor.submit({
      agentId: "ws-failing-tool",
      trigger: manual,
      input: "for the week",
    })
    await executor.idle()
    const failed = await mustGet(run.id)
    expect(failed.state).toBe("failed")
    expect(failed.failedStep).toBe(4)
    return failed
  }

  async function conflictOf(work: Promise<unknown>): Promise<string> {
    try {
      await work
    } catch (error) {
      if (error instanceof RetryError && error.reason === "conflict") {
        return error.message
      }
      throw error
    }
    throw new Error("The retry did not fail.")
  }

  // Bug: a retry from the step starts on an empty workspace, or changes the
  // workspace of the failed run, or reuses its proxy.
  test("copies the volume of the failed run into the retry, and the failed run and its workspace do not change", async () => {
    const { fake, executor, retrier, seen, copies, proxies } = workspaceSetup()
    const failed = await failedWorkspaceRun(executor)
    const before = await snapshot(failed.id)
    const kept = await getWorkspace(db, failed.id)
    expect(kept?.state).toBe("kept")

    failOn.note = null
    const queued = await retrier.retry(failed.id, "step")
    await executor.idle()

    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(seen.get(queued.id)).toBe(`made by ${failed.id}`)
    // The image of the agent now, not the label of the old volume.
    expect(copies).toEqual([
      { from: failed.id, to: queued.id, image: "tiller-sandbox:2" },
    ])
    expect(proxies.filter((runId) => runId === queued.id)).toHaveLength(1)
    expect(await getWorkspace(db, queued.id)).toMatchObject({
      state: "kept",
      // The copy holds the clone of the failed run, from its base commit,
      // and pushes to the branch of the failed run (interactive session 5.2).
      branch: `agent/ws-failing-tool/${failed.number}`,
      baseCommit: kept?.baseCommit,
    })
    expect(kept?.baseCommit).toEqual(expect.any(String))

    expect(await snapshot(failed.id)).toEqual(before)
    expect(await getWorkspace(db, failed.id)).toEqual(kept)
    expect(fake.state(failed.id)).toBe("removed")
    await executor.close()
  })

  // Bug: a sweep during the copy of a retry removes the new volume, so the
  // retry goes on in an empty workspace.
  test("a sweep during the copy leaves the volume of the retry", async () => {
    let swept = false
    const { executor, retrier, seen } = workspaceSetup({
      async duringCopy(sandbox, egress) {
        await sweep({
          db,
          sandbox,
          egress,
          keepDays: 7,
          hasWorkspaceAgent: () => true,
          log: () => undefined,
        })
        swept = true
      },
    })
    const failed = await failedWorkspaceRun(executor)

    failOn.note = null
    const queued = await retrier.retry(failed.id, "step")
    await executor.idle()

    expect(swept).toBe(true)
    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(seen.get(queued.id)).toBe(`made by ${failed.id}`)
    await executor.close()
  })

  // A retry from the step whose first open copies the volume of the failed
  // run, and a sandbox whose copy stops halfway, as a crash or a deploy stop
  // would leave it.
  async function cutCopy() {
    const setup = workspaceSetup()
    const failed = await failedWorkspaceRun(setup.executor)
    await setup.executor.close()
    const retry = await createRun(db, {
      agentId: workspaceAgent.id,
      trigger: { kind: "retry", detail: { from: "step" } },
      input: failed.input,
      title: "Retry",
      pool: "api",
      retryOf: failed.id,
    })
    const cut: Sandbox = {
      ...setup.sandbox,
      // The new volume holds a part of the work, and no container.
      async copyVolume(_from, to, image) {
        await setup.fake.create(to, {
          image,
          limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
        })
        await setup.fake.writeFile(to, work, new TextEncoder().encode("half"))
        await setup.fake.removeContainer(to)
        throw new Error("The service stopped.")
      },
    }
    const workspacesOn = (sandbox: Sandbox) =>
      createWorkspaces({
        db,
        sandbox,
        egress: setup.egress,
        mirrors: fakeMirrors().mirrors,
        now: () => new Date(),
        log: () => undefined,
        keepDays: 7,
      })
    const open = (sandbox: Sandbox) =>
      workspacesOn(sandbox).open(retry, workspaceAgent, {
        copyFrom: failed.id,
      })
    await expect(open(cut)).rejects.toThrow("The service stopped.")
    return { ...setup, failed, retry, open }
  }

  // Bug: a stop during the copy of a retry leaves a part of the copy, and
  // the next start goes on in it as if it held the work of the failed run.
  test("a copy that a stop cut off is made again at the next start", async () => {
    const { fake, sandbox, failed, retry, open } = await cutCopy()

    const opened = await open(sandbox)

    expect(opened?.fresh).toBe(false)
    expect(text(await fake.readFile(retry.id, work))).toBe(
      `made by ${failed.id}`,
    )
  })

  // Bug: a copy that a stop cut off goes on in the part of the copy when the
  // volume of the failed run is gone by the next start.
  test("a copy that a stop cut off fails the next start when the failed volume is gone", async () => {
    const { fake, sandbox, failed, open } = await cutCopy()
    await fake.remove(failed.id)

    await expect(open(sandbox)).rejects.toThrow("Retry it from the start.")
  })

  // Bug: after the volume is gone, a retry from the step starts on an empty
  // workspace with no word, instead of a new start.
  test("with the volume gone, only the retry from the start is taken, and it makes a new volume", async () => {
    const { fake, executor, retrier, seen, copies } = workspaceSetup()
    const failed = await failedWorkspaceRun(executor)

    // A volume that is gone while its row still says kept, then the row of
    // the sweeper.
    await fake.remove(failed.id)
    for (const remove of [
      async () => undefined,
      () => markWorkspaceRemoved(db, failed.id),
    ]) {
      await remove()
      const gone = await refusalOf(retrier.retry(failed.id, "step"))
      expect(gone.code).toBe("workspace_gone")
      expect(gone.message).toContain("from the start")
    }
    expect(await listRetries(db, failed.id)).toEqual([])

    failOn.note = null
    const queued = await retrier.retry(failed.id, "start")
    await executor.idle()
    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(seen.get(queued.id)).toBe(`made by ${queued.id}`)
    expect(copies).toEqual([])
    await executor.close()
  })

  // Bug: a retry from the step of a run that passed its disk limit starts
  // on a copy over the limit, and fails again at once.
  test("a volume over the disk limit takes only the retry from the start", async () => {
    const { fake, executor, retrier } = workspaceSetup()
    const failed = await failedWorkspaceRun(executor)
    fake.grow(failed.id, 1024 ** 3)

    expect(await conflictOf(retrier.retry(failed.id, "step"))).toContain(
      "disk limit",
    )
    expect(await listRetries(db, failed.id)).toEqual([])
    await executor.close()
  })

  // Bug: when Podman fails during the check of the volume, the owner gets a
  // raw server error with no word on what failed.
  test("a Podman error at the check of the volume says that the workspace could not be checked", async () => {
    const { sandbox, executor } = workspaceSetup()
    const failed = await failedWorkspaceRun(executor)
    const broken = (part: Partial<Sandbox>) =>
      createRetrier({
        db,
        executor,
        registry,
        sandbox: { ...sandbox, ...part },
      })
    const podmanDown = async () => {
      throw new Error("The list of the sandboxes failed: cannot connect")
    }

    for (const retrier of [
      broken({ list: podmanDown }),
      broken({ volumeBytes: podmanDown }),
    ]) {
      const error = await retrier.retry(failed.id, "step").then(
        () => undefined,
        (caught: unknown) => caught,
      )
      expect(error).toBeInstanceOf(RetryError)
      expect(error).toMatchObject({ reason: "unavailable" })
      expect((error as RetryError).message).toContain(
        "The workspace of the failed run could not be checked",
      )
      expect((error as RetryError).message).toContain("cannot connect")
    }
    expect(await listRetries(db, failed.id)).toEqual([])
    await executor.close()
  })

  // Bug: with a hung Podman, a retry from the step gave no answer for as long
  // as Podman hung.
  test("a Podman that does not answer fails the check of the volume in its time", async () => {
    const { sandbox, executor } = workspaceSetup()
    const failed = await failedWorkspaceRun(executor)
    const hung = await writeHungPodman()
    const podman = createPodmanSandbox({
      instance: "test",
      // This test makes no run, so it writes no skill.
      skillsDir: join(tmpdir(), "no-skills"),
      binary: hung.binary,
    })

    // The list of the volumes hangs, and then only the measure of the volume.
    for (const part of [
      { list: podman.list },
      { volumeBytes: podman.volumeBytes },
    ]) {
      const retrier = createRetrier({
        db,
        executor,
        registry,
        sandbox: { ...sandbox, ...part },
        limits: { listMs: 500, measureMs: 1000 },
      })
      await expect(retrier.retry(failed.id, "step")).rejects.toMatchObject({
        reason: "unavailable",
        message: expect.stringContaining("did not answer"),
      })
    }
    expect(await listRetries(db, failed.id)).toEqual([])
    await hung.remove()
    await executor.close()
  })
})
