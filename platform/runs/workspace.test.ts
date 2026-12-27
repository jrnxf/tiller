// The workspace of a run in the executor (M4 6.4, 6.6, 6.9): the sandbox is
// made at the start, stopped at a wait, started at a resume, and removed at
// the end. A cancel kills the commands first. The run fails at its time limit.
//
// The runs play recordings on the fake runner, and the sandbox is the fake.
// The tests assert what the Sandbox and the Egress boundaries saw, the run
// rows and the workspace rows.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { createApprovals } from "../controls/approvals"
import { createCanceller } from "../controls/cancel"
import { createFollowUps } from "../controls/follow-up"
import { listApprovals } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { setRepositoryNetwork } from "../db/repository-networks"
import { getRun, readEventLog } from "../db/runs"
import { getWorkspace } from "../db/workspaces"
import { defaultLimits } from "../profile/limits"
import { createFakeRunner, defaultFixtureDir } from "../runtime/fake-runner"
import {
  createFakeSandbox,
  SandboxError,
  type Egress,
  type EgressNetwork,
  type FakeScript,
  type Sandbox,
  type SandboxSpec,
} from "../sandbox"
import { LIMITED_HOSTS } from "../sandbox/network"
import { createExecutor, type Executor } from "./executor"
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
import { fakeMirrors, untilStopped } from "@/tests/support/mirrors"

import type { PickModel } from "../model-pick/router"
import type { ProfileImages } from "../profile/image"
import type { Registry } from "../registry"
import type { Mirrors } from "../repo/mirror"
import type { Runner } from "../runtime/runner"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  await approveLimits(db, "example/repo", { commandSec: 90 })
  await approveLimits(db, "example/disk", { commandSec: 90, diskGb: 1 })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const workspace = {
  repository: "example/repo",
  egress: ["registry.npmjs.org"],
} as const

const base = {
  description: "An agent for the workspace tests.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  title: () => "Workspace run",
  prompt: () => "Do the work.",
  workspace,
} as const

// Runs `cat <name>` in the sandbox of the run and returns its output. The
// echo-read recording calls it once.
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

// defer-allow and error-max-turns call these four tools.
const demoTools = [
  demoTool("demo.add_event", "write"),
  demoTool("demo.read_note", "read"),
  demoTool("demo.save_note", "write"),
  demoTool("demo.send_mail", "write"),
]

const reader = defineAgent({
  ...base,
  id: "ws-reader",
  tools: [readNote],
  limits: { maxTurns: 4 },
})
const asker = defineAgent({
  ...base,
  id: "ws-asker",
  tools: demoTools,
  limits: { maxTurns: 6, maxMinutes: 1 },
})
const failer = defineAgent({
  ...base,
  id: "ws-failer",
  tools: demoTools,
  limits: { maxTurns: 6 },
})
const disker = defineAgent({
  ...base,
  id: "ws-disker",
  // Its own repository, whose run profile has a small disk.
  workspace: { ...workspace, repository: "example/disk" },
  tools: demoTools,
  limits: { maxTurns: 6 },
})
const plain = defineAgent({
  ...base,
  id: "ws-none",
  workspace: undefined,
  tools: demoTools,
  limits: { maxTurns: 6 },
})

// Its recording ends with a result whose link no pr.open call opened.
const linker = defineAgent({
  ...base,
  id: "ws-linker",
  tools: [],
  limits: { maxTurns: 4 },
  result: z.object({ sentence: z.string().min(1), url: z.string() }),
})

// An agent whose file allows any level (M4 6.15).
const opener = defineAgent({
  ...base,
  id: "ws-opener",
  workspace: { ...workspace, maxNetwork: "full" },
  tools: [readNote],
  limits: { maxTurns: 4 },
})

// An agent that asks, and whose file allows any level.
const openAsker = defineAgent({
  ...asker,
  id: "ws-open-asker",
  workspace: { ...workspace, maxNetwork: "full" },
})

// An agent whose router picks the model of each run (model pick spec 6).
const picker = defineAgent({
  ...base,
  id: "ws-picker",
  workspace: { ...workspace, models: ["claude-sonnet-5-5"] },
  modelPick: {},
  tools: demoTools,
  limits: { maxTurns: 6 },
})

