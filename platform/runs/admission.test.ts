// The queue for room (M4 6.9, criterion 46): a run with a workspace starts
// only when its memory fits under the total of all sandboxes and the disk has
// room. A run that passes the disk limit of its workspace fails.
//
// The runs play recordings on the fake runner, and the sandbox is the fake. A
// run stays live while the test holds its command open. The tests assert the
// run rows, the reason that the API gives, and what the sandbox boundary saw.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { createApprovals } from "../controls/approvals"
import { createCanceller } from "../controls/cancel"
import { listApprovals } from "../db/approvals"
import { endRun } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRun, moveRun } from "../db/runs"
import { getWorkspace, insertWorkspace, keepWorkspace } from "../db/workspaces"
import { engineRoutes } from "../http/engine-routes"
import { startServer } from "../http/server"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  createFakeSandbox,
  createPodmanSandbox,
  type Sandbox,
} from "../sandbox"
import { freeDisk } from "../sandbox/sweeper"
import { createExecutor, type Executor, type ExecutorDeps } from "./executor"
import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  defineTool,
  manual,
  type Agent,
  type ToolContext,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { approveLimits } from "@/platform/testing/profile"
import { hookedDb } from "@/tests/support/faulty-db"
import { writeHungPodman } from "@/tests/support/hung-podman"
import { fakeMirrors } from "@/tests/support/mirrors"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { AllRunsResponse } from "../http/api-types"
import type { Registry } from "../registry"
import type { RunState } from "./lifecycle"

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  api = fetchAs(await signIn(db))
  for (const [id, memoryMb] of memoryOf) {
    await approveLimits(db, `example/${id}`, { memoryMb, diskGb: 1 })
  }
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const GIB = 1024 ** 3

// Runs one command in the sandbox of the run and waits for its end. The test
// ends the command, so it says how long the run stays live.
const readNote = defineTool({
  name: "demo.read_note",
  description: "Read a note from the workspace.",
  effect: "read",
  needsSandbox: true,
  input: z.object({ name: z.string() }),
  handler: async (input, context: ToolContext) => {
    const sandbox = context.sandbox
    if (sandbox === undefined) throw new Error("The tool has no sandbox.")
    await sandbox.exec(context.toolCall.id, `cat ${input.name}`, {
      timeoutSeconds: sandbox.commandSec,
    })
    for (;;) {
      const status = await sandbox.status(context.toolCall.id)
      if (status.state === "ended") return status.output
      if (status.state !== "running") return `The command is ${status.state}.`
      await Bun.sleep(10)
    }
  },
})

const demoTool = (name: string, effect: "read" | "write") =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect,
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

// The memory of the run profile of each agent with a workspace.
const memoryOf = new Map<string, number>()

const agent = (id: string, memoryMb: number | null, asks = false) => {
  if (memoryMb !== null) memoryOf.set(id, memoryMb)
  return defineAgent({
    id,
    description: "An agent for the queue tests.",
    model: "claude-haiku-5-5",
    pool: "plan",
    budget: { usdPerWeek: 5, atBudget: "ask" },
    triggers: [manual()],
    title: () => "Queue run",
    prompt: () => "Do the work.",
    // defer-allow calls these four tools, and echo-read calls the read one.
    tools: asks
      ? [
          demoTool("demo.add_event", "write"),
          demoTool("demo.read_note", "read"),
          demoTool("demo.save_note", "write"),
          demoTool("demo.send_mail", "write"),
        ]
      : [memoryMb === null ? demoTool("demo.read_note", "read") : readNote],
    limits: { maxTurns: 6 },
    ...(memoryMb === null
      ? {}
      : {
          workspace: {
            // Each agent has its own repository, whose approved run profile
            // sets the memory of the sandbox (run profile spec 3.4).
            repository: `example/${id}`,
            // The test has no egress proxy.
            maxNetwork: "none",
          },
        }),
  })
}

const big = agent("queue-big", 2048)
const small = agent("queue-small", 512)
const huge = agent("queue-huge", 4096)
const asker = agent("queue-asker", 2048, true)
const plain = agent("queue-plain", null)
// Its repository gets a profile that fails its check.
const checked = agent("queue-checked", 512)

