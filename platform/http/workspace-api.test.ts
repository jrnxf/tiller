// The API fields of M4 section 8: the workspace of an agent (E3), the result
// link of a run (E4), the sandbox numbers of the machine (E5), and what is
// left of the workspace of a failed run, for its retry.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { z } from "zod"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRunWithSteps, moveRun, storeRunResult } from "../db/runs"
import {
  insertWorkspace,
  keepWorkspace,
  markWorkspaceRemoved,
} from "../db/workspaces"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { createFakeSandbox, sandboxName } from "../sandbox"
import { engineRoutes } from "./engine-routes"
import { createRunExtras } from "./routes/run-extras"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { defineAgent, manual, type Agent } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { approveLimits } from "@/platform/testing/profile"
import echo from "@/tests/fixtures/agents/echo/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Registry } from "../registry"
import type {
  ApiAgent,
  HandoffsResponse,
  MachineResponse,
  RunDetailResponse,
  RunListResponse,
  WorkspaceToolsResponse,
} from "./api-types"

const GIB = 1024 ** 3
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: "https://tiller.example.com",
  SANDBOX_MEMORY_TOTAL_MB: "10240",
  SANDBOX_KEEP_DAYS: "3",
})

const coder = defineAgent({
  id: "coder",
  description: "An agent with a workspace.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 3, maxMinutes: 20 },
  workspace: {
    repository: "example/harbor",
    image: "sandbox-with-tools:1",
    egress: ["registry.npmjs.org"],
  },
  result: z.object({
    sentence: z.string(),
    label: z.string().optional(),
    url: z.string().optional(),
  }),
  title: () => "Code",
  prompt: () => "Work.",
})

// The CI triage agent hands a fix to the builder agent (M4 6.14).
const builder = defineAgent({
  id: "builder",
  description: "An agent that takes a task in its start form.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual({ input: { label: "Task", required: true } })],
  tools: [],
  limits: { maxTurns: 3, maxMinutes: 20 },
  workspace: {
    repository: "example/harbor",
    image: "sandbox-with-tools:1",
  },
  title: () => "Build",
  prompt: () => "Build.",
})

const triage = defineAgent({
  id: "triage",
  description: "An agent that reads a CI failure.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 3, maxMinutes: 20 },
  handoff: { agent: "builder", label: "Fix it" },
  result: z.object({
    sentence: z.string(),
    handoff: z
      .object({ task: z.string(), repository: z.string().optional() })
      .optional(),
  }),
  title: () => "Triage",
  prompt: () => "Read the failure.",
})

const agents: Agent[] = [echo, coder, builder, triage]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((entry) => entry.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const sandbox = createFakeSandbox({
  imageTools: { "sandbox-with-tools:1": ["git", "ripgrep", "bun"] },
})

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await approveLimits(db, "example/harbor", { diskGb: 1 })
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: {
      db,
      engine: engineRoutes({ config, registry, db, executor, sandbox }),
    },
    staticDir: "/nonexistent",
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
  api = fetchAs(await signIn(db))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server.stop()
  await executor.close()
  await db.close()
  await postgres.stop()
})

async function get<T>(path: string): Promise<T> {
  const response = await api(`${base}${path}`)
  expect(response.status).toBe(200)
  return (await response.json()) as T
}