// Agents whose repository has an approved run profile, and none.
const profiled = defineAgent({
  ...base,
  id: "ws-profiled",
  workspace: { ...workspace, repository: "example/profiled" },
  tools: [readNote],
  limits: { maxTurns: 4 },
})
const imaged = defineAgent({
  ...base,
  id: "ws-imaged",
  workspace: { ...workspace, repository: "example/imaged" },
  tools: [readNote],
  limits: { maxTurns: 4 },
})
const bare = defineAgent({
  ...base,
  id: "ws-bare",
  workspace: { ...workspace, repository: "example/bare" },
  tools: [readNote],
  limits: { maxTurns: 4 },
})

// An agent that waits for an approval, on a repository whose profile a test
// approves again while the run waits.
const pinner = defineAgent({
  ...base,
  id: "ws-pinner",
  workspace: { ...workspace, repository: "example/pinning" },
  tools: demoTools,
  limits: { maxTurns: 6 },
})

const agents: Agent[] = [
  pinner,
  profiled,
  imaged,
  bare,
  picker,
  reader,
  asker,
  failer,
  disker,
  plain,
  linker,
  opener,
  openAsker,
]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const recordings = (agent: Agent) => {
  switch (agent.id) {
    case "ws-reader":
    case "ws-opener":
    case "ws-profiled":
    case "ws-imaged":
    case "ws-bare":
      return { start: "echo-read" }
    case "ws-linker":
      return { start: "forged-link" }
    case "ws-failer":
    case "ws-none":
      return { start: "error-max-turns" }
    default:
      return {
        start: "defer-allow.start",
        resumes: ["defer-allow.resume"],
      }
  }
}

type Call = { method: string; runId: string }

// The fake sandbox, with a log of each lifecycle call of the executor.
function spySandbox(script?: FakeScript) {
  const fake = createFakeSandbox({ script })
  const calls: Call[] = []
  const lifecycle = [
    "create",
    "start",
    "stop",
    "kill",
    "removeContainer",
    "remove",
  ] as const
  const sandbox: Sandbox = { ...fake }
  for (const method of lifecycle) {
    const real = fake[method].bind(fake) as (
      runId: string,
      ...rest: unknown[]
    ) => Promise<void>
    Object.assign(sandbox, {
      [method]: (runId: string, ...rest: unknown[]) => {
        calls.push({ method, runId })
        return real(runId, ...rest)
      },
    })
  }
  return { fake, sandbox, calls }
}

// An egress that starts no proxy, with a log of each call.
function spyEgress() {
  const calls: (Call & { network?: EgressNetwork })[] = []
  const egress: Egress = {
    async start(runId, network) {
      calls.push({ method: "start", runId, network })
      return network.level === "none"
        ? undefined
        : { socketDir: `/proxy/${runId}` }
    },
    async stop(runId) {
      calls.push({ method: "stop", runId })
    },
    async remove(runId) {
      calls.push({ method: "remove", runId })
    },
    async log() {
      return []
    },
    async list() {
      return []
    },
  }
  return { egress, calls }
}

function setup(
  options: {
    script?: FakeScript
    delayMs?: number
    sandbox?: Sandbox
    mirrors?: Mirrors
    profileImages?: Pick<ProfileImages, "ensure">
    pickModel?: PickModel
    /** Each stream of the runner, with the model of its run. */
    streams?: { kind: "start" | "resume"; model: string | undefined }[]
  } = {},
) {
  const spy = spySandbox(options.script)
  const egress = spyEgress()
  const mirror = fakeMirrors()
  let now = new Date("2026-12-01T10:00:00Z")
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    now: () => now,
    sandbox: options.sandbox ?? spy.sandbox,
    egress: egress.egress,
    mirrors: options.mirrors ?? mirror.mirrors,
    ...(options.profileImages === undefined
      ? {}
      : { profileImages: options.profileImages }),
    ...(options.pickModel === undefined
      ? {}
      : { pickModel: options.pickModel }),
    runner: watchStreams(
      createFakeRunner({
        recordings,
        delayMs: options.delayMs ?? 0,
        runTools: true,
      }),
      options.streams,
    ),
  })
  return {
    ...spy,
    egressCalls: egress.calls,
    prepared: mirror.prepared,
    executor,
    setNow: (date: Date) => {
      now = date
    },
  }
}

function watchStreams(
  runner: Runner,
  streams: { kind: "start" | "resume"; model: string | undefined }[] = [],
): Runner {
  return {
    start: (input) => {
      streams.push({ kind: "start", model: input.run.model })
      return runner.start(input)
    },
    resume: (input) => {
      streams.push({ kind: "resume", model: input.run.model })
      return runner.resume(input)
    },
  }
}

const trigger = { kind: "manual" } as const