const agents: Agent[] = [big, small, huge, asker, plain, checked]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((entry) => entry.id === id),
  getAgent: (id) => agents.find((entry) => entry.id === id),
  source: () => undefined,
}

type Limits = NonNullable<ExecutorDeps["sandboxLimits"]>

// The total holds one big run and one small run, and not two big runs.
function setup(
  limits: Limits = {},
  executorDb: Db = db,
  extra: Partial<ExecutorDeps> = {},
) {
  // The open command of each run.
  const open = new Map<string, string>()
  const fake = createFakeSandbox({
    script: ({ runId, callId }) => {
      open.set(runId, callId)
      return { state: "running" }
    },
  })
  const created: string[] = []
  const sandbox: Sandbox = {
    ...fake,
    create: (runId, spec) => {
      created.push(runId)
      return fake.create(runId, spec)
    },
  }
  const executor = createExecutor({
    db: executorDb,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    sandbox,
    mirrors: fakeMirrors().mirrors,
    sandboxLimits: { memoryTotalMb: 3000, ...limits },
    ...extra,
    runner: createFakeRunner({
      recordings: (entry) =>
        entry.id === "queue-asker"
          ? { start: "defer-allow.start", resumes: ["defer-allow.resume"] }
          : { start: "echo-read" },
      runTools: true,
    }),
  })

  const submit = async (entry: Agent) =>
    (await executor.submit({ agentId: entry.id, trigger: { kind: "manual" } }))
      .id

  /** Ends the open command of a run, so the run goes on to its end. */
  async function release(runId: string) {
    await waitFor(async () => open.has(runId), "the command of the run")
    fake.finish(runId, open.get(runId) as string, 0, "text")
    await waitForState(runId, "succeeded")
  }

  return { fake, sandbox, created, open, executor, submit, release }
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const stateOf = async (runId: string) => (await getRun(db, runId))?.state

const waitForState = (runId: string, state: RunState) =>
  waitFor(async () => (await stateOf(runId)) === state, `the state ${state}`)

const waitForHold = (executor: Executor, runId: string) =>
  waitFor(
    async () => executor.holdReason(runId) !== undefined,
    "the hold of the run",
  )

describe("the memory total of all sandboxes", () => {
  // The sandboxes take more memory than the host gives them, or a run that
  // waited for memory never starts, or the owner cannot see why it waits.
  test("a run that does not fit stays queued with that reason, and starts when the memory is free", async () => {
    const s = setup()
    const config = loadConfig({
      DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
      PUBLIC_ORIGIN: "https://tiller.example.com",
    })
    const server = startServer({
      config,
      deps: {
        db,
        engine: engineRoutes({ config, registry, db, executor: s.executor }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    try {
      const first = await s.submit(big)
      const second = await s.submit(big)
      // A run with no workspace needs no sandbox memory, so it passes.
      const other = await s.submit(plain)
      await waitForHold(s.executor, second)
      await waitForState(other, "succeeded")

      expect(await stateOf(second)).toBe("queued")
      expect(s.created).toEqual([first])
      const response = await api(
        `http://127.0.0.1:${server.port}/api/runs?filter=queued`,
      )
      const feed = ((await response.json()) as AllRunsResponse).feed
      const entry = feed.find(
        (item) => item.kind === "queued" && item.run.id === second,
      )
      // Criterion 46: the reason is the memory, with the setting to change.
      expect(entry).toMatchObject({
        reason: expect.stringContaining("SANDBOX_MEMORY_TOTAL_MB"),
      })

      await s.release(first)
      await s.release(second)
      expect(s.executor.holdReason(second)).toBeUndefined()
    } finally {
      await s.executor.suspend()
      await server.stop()
    }
  })

  // A stream of small runs starves a big run for ever.
  test("a later run does not pass a run that waits for memory", async () => {
    const s = setup()
    // The order in which the runs move to `running`, as the feed sees it.
    const started: string[] = []
    const unsubscribe = s.executor.subscribeAll((notice) => {
      if (notice.type === "state" && notice.run.state === "running") {
        started.push(notice.run.id)
      }
    })
    try {
      const first = await s.submit(big)
      const second = await s.submit(big)
      await waitForHold(s.executor, second)
      const third = await s.submit(small)
      await waitForHold(s.executor, third)
      expect(s.created).toEqual([first])

      await s.release(first)
      await s.release(second)
      await s.release(third)
      // Both fit now, and they start in their order. Their workspaces then
      // open side by side, so the order of the two sandboxes is free.
      expect(started).toEqual([first, second, third])
      expect(s.created.toSorted()).toEqual([first, second, third].toSorted())
    } finally {
      unsubscribe()
      await s.executor.suspend()
    }
  })

  // A cancelled run keeps its place in the queue for memory, so no later run
  // starts again.
  test("the cancel of a run that waits for memory lets the next one start", async () => {
    const s = setup()
    try {
      const first = await s.submit(big)
      const second = await s.submit(big)
      await waitForHold(s.executor, second)
      const third = await s.submit(small)
      await waitForHold(s.executor, third)

      await createCanceller({ db, executor: s.executor }).cancel(second)

      // The small run fits beside the first one.
      await waitForState(third, "running")
      expect(await stateOf(second)).toBe("cancelled")
      expect(s.executor.holdReason(second)).toBeUndefined()
      await s.release(third)
      await s.release(first)
      expect(s.created).toEqual([first, third])
    } finally {
      await s.executor.suspend()
    }
  })

  // The cancel fails with "did not settle" when it comes while a slot checks
  // a recovered run that then waits for memory.
  test("the cancel of a recovery that waits for memory ends the run, also while a slot checks it", async () => {
    // A crash left it in `running`, and another run holds the memory it needs.
    const run = await createRun(db, {
      agentId: big.id,
      trigger: { kind: "manual" },
      title: "Queue run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    // The check of the slot waits until the cancel has asked for the stop.
    const gate = Promise.withResolvers<void>()
    const gated = hookedDb(db, async (_text, values) => {
      if (values?.[0] === run.id) await gate.promise
    })
    const s = setup({}, gated)
    const executor: Executor = {
      ...s.executor,
      interrupt: (runId) => {
        const stopped = s.executor.interrupt(runId)
        gate.resolve()
        return stopped
      },
    }
    try {
      const other = await s.submit(big)
      await waitForState(other, "running")
      await s.executor.recover()
      const cancelled = await createCanceller({ db, executor }).cancel(run.id)

      expect(cancelled.state).toBe("cancelled")
      await s.release(other)
    } finally {
      gate.resolve()
      await s.executor.suspend()
    }
  })

  // A run that no wait can help blocks each run behind it, or it stays
  // queued for ever, and the owner does not learn that the setting is too
  // low.
  test("a run that needs more than the total fails with both numbers, and blocks no other run", async () => {
    const s = setup()
    try {
      const never = await s.submit(huge)
      await waitForState(never, "failed")
      const later = await s.submit(small)
      await s.release(later)

      const message = (await getRun(db, never))?.failureMessage
      expect(message).toContain("4096 MB")
      expect(message).toContain("3000 MB")
      expect(message).toContain("SANDBOX_MEMORY_TOTAL_MB")
      expect(s.executor.holdReason(never)).toBeUndefined()
      expect(s.created).toEqual([later])
    } finally {
      await s.executor.suspend()
    }
  })

  // Bug: the hint tells the owner to lower a limit that was too low. A run
  // that needs its memory dies at a lower limit (run 17: exit code 137 at
  // 2048 MB), so the only fix is a larger total.
  test("a run that needs more than the total tells the owner to raise the total, not to lower the memory of the agent", async () => {
    const s = setup()
    try {
      const never = await s.submit(huge)
      await waitForState(never, "failed")
      const run = await getRun(db, never)
      expect(run?.failureMessage).toContain(
        "Raise SANDBOX_MEMORY_TOTAL_MB to at least 4096 MB",
      )
      expect(run?.failureMessage).not.toMatch(/lower/i)
      expect(run?.failureCause?.limits).toMatchObject([
        {
          limit: "sandbox_memory",
          held: true,
          settings: [
            { key: "limits.memoryMb", where: "repository", change: "lower" },
            { key: "SANDBOX_MEMORY_TOTAL_MB", where: "host", change: "raise" },
          ],
        },
      ])
    } finally {
      await s.executor.suspend()
    }
  })

  // A waiting run holds memory for days, or the answer of the owner starts a
  // sandbox with no room, or it starts the run over.
  test("a waiting run gives its memory back, and its resume waits for memory", async () => {
    const s = setup()
    try {
      const asked = await s.submit(asker)
      await waitForState(asked, "waiting")
      const other = await s.submit(big)
      await waitForState(other, "running")

      const approvals = createApprovals({ db, executor: s.executor })
      for (const approval of await listApprovals(db, asked)) {
        await approvals.answer(approval.id, { decision: "approve" })
      }
      await waitForHold(s.executor, asked)
      expect(await stateOf(asked)).toBe("waiting")

      await s.release(other)
      await waitForState(asked, "succeeded")
      // The one sandbox of the first stream: the resume did not start over.
      expect(s.created).toEqual([asked, other])
    } finally {
      await s.executor.suspend()
    }
  })
})

describe("the run profile at the claim", () => {
  // Bug: a read of the run profile that throws in the claim left the run
  // queued with nothing that picks it up again.
  test("a failed read of the profile holds a new run and checks it again", async () => {
    let failing = true
    const faulty = hookedDb(db, (text) => {
      if (failing && text.includes("repository_profiles")) {
        failing = false
        throw new Error("Connection terminated unexpectedly")
      }
    })
    const s = setup({}, faulty, {
      // The wait before the recheck of a failed read.
      budget: { planCeiling: 1, apiCreditMonthlyUsd: 100, retryMs: 10 },
    })
    try {
      const run = await s.submit(small)
      await s.release(run)
      expect(failing).toBe(false)
    } finally {
      await s.executor.suspend()
    }
  })

  // Bug: an approved profile that no longer passes its check (a schema
  // change) left the run queued for good, or started it with other limits
  // than the owner approved.
  test("an approved profile that fails its check fails the run, and blocks no other run", async () => {
    await db.query("UPDATE profiles SET profile = $1 WHERE repository = $2", [
      '{ "version": 2 }',
      "example/queue-checked",
    ])
    const s = setup()
    try {
      const broken = await s.submit(checked)
      await waitForState(broken, "failed")
      const later = await s.submit(small)
      await s.release(later)

      const failed = await getRun(db, broken)
      expect(failed?.failureMessage).toContain(
        "The approved run profile of example/queue-checked no longer passes its check, so the run must not start",
      )
      expect(s.created).toEqual([later])
    } finally {
      await s.executor.suspend()
    }
  })
})

describe("the free disk", () => {
  // A new run fills the last free space of the container storage, and each
  // live run fails with it.
  test("a new run stays queued while the disk is below the limit, and starts when it has room", async () => {
    const s = setup({ minFreeDiskGb: 5, diskRecheckMs: 20 })
    s.fake.setFreeDisk(4 * GIB)
    try {
      const run = await s.submit(small)
      await waitForHold(s.executor, run)
      expect(await stateOf(run)).toBe("queued")
      expect(s.executor.holdReason(run)).toContain("SANDBOX_MIN_FREE_DISK_GB")
      expect(s.created).toEqual([])

      s.fake.setFreeDisk(6 * GIB)
      await s.release(run)
    } finally {
      await s.executor.suspend()
    }
  })

  // A full disk holds every new run for days: kept volumes go only at the
  // end of their keep time.
  test("a run that waits for disk makes the sweeper remove a kept volume before its keep time, and then starts", async () => {
    const sweeping: { sandbox?: Sandbox } = {}
    const s = setup({ minFreeDiskGb: 5, diskRecheckMs: 20 }, db, {
      onDiskHold: async () => {
        const { sandbox } = sweeping
        if (sandbox === undefined) return 0
        return freeDisk({
          db,
          sandbox,
          keepDays: 7,
          minFreeDiskGb: 5,
          hasWorkspaceAgent: () => true,
          log: () => undefined,
        })
      },
    })
    // The volume of an ended run, with the oldest keep time of the kept
    // volumes that the tests before left. Its removal frees 2 GB.
    const ended = await createRun(db, {
      agentId: small.id,
      trigger: { kind: "manual" },
      title: "An ended run",
      pool: "plan",
    })
    await moveRun(db, ended.id, "running")
    await endRun(db, ended.id, "succeeded", {}, "running")
    await s.fake.create(ended.id, {
      image: "tiller-sandbox:1",
      limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
    })
    await s.fake.removeContainer(ended.id)
    await insertWorkspace(db, {
      runId: ended.id,
      volume: `tiller-run-${ended.id}`,
      branch: "agent/queue-small/1",
    })
    await keepWorkspace(db, ended.id, new Date(Date.now() + 3_600_000))
    s.fake.setFreeDisk(4 * GIB)
    sweeping.sandbox = {
      ...s.sandbox,
      async remove(runId) {
        await s.fake.remove(runId)
        s.fake.setFreeDisk(6 * GIB)
      },
    }
    try {
      const run = await s.submit(small)
      await s.release(run)
      expect(await getWorkspace(db, ended.id)).toMatchObject({
        state: "removed",
        removedReason: "disk",
      })
    } finally {
      await s.executor.suspend()
    }
  })

  // With a hung Podman the read of the free disk did not end. The executor
  // claims one run at a time, so no run started, with a workspace or not.
  test("while Podman does not answer the disk read, a new run with a workspace waits with that reason, and other runs start", async () => {
    const hung = await writeHungPodman()
    const podman = createPodmanSandbox({
      instance: "test",
      // No run of these tests gets a skill folder.
      skillsDir: join(tmpdir(), "admission-no-skills"),
      binary: hung.binary,
      readLimits: { imageToolsMs: 500, storageMs: 500, freeDiskMs: 500 },
    })
    const s = setup({ minFreeDiskGb: 5, diskRecheckMs: 20 })
    const answers = s.sandbox.freeDiskBytes
    s.sandbox.freeDiskBytes = podman.freeDiskBytes
    try {
      const run = await s.submit(small)
      const other = await s.submit(plain)
      await waitForState(other, "succeeded")

      expect(await stateOf(run)).toBe("queued")
      expect(s.executor.holdReason(run)).toContain("did not answer")
      expect(s.created).toEqual([])

      s.sandbox.freeDiskBytes = answers
      await s.release(run)
    } finally {
      await s.executor.suspend()
      await hung.remove()
    }
  })
  // Each held run read the free disk in turn. With a hung Podman, 50 held
  // runs held the queue for 50 time limits at each recheck.
  test("the runs that wait for disk share one read of the free disk, so a hung Podman holds the queue for one time limit", async () => {
    const hung = await writeHungPodman()
    const podman = createPodmanSandbox({
      instance: "test",
      // No run of these tests gets a skill folder.
      skillsDir: join(tmpdir(), "admission-no-skills"),
      binary: hung.binary,
      readLimits: { imageToolsMs: 500, storageMs: 500, freeDiskMs: 500 },
    })
    const s = setup({ minFreeDiskGb: 5 })
    const answers = s.sandbox.freeDiskBytes
    let reads = 0
    s.sandbox.freeDiskBytes = () => {
      reads++
      return podman.freeDiskBytes()
    }
    try {
      const held: string[] = []
      for (let i = 0; i < 10; i++) held.push(await s.submit(small))
      const other = await s.submit(plain)
      await waitForState(other, "succeeded")

      expect(reads).toBe(1)
      for (const run of held) expect(await stateOf(run)).toBe("queued")
    } finally {
      s.sandbox.freeDiskBytes = answers
      await s.executor.suspend()
      await hung.remove()
    }
  })
})

describe("the disk limit of a workspace", () => {
  // One run writes until the disk of the host is full.
  test("a run whose volume passes its limit fails, with its command killed and its volume kept", async () => {
    const s = setup({ diskCheckMs: 20 })
    try {
      const run = await s.submit(small)
      await waitFor(async () => s.open.has(run), "the command of the run")
      // At the limit is not above it.
      s.fake.grow(run, GIB)
      await Bun.sleep(100)
      expect(await stateOf(run)).toBe("running")

      s.fake.grow(run, 1)
      await waitForState(run, "failed")
      await s.executor.idle()

      expect((await getRun(db, run))?.failureMessage).toContain("disk")
      expect(await s.fake.status(run, s.open.get(run) as string)).toMatchObject(
        { state: "ended", exitCode: 137 },
      )
      expect(s.fake.state(run)).toBe("removed")
      expect((await getWorkspace(db, run))?.state).toBe("kept")
    } finally {
      await s.executor.suspend()
    }
  })
})