async function passedRun(urls: unknown[]): Promise<string> {
  const run = await createRun(db, {
    agentId: "coder",
    trigger: { kind: "manual" },
    title: "Code",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  // A resumed run ends with a new result, and the last one counts.
  for (const url of urls) {
    await storeRunResult(db, run.id, {
      structuredOutput: { sentence: "Opened pull request #18", url },
      text: null,
      schema: coder.result,
    })
  }
  await moveRun(db, run.id, "succeeded")
  return run.id
}

/** A passed triage run that offers "Fix it" to the builder agent. */
async function triaged(repository: string): Promise<string> {
  const run = await createRun(db, {
    agentId: "triage",
    trigger: { kind: "manual" },
    title: "Triage",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  await storeRunResult(db, run.id, {
    structuredOutput: {
      sentence: "The lint step failed.",
      handoff: { task: "  Fix the lint error in web/src.  ", repository },
    },
    text: null,
    schema: triage.result,
  })
  await moveRun(db, run.id, "succeeded")
  return run.id
}

async function failedRun(): Promise<string> {
  const run = await createRun(db, {
    agentId: "coder",
    trigger: { kind: "manual" },
    title: "Code",
    pool: "plan",
  })
  await moveRun(db, run.id, "running")
  await sandbox.create(run.id, {
    image: "sandbox-with-tools:1",
    limits: { memoryMb: 2048, cpus: 2, pids: 512, diskMb: 1024 },
  })
  await insertWorkspace(db, {
    runId: run.id,
    volume: sandboxName(run.id),
    branch: "agent/coder/1",
  })
  await moveRun(db, run.id, "failed", {
    failure: { step: 2, message: "The tests failed.", kind: "tool" },
  })
  await keepWorkspace(db, run.id, new Date("2030-01-01T00:00:00.000Z"))
  return run.id
}

// The bug: the Workspace card shows no tools, or the settings of another
// agent, or the name of the image. And a Podman that does not answer holds
// every screen, as each one loads the agent list: the tools load apart.
test("GET /api/agents/:id returns the workspace, and the tools of the image load apart", async () => {
  const agent = await get<ApiAgent>("/api/agents/coder")
  expect(agent.limits).toEqual({ maxTurns: 3, maxMinutes: 20 })
  expect(agent.workspace).toEqual({
    repository: "example/harbor",
    branch: "agent/coder/<run>",
    pullRequest: null,
    egress: ["registry.npmjs.org"],
    maxNetwork: "limited",
    limits: { maxUsd: 5 },
    keepDays: 3,
  })
  expect(
    await get<WorkspaceToolsResponse>("/api/agents/coder/workspace-tools"),
  ).toEqual({ tools: ["git", "ripgrep", "bun"] })
  expect((await get<ApiAgent>("/api/agents/echo")).workspace).toBeNull()
  const none = await api(`${base}/api/agents/echo/workspace-tools`)
  expect(none.status).toBe(404)
})

// The bug: the Sandboxes card says that more sandboxes fit than the memory
// total lets start.
test("GET /api/machine returns the sandboxes against the memory total", async () => {
  const { sandboxes } = await get<MachineResponse>("/api/machine")
  expect(sandboxes).toMatchObject({
    live: [],
    memoryTotalMb: 10240,
    // 10240 MB hold two sandboxes of 4096 MB, not two and a half.
    fits: 2,
    memoryMb: { min: 4096, max: 4096 },
  })
  expect(sandboxes?.disk).toEqual({
    usedBytes: expect.any(Number),
    totalBytes: expect.any(Number),
    freeBytes: expect.any(Number),
  })
})

// The bug: a link that the model wrote runs a script in the page of the
// owner, or the feed shows the link of an older result of the run.
test("a run gives the link of its last result, and only an https one", async () => {
  const good = await passedRun([
    "https://example.com/old",
    "https://github.com/example/harbor/pull/18",
  ])
  // The backfill of migration 0031 copied the links as the model wrote them,
  // so a row can hold one that the store would refuse.
  const bad = await passedRun([])
  await db.query("UPDATE runs SET result_url = $2 WHERE id = $1", [
    bad,
    "javascript:alert(1)",
  ])
  const detail = await get<RunDetailResponse>(`/api/runs/${good}`)
  expect(detail.run.resultUrl).toBe("https://github.com/example/harbor/pull/18")
  const list = await get<RunListResponse>("/api/agents/coder/runs")
  const urls = new Map(list.runs.map((run) => [run.id, run.resultUrl]))
  expect(urls.get(good)).toBe("https://github.com/example/harbor/pull/18")
  expect(urls.get(bad)).toBeNull()
})

// The bug: the Fix it button of a CI failure in another repository starts the
// builder agent on its own repository, or the task of the triage run does not
// reach the start form.
test("a passed run offers the start form of its handoff agent only for that agent's repository", async () => {
  const same = await triaged("Example/Harbor")
  const other = await triaged("example/other")
  const detail = await get<RunDetailResponse>(`/api/runs/${same}`)
  expect(detail.run.handoff).toEqual({
    agentId: "builder",
    label: "Fix it",
    repository: "example/harbor",
    task: "Fix the lint error in web/src.",
    state: "open",
    takenBy: null,
  })
  const list = await get<RunListResponse>("/api/agents/triage/runs")
  const offers = new Map(list.runs.map((run) => [run.id, run.handoff]))
  expect(offers.get(same)?.agentId).toBe("builder")
  expect(offers.get(other)).toBeNull()
})

// Findings spec 5.9: Home lists each open handoff offer under "Waiting for
// you". The bug: an offer that the owner took or dismissed stays there.
test("a taken handoff still asks for the owner on Home", async () => {
  const waiting = async () =>
    (await get<HandoffsResponse>("/api/handoffs")).runs.map((run) => run.id)
  const dismiss = (id: string) =>
    api(`${base}/api/runs/${id}/handoff/dismiss`, {
      method: "POST",
      headers: { origin: config.publicOrigin },
    })
  const taken = await triaged("example/harbor")
  const dismissed = await triaged("example/harbor")
  const open = await triaged("example/harbor")
  expect(await waiting()).toEqual(
    expect.arrayContaining([taken, dismissed, open]),
  )

  const take = await createRun(db, {
    agentId: "builder",
    trigger: { kind: "manual" },
    title: "Build",
    pool: "plan",
    handoffFrom: taken,
  })
  expect((await dismiss(dismissed)).status).toBe(200)

  const now = await waiting()
  expect(now).toContain(open)
  expect(now).not.toContain(taken)
  expect(now).not.toContain(dismissed)
  // The source run names the run that took it, in place of its button.
  const source = await get<RunDetailResponse>(`/api/runs/${taken}`)
  expect(source.run.handoff?.state).toBe("taken")
  expect(source.run.handoff?.takenBy).toEqual({
    runId: take.id,
    number: take.number,
  })
  // A run with no offer has nothing to dismiss.
  expect((await dismiss(await passedRun([]))).status).toBe(409)
})

// The bug: the web offers "Retry from step" for a run whose volume is gone
// or over its limit, and the owner gets a 409.
test("a failed run says if a retry from its step can copy its workspace", async () => {
  const kept = await failedRun()
  const over = await failedRun()
  sandbox.grow(over, 2 * GIB)
  const gone = await failedRun()
  await sandbox.remove(gone)
  const removed = await failedRun()
  await markWorkspaceRemoved(db, removed)

  const copy = async (id: string) =>
    (await get<RunDetailResponse>(`/api/runs/${id}`)).run.workspace?.copy
  expect(await copy(kept)).toBe("ok")
  expect(await copy(over)).toBe("over_limit")
  expect(await copy(gone)).toBe("gone")
  expect(await copy(removed)).toBe("gone")
  const detail = await get<RunDetailResponse>(`/api/runs/${kept}`)
  expect(detail.run.workspace).toEqual({
    state: "kept",
    keepUntil: "2030-01-01T00:00:00.000Z",
    removedReason: null,
    container: null,
    copy: "ok",
    repository: null,
    network: null,
    memory: null,
  })
  // A run with no workspace has none.
  const plain = await passedRun([])
  expect(
    (await get<RunDetailResponse>(`/api/runs/${plain}`)).run.workspace,
  ).toBeNull()
})

// The bug: one load of a list started the Podman commands of each failed run
// at one time, so 40 failed runs made more than 40 processes at once.
test("the run lists measure only a few workspaces at one time", async () => {
  const failed: string[] = []
  for (let count = 0; count < 10; count += 1) failed.push(await failedRun())
  const measure = sandbox.volumeBytes
  let running = 0
  let most = 0
  sandbox.volumeBytes = async (runId) => {
    running += 1
    most = Math.max(most, running)
    await Bun.sleep(20)
    running -= 1
    return measure(runId)
  }
  try {
    // Two screens at one moment share the limit.
    const lists = await Promise.all([
      get<RunListResponse>("/api/runs"),
      get<RunListResponse>("/api/agents/coder/runs"),
    ])
    for (const list of lists) {
      const copies = list.runs
        .filter((run) => failed.includes(run.id))
        .map((run) => run.workspace?.copy)
      expect(copies).toEqual(failed.map(() => "ok"))
    }
    expect(most).toBe(4)
  } finally {
    sandbox.volumeBytes = measure
  }
})

// The bug: a list of runs waited for each measure to end, so a hung Podman
// made the screen spin.
test("a run list answers when no measure ends", async () => {
  const found = await getRunWithSteps(db, await failedRun())
  if (found === null) throw new Error("The run is gone.")
  const runExtras = createRunExtras({
    registry,
    db,
    sandbox: {
      ...sandbox,
      volumeBytes: () => new Promise<number>(() => undefined),
    },
    listWaitMs: 50,
  })
  const [run] = await runExtras([found.run])
  // With no answer the retry shows, and the API has the last word.
  expect(run?.workspace?.copy).toBe("ok")
})