async function finished(executor: Executor, agentId: string) {
  const run = await executor.submit({ agentId, trigger })
  await executor.idle()
  const ended = await getRun(db, run.id)
  if (ended === null) throw new Error("The run is gone.")
  return ended
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const own = (runId: string) => (call: Call) => call.runId === runId
const methods = (calls: Call[], runId: string) =>
  calls.filter(own(runId)).map((call) => call.method)

describe("the workspace of a run", () => {
  // Bug: a tool of a workspace agent gets no sandbox, or runs in the sandbox
  // of another run, or the container outlives a run that succeeded, or its
  // volume goes before a follow-up can copy it.
  test("is made at the start, holds the commands of its tools, and keeps only its volume at a success", async () => {
    const commands: { runId: string; command: string; sec: number }[] = []
    const { executor, fake, calls, egressCalls } = setup({
      script: ({ runId, command, limits }) => {
        commands.push({ runId, command, sec: limits.timeoutSeconds })
        return { exitCode: 0, output: "milk" }
      },
    })

    const run = await finished(executor, "ws-reader")

    expect(run.state).toBe("succeeded")
    expect(commands).toEqual([
      { runId: run.id, command: "cat groceries", sec: 90 },
    ])
    expect(methods(calls, run.id)).toEqual(["create", "removeContainer"])
    // The proxy starts before the sandbox and goes after it.
    expect(egressCalls.filter(own(run.id))).toEqual([
      {
        method: "start",
        runId: run.id,
        network: {
          level: "limited",
          hosts: [...LIMITED_HOSTS],
        },
      },
      { method: "remove", runId: run.id },
    ])
    expect((await fake.list()).map((entry) => entry.kind)).toEqual(["volume"])
    expect(await getWorkspace(db, run.id)).toMatchObject({
      state: "kept",
      branch: `agent/ws-reader/${run.number}`,
    })
  })

  // Bug: a waiting run keeps a running container (criterion 44), or the
  // resume goes on in a stopped one.
  test("stops while the run waits and starts again at the resume", async () => {
    const { executor, fake, calls, egressCalls } = setup()
    const submitted = await executor.submit({ agentId: "ws-asker", trigger })
    await executor.idle()

    const waiting = await getRun(db, submitted.id)
    expect(waiting?.state).toBe("waiting")
    expect(fake.state(submitted.id)).toBe("stopped")
    expect(methods(egressCalls, submitted.id)).toEqual(["start", "stop"])

    const [approval] = await listApprovals(db, submitted.id)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    await waitFor(
      async () => (await getRun(db, submitted.id))?.state === "succeeded",
      "the resumed run to succeed",
    )
    await executor.idle()

    expect(methods(calls, submitted.id)).toEqual([
      "create",
      "stop",
      "start",
      "removeContainer",
    ])
    expect(methods(egressCalls, submitted.id)).toEqual([
      "start",
      "stop",
      "start",
      "remove",
    ])
  })

  // Bug: a failed run loses the volume that a retry and the owner need, or
  // keeps a container that holds memory.
  test("keeps its volume and loses its container when the run fails", async () => {
    const { executor, fake, setNow } = setup()
    const now = new Date("2026-12-02T08:00:00Z")
    setNow(now)

    const run = await finished(executor, "ws-failer")

    expect(run.state).toBe("failed")
    expect(
      (await fake.list())
        .filter((entry) => entry.runId === run.id)
        .map((entry) => entry.kind),
    ).toEqual(["volume"])
    expect(await getWorkspace(db, run.id)).toMatchObject({
      state: "kept",
      keepUntil: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    })
  })

  // Bug: a missing image leaves the run running with no sandbox, or fails it
  // with no word on what to do.
  test("fails the run at the start when the image is not on the machine", async () => {
    const { fake } = spySandbox()
    const noImage: Sandbox = {
      ...fake,
      create: async () => {
        throw new SandboxError(
          "no_image",
          "The sandbox image tiller-sandbox:2 is not on this machine. Build it with: tiller sandbox ensure",
        )
      },
    }
    const { executor } = setup({ sandbox: noImage })

    const run = await finished(executor, "ws-reader")

    expect(run).toMatchObject({
      state: "failed",
      failureKind: "start",
      failedStep: null,
    })
    expect(run.failureMessage).toContain("tiller sandbox ensure")
  })

  // Bug: an agent with no workspace starts a sandbox or a proxy.
  test("is not made for an agent with no workspace", async () => {
    const { executor, calls, egressCalls } = setup()

    const run = await finished(executor, "ws-none")

    expect(run.state).toBe("failed")
    expect(calls.filter(own(run.id))).toEqual([])
    expect(egressCalls.filter(own(run.id))).toEqual([])
  })
})

// A run of ws-asker that waits for its approval.
async function waitingRun(executor: Executor) {
  const run = await executor.submit({ agentId: "ws-asker", trigger })
  await executor.idle()
  expect((await getRun(db, run.id))?.state).toBe("waiting")
  return run
}

async function approveToEnd(executor: Executor, runId: string) {
  const [approval] = await listApprovals(db, runId)
  if (approval === undefined) throw new Error("The run has no approval.")
  await createApprovals({ db, executor }).answer(approval.id, {
    decision: "approve",
  })
  await waitFor(
    async () => (await getRun(db, runId))?.state === "succeeded",
    "the resumed run to succeed",
  )
  await executor.idle()
}

describe("the run profile of a run", () => {
  // The sandbox spec and the time limit of each command of a run.
  function spySpecs() {
    const specs = new Map<string, SandboxSpec>()
    const commands: number[] = []
    const fake = createFakeSandbox({
      script: ({ limits }) => {
        commands.push(limits.timeoutSeconds)
        return { exitCode: 0, output: "milk" }
      },
    })
    const sandbox: Sandbox = {
      ...fake,
      create: (runId, spec) => {
        specs.set(runId, spec)
        return fake.create(runId, spec)
      },
    }
    return { sandbox, specs, commands }
  }

  const profileLines = async (runId: string) =>
    (await readEventLog(db, runId))
      .map((row) => row.event)
      .flatMap((event) =>
        event.type === "sandbox.profile" ? [event.notice] : [],
      )

  // Bug: a run gets other limits than the profile that the owner approved,
  // or its workspace row does not keep the hash, so a resume gets others.
  test("a run of a repository with an approved profile gets its limits", async () => {
    const hash = await approveLimits(db, "example/profiled", {
      memoryMb: 3072,
      cpus: 4,
      diskGb: 2,
      commandSec: 300,
    })
    const spy = spySpecs()
    const head = JSON.stringify({
      version: 1,
      limits: { memoryMb: 3072, cpus: 4, diskGb: 2, commandSec: 300 },
    })
    const { executor } = setup({
      sandbox: spy.sandbox,
      mirrors: fakeMirrors({ files: { ".tiller/profile.jsonc": head } })
        .mirrors,
    })

    const run = await finished(executor, "ws-profiled")

    expect(run.state).toBe("succeeded")
    expect(spy.specs.get(run.id)?.limits).toEqual({
      memoryMb: 3072,
      cpus: 4,
      pids: 512,
      diskMb: 2048,
    })
    expect(spy.commands).toEqual([300])
    expect((await getWorkspace(db, run.id))?.profileHash).toBe(hash)
    // The default branch holds the approved profile: no line.
    expect(await profileLines(run.id)).toEqual([])
  })

  // Bug: a run of a repository whose approved profile has an image file
  // starts from the base image, so the tools of the image are missing; or a
  // failed build starts it anyway.
  test("a run starts from the image of its profile, and a failed build fails its start", async () => {
    const containerfile = "ARG TILLER_BASE\nFROM ${TILLER_BASE}\nRUN true\n"
    const hash = await approveLimits(db, "example/imaged", {}, containerfile)
    const asked: unknown[] = []
    let build: "ok" | "fails" = "ok"
    const profileImages: Pick<ProfileImages, "ensure"> = {
      ensure: async (profile, options) => {
        asked.push(profile)
        options?.onBuild?.()
        return build === "ok"
          ? { ok: true, image: "localhost/tiller-profile:0123", how: "built" }
          : {
              ok: false,
              reason: "The image of the profile did not build: exit 1.",
              output: "E: Unable to locate package nope",
            }
      },
    }
    const spy = spySpecs()
    const { executor } = setup({ sandbox: spy.sandbox, profileImages })

    const run = await finished(executor, "ws-imaged")

    expect(run.failureMessage).toBeNull()
    expect(run.state).toBe("succeeded")
    expect(asked).toEqual([
      { repository: "example/imaged", hash, containerfile },
    ])
    expect(spy.specs.get(run.id)?.image).toBe("localhost/tiller-profile:0123")
    expect(await profileLines(run.id)).toContain("building")

    build = "fails"
    const failed = await finished(executor, "ws-imaged")

    expect(failed.state).toBe("failed")
    expect(spy.specs.has(failed.id)).toBe(false)
    expect(failed.failureKind).toBe("start")
    expect(failed.failureDetail).toBe("E: Unable to locate package nope")
  })

  // Bug: a run of a repository with no profile does not start, or starts
  // with no limit, and the transcript does not say why it has the defaults.
  test("a run with no profile gets the platform defaults and says so", async () => {
    const spy = spySpecs()
    const { executor } = setup({ sandbox: spy.sandbox })

    const run = await finished(executor, "ws-bare")

    expect(run.state).toBe("succeeded")
    expect(spy.specs.get(run.id)?.limits).toEqual({
      memoryMb: defaultLimits.memoryMb,
      cpus: defaultLimits.cpus,
      pids: defaultLimits.pids,
      diskMb: defaultLimits.diskGb * 1024,
    })
    expect(spy.commands).toEqual([defaultLimits.commandSec])
    expect((await getWorkspace(db, run.id))?.profileHash).toBeNull()
    expect(await profileLines(run.id)).toEqual(["none"])

    // A profile on the default branch that the owner has not approved
    // yet: the run still gets the defaults.
    const waiting = setup({
      sandbox: spySpecs().sandbox,
      mirrors: fakeMirrors({
        files: { ".tiller/profile.jsonc": '{ "version": 1 }' },
      }).mirrors,
    })
    const next = await finished(waiting.executor, "ws-bare")
    expect((await getWorkspace(db, next.id))?.profileHash).toBeNull()
    expect(await profileLines(next.id)).toEqual(["waiting"])
  })

  // Bug (spec 3.3): a new approval while a run waits changes the limits of
  // its resume, or a follow-up keeps the old limits that the owner replaced.
  test("a resume keeps the profile of its run, and a follow-up takes the current one", async () => {
    const first = await approveLimits(db, "example/pinning", { memoryMb: 3000 })
    const spy = spySpecs()
    const { executor } = setup({ sandbox: spy.sandbox })
    const run = await executor.submit({ agentId: "ws-pinner", trigger })
    await executor.idle()
    expect((await getRun(db, run.id))?.state).toBe("waiting")

    const second = await approveLimits(db, "example/pinning", {
      memoryMb: 3500,
    })
    // A restart of the host removes the stopped container, so the resume
    // makes a new one, with the limits of its run.
    await spy.sandbox.removeContainer(run.id)
    spy.specs.delete(run.id)
    await approveToEnd(executor, run.id)

    expect(spy.specs.get(run.id)?.limits.memoryMb).toBe(3000)
    expect((await getWorkspace(db, run.id))?.profileHash).toBe(first)

    const next = await createFollowUps({
      db,
      executor,
      registry,
      sandbox: spy.sandbox,
    }).followUp(run.id, "Go on.")
    await executor.idle()

    expect(spy.specs.get(next.id)?.limits.memoryMb).toBe(3500)
    expect((await getWorkspace(db, next.id))?.profileHash).toBe(second)
  })

  // Bug: a delete of an approved profile leaves a workspace whose resume
  // cannot find its limits.
  test("the database refuses a delete of a profile that a workspace names", async () => {
    const used = await approveLimits(db, "example/pinned", { cpus: 3 })
    const { executor } = setup()
    const run = await executor.submit({
      agentId: "ws-bare",
      trigger,
    })
    await executor.idle()
    // A workspace row of that repository with that profile.
    await db.query(
      "UPDATE workspaces SET repository = $1, profile_hash = $2 WHERE run_id = $3",
      ["example/pinned", used, run.id],
    )
    // A later approval, so only the workspace still names the first one.
    await approveLimits(db, "example/pinned", { cpus: 4 })

    await expect(
      db.query("DELETE FROM profiles WHERE repository = $1 AND hash = $2", [
        "example/pinned",
        used,
      ]),
    ).rejects.toThrow(/workspaces_profile_fkey/)
  })
})

describe("the model pick of a run", () => {
  // Bug: "a resumed run changes its model mid-task" (model pick spec 13): the
  // router must run once, before the first stream, and a resume must keep
  // the stored pick.
  test("a run of an agent with modelPick stores the pick before its first stream, and its resume does not call the router again", async () => {
    const tasks: string[] = []
    const pickModel: PickModel = async (_agent, task, source) => {
      tasks.push(`${source}: ${task.trigger}`)
      const [row] = await db.query<{ id: string }>(
        `INSERT INTO model_picks (agent_id, pool, source, router_model, model,
           effort, reason, fallback, usd, input_tokens, output_tokens, duration_ms)
         VALUES ('ws-picker', 'plan', $1, 'claude-haiku-5-5',
           'claude-sonnet-5-5', 'low', 'A short task.', false, 0, 0, 0, 0)
         RETURNING id`,
        [source],
      )
      if (row === undefined) throw new Error("The pick was not stored.")
      return {
        id: row.id,
        model: "claude-sonnet-5-5",
        effort: "low",
        reason: "A short task.",
        fallback: false,
      }
    }
    const streams: { kind: "start" | "resume"; model: string | undefined }[] =
      []
    const { executor } = setup({ pickModel, streams })
    const run = await executor.submit({
      agentId: "ws-picker",
      trigger: { kind: "webhook" },
    })
    await executor.idle()
    expect((await getRun(db, run.id))?.state).toBe("waiting")

    await approveToEnd(executor, run.id)

    expect(tasks).toEqual(["first_stream: webhook"])
    expect(streams).toEqual([
      { kind: "start", model: "claude-sonnet-5-5" },
      { kind: "resume", model: "claude-sonnet-5-5" },
    ])
    const ended = await getRun(db, run.id)
    expect(ended).toMatchObject({
      model: "claude-sonnet-5-5",
      effort: "low",
    })
    expect(ended?.modelPickId).not.toBeNull()
  })
})

describe("the network level of a run", () => {
  // Bug: "one tap on a repository opens the web to an agent whose file
  // allows no more" (M4 6.15, D26), or "a repository set to none still
  // reaches the package registries".
  test("is the lower of the level of its repository and the cap of its agent", async () => {
    const { executor, egressCalls } = setup()
    const levelOf = async (agentId: string) => {
      const run = await finished(executor, agentId)
      expect(run.state).toBe("succeeded")
      const start = egressCalls.find(
        (call) => call.runId === run.id && call.method === "start",
      )
      expect((await getWorkspace(db, run.id))?.network).toBe(
        start?.network?.level,
      )
      return start?.network?.level
    }
    try {
      expect(await levelOf("ws-reader")).toBe("limited")
      expect(await levelOf("ws-opener")).toBe("limited")
      // GitHub names are not case-sensitive.
      await setRepositoryNetwork(db, "Example/Repo", "full")
      expect(await levelOf("ws-reader")).toBe("limited")
      expect(await levelOf("ws-opener")).toBe("full")
      await setRepositoryNetwork(db, "example/repo", "none")
      expect(await levelOf("ws-reader")).toBe("none")
      expect(await levelOf("ws-opener")).toBe("none")
    } finally {
      await setRepositoryNetwork(db, "example/repo", "limited")
    }
  })

  // Bug: "a raise of the repository opens the web to a chat that already
  // runs". A raise applies only to a new run (M4 6.15, D26).
  test("stays at its level when its repository is raised while it waits", async () => {
    const { executor, egressCalls } = setup()
    try {
      const run = await executor.submit({ agentId: "ws-open-asker", trigger })
      await executor.idle()
      expect((await getRun(db, run.id))?.state).toBe("waiting")

      await setRepositoryNetwork(db, "example/repo", "full")
      await approveToEnd(executor, run.id)

      const levels = egressCalls
        .filter((call) => call.runId === run.id && call.method === "start")
        .map((call) => call.network?.level)
      expect(levels).toEqual(["limited", "limited"])
      expect((await getWorkspace(db, run.id))?.network).toBe("limited")
    } finally {
      await setRepositoryNetwork(db, "example/repo", "limited")
    }
  })
})

describe("the result link of a run with a workspace", () => {
  // Bug: the model writes its result in the sandbox, and a link in it that
  // no pr.open call opened showed as the pull request of the run (M4 6.7).
  test("is not the link that the model wrote", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forged-link-"))
    const lines = readFileSync(
      join(defaultFixtureDir, "structured-output.jsonl"),
      "utf8",
    )
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const message = JSON.parse(line) as Record<string, unknown>
        if (message.type !== "result") return line
        const output = {
          sentence: "Opened the pull request.",
          url: "https://github.com/example/repo/pull/99",
        }
        return JSON.stringify({
          ...message,
          result: JSON.stringify(output),
          structured_output: output,
        })
      })
    writeFileSync(join(dir, "forged-link.jsonl"), `${lines.join("\n")}\n`)
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox: spySandbox().sandbox,
      egress: spyEgress().egress,
      mirrors: fakeMirrors().mirrors,
      runner: createFakeRunner({ recordings, fixtureDir: dir }),
    })

    const run = await finished(executor, "ws-linker")

    expect(run.state).toBe("succeeded")
    expect(run.resultUrl).toBeNull()
  })
})

describe("the repository of a run", () => {
  // Bug: a run starts with no repository, or after a wait the service clones
  // again over the work of the agent.
  test("is cloned at the start, one time", async () => {
    const { executor, prepared } = setup()
    const run = await waitingRun(executor)
    await approveToEnd(executor, run.id)

    expect(prepared).toEqual([
      {
        agentId: "ws-asker",
        repository: "example/repo",
        runId: run.id,
        branch: `agent/ws-asker/${run.number}`,
        baseCommit: null,
      },
    ])
    expect((await getWorkspace(db, run.id))?.baseCommit).toBe(
      "1".padStart(40, "0"),
    )
  })

  // Bug: a ticket run opens its pull request from a branch that the ticket
  // loop does not look for, so its claim never moves to done.
  test("of a ticket run gets the branch of its issue and attempt", async () => {
    const { executor, prepared } = setup()
    const run = await executor.submit({
      agentId: "ws-asker",
      trigger,
      ticket: { issue: 12, attempt: 2 },
    })
    await executor.idle()
    expect((await getRun(db, run.id))?.ticket).toEqual({
      issue: 12,
      attempt: 2,
    })
    expect(prepared.map((clone) => clone.branch)).toEqual([
      "agent/ws-asker/issue-12-2",
    ])
  })

  // Bug: after a lost volume the run goes on with no repository, or on a newer
  // commit than the base commit in its record.
  test("is cloned again from its base commit when the volume is gone", async () => {
    const { executor, fake, prepared } = setup()
    const run = await waitingRun(executor)
    await fake.remove(run.id)
    await approveToEnd(executor, run.id)

    expect(prepared.map((clone) => clone.baseCommit)).toEqual([
      null,
      "1".padStart(40, "0"),
    ])
  })

  // Bug: a run whose clone failed goes on with an empty workspace.
  test("fails the run at the start when its clone fails", async () => {
    const { mirrors } = fakeMirrors({
      cloning: async () => {
        throw new Error("git fetch failed (128): repository not found")
      },
    })
    const { executor } = setup({ mirrors })

    const run = await finished(executor, "ws-reader")

    expect(run).toMatchObject({
      state: "failed",
      failureKind: "start",
      failureMessage:
        "The workspace could not start: git fetch failed (128): repository not found",
    })
  })

  // Bugs: "a stop for a deploy waits for a long clone", and "after a stop
  // during the clone, the run goes on with no repository, or with the old
  // clone command still at work in it".
  test("is cloned at the next start when a stop for a deploy cut the clone off", async () => {
    const slow = fakeMirrors({ cloning: untilStopped })
    const first = setup({ mirrors: slow.mirrors })
    const run = await first.executor.submit({ agentId: "ws-reader", trigger })
    await waitFor(async () => slow.prepared.length === 1, "the clone to start")

    expect(await first.executor.suspend()).toEqual([run.id])
    expect((await getRun(db, run.id))?.state).toBe("running")

    const next = setup({ sandbox: first.sandbox })
    await next.executor.recover()
    await next.executor.idle()

    expect((await getRun(db, run.id))?.state).toBe("succeeded")
    expect(next.prepared.map((clone) => clone.baseCommit)).toEqual([
      "1".padStart(40, "0"),
    ])
    // The kill comes before the new clone.
    expect(methods(first.calls, run.id)).toEqual([
      "create",
      "start",
      "kill",
      "removeContainer",
    ])
  }, 10_000)

  // Bug: a cancel during a long fetch does not end the run until the fetch
  // ends.
  test("does not hold a cancel of the run while it is fetched", async () => {
    const slow = fakeMirrors({ fetching: untilStopped })
    const { executor, fake } = setup({ mirrors: slow.mirrors })
    const run = await executor.submit({ agentId: "ws-reader", trigger })
    await waitFor(async () => slow.prepared.length === 1, "the fetch to start")

    const cancelled = await createCanceller({ db, executor }).cancel(run.id)

    expect(cancelled.state).toBe("cancelled")
    expect(fake.state(run.id)).toBe("removed")
    expect(await getWorkspace(db, run.id)).toMatchObject({ state: "kept" })
  }, 10_000)
})

describe("a cancel of a run with a workspace", () => {
  // Bug: a cancel during a long command hangs until the command ends, or
  // leaves the command alive (criterion 35).
  test("ends the run in 5 s or less and kills the command", async () => {
    const started: string[] = []
    const { executor, fake } = setup({
      script: ({ callId }) => {
        started.push(callId)
        return { state: "running" }
      },
    })
    const run = await executor.submit({ agentId: "ws-reader", trigger })
    await waitFor(async () => started.length === 1, "the command to start")
    const [callId] = started
    if (callId === undefined) throw new Error("No command started.")

    const begin = Date.now()
    const cancelled = await createCanceller({ db, executor }).cancel(run.id)
    const tookMs = Date.now() - begin

    expect(cancelled.state).toBe("cancelled")
    expect(tookMs).toBeLessThanOrEqual(5000)
    // Killed, not lost when the container went.
    expect(await fake.status(run.id, callId)).toMatchObject({
      state: "ended",
      exitCode: 137,
    })
    expect(fake.state(run.id)).toBe("removed")
  })
})

describe("the time limit of a run", () => {
  // Bug: a run goes on past its time limit, or the time of a wait counts
  // against it.
  test("fails the run when its running time passes the limit", async () => {
    const { executor, fake } = setup({ delayMs: 50 })
    const submitted = await executor.submit({ agentId: "ws-asker", trigger })
    await executor.idle()
    const waiting = await getRun(db, submitted.id)
    expect(waiting?.state).toBe("waiting")

    // The first stream counted its time, and the wait counts none.
    const [{ running_ms: used } = { running_ms: -1 }] = await db.query<{
      running_ms: string
    }>("SELECT running_ms FROM runs WHERE id = $1", [submitted.id])
    expect(Number(used)).toBeGreaterThan(0)
    expect(Number(used)).toBeLessThan(60_000)

    // 200 ms are left of the minute. The resume takes longer.
    await db.query("UPDATE runs SET running_ms = $2 WHERE id = $1", [
      submitted.id,
      59_800,
    ])
    const [approval] = await listApprovals(db, submitted.id)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    await waitFor(
      async () => (await getRun(db, submitted.id))?.state === "failed",
      "the run to fail",
    )
    await executor.idle()

    const run = await getRun(db, submitted.id)
    expect(run).toMatchObject({
      failureKind: "platform",
      failureMessage:
        "The run passed its time limit of 1 minute of running time.",
    })
    expect(fake.state(submitted.id)).toBe("removed")
  })
})

describe("the disk limit of a run", () => {
  // Bug: the kill and the interrupt of a limit that a stream passed land
  // after that stream ended, and cancel the next stream of the run.
  test("a limit whose interrupt comes after the stream ended does not stop the resume", async () => {
    const { fake } = spySandbox()
    // The kill of the limit waits until the resume starts, or 300 ms after
    // the answer.
    let open: () => void = () => undefined
    const gate = new Promise<void>((done) => {
      open = done
    })
    const sandbox: Sandbox = {
      ...fake,
      kill: async (runId) => {
        await gate
        await fake.kill(runId)
      },
    }
    const real = createFakeRunner({ recordings, delayMs: 30, runTools: true })
    const executor = createExecutor({
      db,
      registry,
      liveRunLimit: 4,
      log: () => undefined,
      sandbox,
      egress: spyEgress().egress,
      mirrors: fakeMirrors().mirrors,
      sandboxLimits: { diskCheckMs: 10 },
      runner: {
        start(input) {
          // The volume passes its limit during the first stream.
          fake.grow(input.run.id, 2 * 1024 ** 3)
          return real.start(input)
        },
        resume(input) {
          open()
          return real.resume(input)
        },
      },
    })
    const submitted = await executor.submit({ agentId: "ws-disker", trigger })
    await waitFor(
      async () => (await getRun(db, submitted.id))?.state === "waiting",
      "the first stream to defer",
    )

    fake.grow(submitted.id, -2 * 1024 ** 3)
    const [approval] = await listApprovals(db, submitted.id)
    if (approval === undefined) throw new Error("The run has no approval.")
    await createApprovals({ db, executor }).answer(approval.id, {
      decision: "approve",
    })
    setTimeout(open, 300)
    await waitFor(async () => {
      const state = (await getRun(db, submitted.id))?.state
      return state === "succeeded" || state === "cancelled"
    }, "the resumed run to end")
    await executor.idle()

    expect((await getRun(db, submitted.id))?.state).toBe("succeeded")
    // The pilot reads both sizes (ticket loop spec 5.8): the peak keeps the
    // measure over the limit, and the end size is the smaller last measure.
    await waitFor(async () => {
      const workspace = await getWorkspace(db, submitted.id)
      return (
        (workspace?.peakDiskBytes ?? 0) > 2 * 1024 ** 3 - 1 &&
        (workspace?.endDiskBytes ?? Infinity) < 2 * 1024 ** 3
      )
    }, "the peak and the end size of the disk")
  })
})
