// The follow-up of a run (interactive session 5.2): the route, the lock of
// the chain, the source lease and the checkpoint, through the executor with
// the fake sandbox and the fake runner. The source is a run of an agent with
// a workspace. A new volume gets a file that names its run, so a test can
// tell a copy from a new volume.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import { listChain } from "../db/chains"
import { beginToolCall } from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, getRun, readEventsAfter, type RunRecord } from "../db/runs"
import { getWorkspace, markWorkspaceRemoved } from "../db/workspaces"
import { engineRoutes } from "../http/engine-routes"
import { startServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import {
  createFakeSandbox,
  type Egress,
  type FakeSandbox,
  type Sandbox,
} from "../sandbox"
import { sweep, type SweeperDeps } from "../sandbox/sweeper"
import { ChatRefusedError, createFollowUps } from "./follow-up"
import { createRetrier } from "./retry"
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
import { failOn, readNote } from "@/tests/fixtures/agents/failing-tool/agent"
import { fakeMirrors } from "@/tests/support/mirrors"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { PlatformEvent } from "@jrnxf/tiller/chat/protocol"

import type { ApiError } from "../http/api-types"
import type { Registry } from "../registry"
import type { Mirrors } from "../repo/mirror"
import type {
  ResumeRunInput,
  RunHandle,
  RunOutcome,
  Runner,
} from "../runtime/runner"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

// The agent of failing-tool with a workspace. Its start plays notes-plan,
// and a fork plays echo-read. Both read the note of failOn.
const chatAgent = defineAgent({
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
    models: ["claude-sonnet-5-5"],
  },
})

// The repository that the agent names now. A test changes it, or drops it.
let repository: string | undefined = "example/repo"
const current = (id: string): Agent | undefined =>
  id !== chatAgent.id || chatAgent.workspace === undefined
    ? undefined
    : { ...chatAgent, workspace: { ...chatAgent.workspace, repository } }
const registry: Registry = {
  list: () => [chatAgent],
  agents: () => [chatAgent],
  get: current,
  getAgent: current,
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
  api = fetchAs(await signIn(db))
  await approveLimits(db, "example/repo", { diskGb: 1 })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

beforeEach(() => {
  failOn.note = null
  repository = "example/repo"
})

const work = "repo/work.txt"
const text = (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : new TextDecoder().decode(bytes)

/** The sandbox state that two starts of the service share. */
type World = {
  fake: FakeSandbox
  /** The work file of each run at the start of its container. */
  seen: Map<string, string | undefined>
  copies: { from: string; to: string }[]
  /** The runs whose volume `remove` took. */
  removed: string[]
  /** The runs that a pass of `mirror.forget` asks about. */
  refs: string[]
  /** What the sweeper kept of `refs` at each pass of `mirror.forget`. */
  keptRefs: string[][]
}

function newWorld(): World {
  return {
    fake: createFakeSandbox(),
    seen: new Map(),
    copies: [],
    removed: [],
    refs: [],
    keptRefs: [],
  }
}

type ChatOptions = {
  world?: World
  /** Runs before each copy of a volume, as a sweep at that time would. */
  beforeCopy?: () => Promise<void>
  /** The first copy fails, as a full disk would make it. */
  failFirstCopy?: boolean
  /** Each fork stops after this event until the stop for a deploy. */
  stallAfter?: "run.start" | "step.start"
  /** The skills of the repository at every commit. */
  skills?: string[]
}

// One start of the service: the executor, the follow-up route and the retry
// route on one sandbox.
function chatSetup(options: ChatOptions = {}) {
  const world = options.world ?? newWorld()
  const { fake } = world
  let copyFails = options.failFirstCopy === true
  const egress: Egress = {
    async start(_runId, network) {
      return network.level === "none" ? undefined : { socketDir: "/proxy" }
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
      world.seen.set(runId, text(await fake.readFile(runId, work)))
    },
    async copyVolume(from, to, image) {
      world.copies.push({ from, to })
      await options.beforeCopy?.()
      if (copyFails) {
        copyFails = false
        throw new Error("No space left on device.")
      }
      await fake.copyVolume(from, to, image)
    },
    async remove(runId) {
      world.removed.push(runId)
      await fake.remove(runId)
    },
  }
  // The executor and the sweeper share the mirrors, as in the service.
  const mirrors: Mirrors = {
    ...fakeMirrors({ skills: options.skills ?? [] }).mirrors,
    async forget(keep) {
      world.keptRefs.push([...(await keep(world.refs))])
      return 0
    },
  }
  const resumes: ResumeRunInput[] = []
  const fakeRunner = createFakeRunner({
    recordings: { start: "notes-plan", resumes: ["echo-read"] },
    runTools: true,
  })
  const { stallAfter } = options
  const runner: Runner = {
    start: (input) => fakeRunner.start(input),
    resume(input) {
      resumes.push(input)
      return stallAfter === undefined
        ? fakeRunner.resume(input)
        : stalled(input, stallAfter)
    },
  }
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    sandbox,
    egress,
    mirrors,
    runner,
  })
  const sweepNow = (extra: Partial<SweeperDeps> = {}) =>
    sweep({
      db,
      sandbox,
      egress,
      mirrors,
      keepDays: 7,
      hasWorkspaceAgent: () => true,
      log: () => undefined,
      ...extra,
    })
  return {
    ...world,
    world,
    sandbox,
    executor,
    resumes,
    sweepNow,
    followUps: createFollowUps({ db, executor, registry, sandbox }),
    retrier: createRetrier({ db, executor, registry, sandbox }),
  }
}

// A fork whose stream stops after `at` until the stop for a deploy
// interrupts it, as a stop of the service in the first turn leaves it.
function stalled(
  input: ResumeRunInput,
  at: "run.start" | "step.start",
): RunHandle {
  const sessionId = crypto.randomUUID()
  const { nextStep } = input.mapperState
  let seq = input.mapperState.nextSeq
  const events: PlatformEvent[] = [
    {
      type: "run.start",
      model: "claude-haiku-5-5",
      tools: [],
      sessionId,
      resumed: true,
      seq: seq++,
    },
  ]
  if (at === "step.start") {
    events.push({
      type: "step.start",
      step: nextStep,
      kind: "text",
      seq: seq++,
    })
  }
  let stop = () => {}
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })
  const outcome: RunOutcome = {
    status: "interrupted",
    result: null,
    sessionId,
    mapperState: {
      ...input.mapperState,
      nextSeq: seq,
      nextStep: at === "step.start" ? nextStep + 1 : nextStep,
    },
    undeliveredSteers: [],
  }
  return {
    events: (async function* () {
      yield* events
      await stopped
    })(),
    outcome: stopped.then(() => outcome),
    steer: () => ({ id: "steer" }),
    removeSteer: async () => "not_found",
    interrupt: async () => stop(),
  }
}

async function mustGet(runId: string): Promise<RunRecord> {
  const run = await getRun(db, runId)
  if (run === null) throw new Error(`No run ${runId}.`)
  return run
}

/** A run of the chat agent to its end. A note makes it fail at step 4. */
async function endedRun(
  executor: Executor,
  failingNote: string | null = null,
): Promise<RunRecord> {
  failOn.note = failingNote
  const run = await executor.submit({
    agentId: chatAgent.id,
    trigger: { kind: "manual" },
    input: "for the week",
  })
  await executor.idle()
  failOn.note = null
  const ended = await mustGet(run.id)
  expect(ended.state).toBe(failingNote === null ? "succeeded" : "failed")
  return ended
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const chainOf = async (run: RunRecord) =>
  (await listChain(db, run.chain)).map((entry) => entry.id)

describe("a follow-up", () => {
  // Bug: a message after the pull request starts in an empty workspace, and
  // the agent forgets its work.
  test("of a succeeded run copies its volume, forks its session and sends the text of the owner as the first message", async () => {
    const chat = chatSetup()
    const source = await endedRun(chat.executor)
    const sourceRow = await getWorkspace(db, source.id)
    expect(sourceRow?.state).toBe("kept")

    const queued = await chat.followUps.followUp(
      source.id,
      "  Add a test for the plan.  ",
    )
    expect(queued).toMatchObject({
      trigger: { kind: "followup", detail: null },
      input: "Add a test for the plan.",
      continues: source.id,
      chain: source.id,
    })
    await chat.executor.idle()

    const run = await mustGet(queued.id)
    expect(run.state).toBe("succeeded")
    expect(chat.copies).toEqual([{ from: source.id, to: run.id }])
    expect(chat.seen.get(run.id)).toBe(`made by ${source.id}`)
    expect(chat.resumes).toHaveLength(1)
    expect(chat.resumes[0]).toMatchObject({
      sessionId: source.sessionId,
      forkSession: true,
      prompt: "Add a test for the plan.",
      interactive: true,
    })
    expect(run.sessionId).not.toBe(source.sessionId)
    // The chat keeps one branch, one base commit and one repository.
    expect(await getWorkspace(db, run.id)).toMatchObject({
      state: "kept",
      branch: sourceRow?.branch,
      baseCommit: sourceRow?.baseCommit,
      repository: "example/repo",
    })
    // Past its checkpoint, the follow-up holds the only volume of the chat.
    expect(await getWorkspace(db, source.id)).toMatchObject({
      state: "removed",
      removedReason: "follow_up",
      heldBy: null,
    })
    expect(chat.removed).toEqual([source.id])
    // A message to the older run goes to the newest run, as the chat goes
    // on there. Bug: it said that the chat cannot go on.
    const older = await chat.followUps
      .followUp(source.id, "Go on.")
      .catch((error: unknown) => error)
    expect(older).toBeInstanceOf(ChatRefusedError)
    expect((older as ChatRefusedError).code).toBe("not_newest")
    await chat.executor.close()
  })

  // Bug: the open page of the source run showed the sandbox as kept after the
  // follow-up took its volume, until a reload.
  test("tells the page of its source when it takes the volume of the source", async () => {
    const chat = chatSetup()
    const source = await endedRun(chat.executor)
    const heard: string[] = []
    const stop = chat.executor.subscribeAll((notice) => {
      if (notice.type === "workspace") heard.push(notice.runId)
    })

    const queued = await chat.followUps.followUp(source.id, "Go on.")
    await chat.executor.idle()
    await waitFor(
      async () => heard.includes(source.id),
      "the workspace notice of the source",
    )

    expect((await getWorkspace(db, source.id))?.removedReason).toBe("follow_up")
    expect(heard).toContain(queued.id)
    stop()
    await chat.executor.close()
  })

  // Bug: the owner drops the fixed repository of the agent. A chat from
  // before migration 0051 has its repository only in its workspace row, so
  // its follow-up was refused for no repository.
  test("of a chat from before the run repository keeps the repository of its workspace row", async () => {
    const chat = chatSetup()
    const source = await endedRun(chat.executor)
    await db.query("UPDATE runs SET repository = NULL WHERE id = $1", [
      source.id,
    ])
    repository = undefined

    const queued = await chat.followUps.followUp(source.id, "Go on.")
    await chat.executor.idle()

    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(await getWorkspace(db, queued.id)).toMatchObject({
      repository: "example/repo",
    })
    await chat.executor.close()
  })

  // Bug: a follow-up "/clear" wipes the session of the chat (spec 5.4).
  test("sends a built-in command as text, stores that text, and sends a skill of the repository as a call", async () => {
    const chat = chatSetup({ skills: ["marker"] })
    const source = await endedRun(chat.executor)

    const clear = await chat.followUps.followUp(source.id, "/clear")
    await chat.executor.idle()
    const marker = await chat.followUps.followUp(clear.id, "/marker go")
    await chat.executor.idle()

    expect(chat.resumes.map((resume) => resume.prompt)).toEqual([
      " /clear",
      "/marker go",
    ])
    expect((await mustGet(clear.id)).input).toBe(" /clear")
    expect((await mustGet(marker.id)).input).toBe("/marker go")
    await chat.executor.close()
  })

  // Bug: a follow-up of a run on a picked model and effort resumes on the
  // model of the agent at medium.
  test("takes the model and the effort of its source, unless the body names a model", async () => {
    const chat = chatSetup()
    const run = await chat.executor.submit({
      agentId: chatAgent.id,
      trigger: { kind: "manual" },
      input: "for the week",
      model: "claude-sonnet-5-5",
      effort: "high",
    })
    await chat.executor.idle()
    const source = await mustGet(run.id)
    expect(source.state).toBe("succeeded")

    const first = await chat.followUps.followUp(source.id, "Go on.")
    expect(first).toMatchObject({ model: "claude-sonnet-5-5", effort: "high" })
    await chat.executor.idle()

    const second = await chat.followUps.followUp(first.id, "And this.", {
      model: "claude-haiku-5-5",
    })
    expect(second).toMatchObject({ model: "claude-haiku-5-5", effort: "high" })
    await chat.executor.idle()
    await chat.executor.close()
  })

  // Bug: two requests both pass the check, and the chat splits into two
  // runs.
  test("two follow-ups at one time, and a follow-up and a retry at one time, start one run, and the other gets not_newest", async () => {
    const chat = chatSetup()
    const done = await endedRun(chat.executor)
    const failed = await endedRun(chat.executor, "groceries")
    const pairs = [
      [done, () => chat.followUps.followUp(done.id, "Or this.")],
      [failed, () => chat.retrier.retry(failed.id, "step")],
    ] as const
    for (const [source, other] of pairs) {
      const results = await Promise.allSettled([
        chat.followUps.followUp(source.id, "Do this."),
        other(),
      ])
      const created = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value.id] : [],
      )
      const refused = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      )
      expect(created).toHaveLength(1)
      expect(refused).toHaveLength(1)
      expect(refused[0]).toBeInstanceOf(ChatRefusedError)
      expect((refused[0] as ChatRefusedError).code).toBe("not_newest")
      expect(await chainOf(source)).toEqual([source.id, ...created])
    }
    await chat.executor.idle()
    await chat.executor.close()
  })

  // Bug: a follow-up that fails at its start ends the chat for good.
  test("that ends before its checkpoint keeps the source one more day, and a second follow-up of the source works", async () => {
    const chat = chatSetup({ failFirstCopy: true })
    const source = await endedRun(chat.executor)
    // A keep time that ends in a minute.
    await db.query(
      "UPDATE workspaces SET keep_until = now() + interval '1 minute' WHERE run_id = $1",
      [source.id],
    )
    const first = await chat.followUps.followUp(source.id, "Do this.")
    await chat.executor.idle()
    const failed = await mustGet(first.id)
    expect(failed.state).toBe("failed")
    const kept = await getWorkspace(db, source.id)
    expect(kept).toMatchObject({ state: "kept", heldBy: null })
    const dayAfterEnd = (failed.endedAt?.getTime() ?? 0) + 24 * 3_600_000
    expect(kept?.keepUntil?.getTime()).toBeGreaterThanOrEqual(dayAfterEnd)

    const second = await chat.followUps.followUp(source.id, "Do this again.")
    await chat.executor.idle()
    expect((await mustGet(second.id)).state).toBe("succeeded")
    expect(chat.seen.get(second.id)).toBe(`made by ${source.id}`)
    await chat.executor.close()
  })

  // Bug: a follow-up and a retry work from the same run, and the work of one
  // is lost.
  test("that ended with no step is not the tip, and its retry from the start is a follow-up of the source", async () => {
    const chat = chatSetup({ failFirstCopy: true })
    const source = await endedRun(chat.executor)
    const first = await chat.followUps.followUp(source.id, "Do this.")
    await chat.executor.idle()
    expect((await mustGet(first.id)).state).toBe("failed")

    const retry = await chat.retrier.retry(first.id, "start")
    expect(retry).toMatchObject({
      retryOf: first.id,
      continues: source.id,
      chain: source.id,
      input: "Do this.",
    })
    await chat.executor.idle()
    expect((await mustGet(retry.id)).state).toBe("succeeded")
    expect(chat.seen.get(retry.id)).toBe(`made by ${source.id}`)
    expect(chat.resumes.at(-1)).toMatchObject({
      sessionId: source.sessionId,
      forkSession: true,
      prompt: "Do this.",
    })
    await chat.executor.close()
  })
})

describe("the source of a follow-up", () => {
  // Bug: a follow-up loses its source between its claim and its copy, and
  // the chat ends.
  test("keeps its volume and its mirror refs through the sweeper while the follow-up has not copied yet", async () => {
    let swept = false
    const chat = chatSetup({
      async beforeCopy() {
        // Low disk and a keep time that passed: each removal path of the
        // sweeper would take the volume.
        chat.fake.setFreeDisk(0)
        await chat.sweepNow({ minFreeDiskGb: 1 })
        swept = true
      },
    })
    const source = await endedRun(chat.executor)
    await db.query(
      "UPDATE workspaces SET keep_until = now() - interval '1 day' WHERE run_id = $1",
      [source.id],
    )
    chat.refs.push(source.id)

    const queued = await chat.followUps.followUp(source.id, "Do this.")
    await chat.executor.idle()

    expect(swept).toBe(true)
    expect(chat.keptRefs).toEqual([[source.id]])
    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(chat.seen.get(queued.id)).toBe(`made by ${source.id}`)
    // The cleanup after the checkpoint took it, not the sweeper.
    expect(await getWorkspace(db, source.id)).toMatchObject({
      state: "removed",
      removedReason: "follow_up",
    })
    await chat.executor.close()
  })

  // Bug: at a restart, a follow-up goes on in a copy that its first turn may
  // have changed, or loses the message of the owner.
  test("is copied again, and the same message is sent, after a restart before the checkpoint", async () => {
    const first = chatSetup({ stallAfter: "run.start" })
    const source = await endedRun(first.executor)
    const queued = await first.followUps.followUp(source.id, "Do this.")
    await waitFor(
      async () =>
        (await readEventsAfter(db, queued.id, 0)).some(
          (event) => event.type === "run.start",
        ),
      "the start of the fork",
    )
    expect(await first.executor.suspend()).toEqual([queued.id])

    const next = chatSetup({ world: first.world })
    await next.executor.recover()
    await next.executor.idle()

    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(next.copies).toEqual([
      { from: source.id, to: queued.id },
      { from: source.id, to: queued.id },
    ])
    expect(next.resumes).toHaveLength(1)
    expect(next.resumes[0]).toMatchObject({
      sessionId: source.sessionId,
      forkSession: true,
      prompt: "Do this.",
    })
    expect(next.seen.get(queued.id)).toBe(`made by ${source.id}`)
    // The old copy goes before the new copy, and the source goes at the
    // checkpoint.
    expect(next.removed).toEqual([queued.id, source.id])
    await next.executor.close()
  })

  // Bug: a restart in the first turn of a follow-up runs a platform tool of
  // that turn a second time.
  test("stays, and the follow-up fails, after a restart before the checkpoint when its first turn called a tool", async () => {
    const first = chatSetup({ stallAfter: "run.start" })
    const source = await endedRun(first.executor)
    const queued = await first.followUps.followUp(source.id, "Do this.")
    await waitFor(
      async () =>
        (await readEventsAfter(db, queued.id, 0)).some(
          (event) => event.type === "run.start",
        ),
      "the start of the fork",
    )
    // The handler wrote its call, and the stop came before the stream stored
    // its step.
    await beginToolCall(db, {
      runId: queued.id,
      toolUseId: "toolu_first_turn",
      toolName: "read_note",
      effect: "write",
      input: {},
    })
    expect(await first.executor.suspend()).toEqual([queued.id])

    const next = chatSetup({ world: first.world })
    await next.executor.recover()
    await next.executor.idle()

    const failed = await mustGet(queued.id)
    expect(failed.state).toBe("failed")
    expect(failed.failureMessage).toContain("Retry it from the start.")
    expect(next.resumes).toHaveLength(0)
    expect(next.copies).toHaveLength(1)
    expect(await getWorkspace(db, source.id)).toMatchObject({
      state: "kept",
      heldBy: null,
    })
    await next.executor.close()
  })

  // Bug: a restart after the checkpoint copies a source that the cleanup
  // took, or the cleanup removes the source again.
  test("goes once at the checkpoint, and a restart after it resumes the follow-up with no new copy", async () => {
    const first = chatSetup({ stallAfter: "step.start" })
    const source = await endedRun(first.executor)
    const queued = await first.followUps.followUp(source.id, "Do this.")
    await waitFor(
      async () => (await getWorkspace(db, source.id))?.state === "removed",
      "the cleanup at the checkpoint",
    )
    expect(await first.executor.suspend()).toEqual([queued.id])

    const next = chatSetup({ world: first.world })
    await next.executor.recover()
    await next.executor.idle()
    await next.sweepNow()

    expect((await mustGet(queued.id)).state).toBe("succeeded")
    expect(next.copies).toEqual([{ from: source.id, to: queued.id }])
    expect(next.resumes).toHaveLength(1)
    expect(next.resumes[0]?.forkSession).toBeUndefined()
    expect(next.removed).toEqual([source.id])
    expect(await getWorkspace(db, source.id)).toMatchObject({
      state: "removed",
      removedReason: "follow_up",
    })
    await next.executor.close()
  })
})

describe("the follow-up route", () => {
  // Bug: a follow-up goes on from a run that it must not touch: a live run,
  // a ticket run, a run with no volume, an old run of the chat, or a chat of
  // another repository.
  test("refuses each rule with its code, and creates nothing", async () => {
    const chat = chatSetup()
    const server = startServer({
      config,
      deps: {
        db,
        engine: engineRoutes({
          config,
          registry,
          db,
          executor: chat.executor,
          sandbox: chat.sandbox,
        }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    const refusalOf = async (runId: string) => {
      const response = await api(
        `http://127.0.0.1:${server.port}/api/runs/${runId}/follow-up`,
        {
          method: "POST",
          headers: {
            host: new URL(origin).host,
            origin,
            "content-type": "application/json",
          },
          body: JSON.stringify({ text: "Go on." }),
        },
      )
      expect(response.status).toBe(409)
      return ((await response.json()) as ApiError).error.code
    }
    try {
      const live = await createRun(db, {
        agentId: chatAgent.id,
        trigger: { kind: "manual" },
        title: "A queued run",
        pool: "api",
      })
      expect(await refusalOf(live.id)).toBe("not_ended")

      const ticket = await endedRun(chat.executor)
      await db.query("UPDATE runs SET trigger_kind = 'ticket' WHERE id = $1", [
        ticket.id,
      ])
      expect(await refusalOf(ticket.id)).toBe("ticket_run")

      const gone = await endedRun(chat.executor)
      await chat.fake.remove(gone.id)
      await markWorkspaceRemoved(db, gone.id)
      expect(await refusalOf(gone.id)).toBe("workspace_gone")

      // A retry that made a step is the newest run of the chat.
      const failed = await endedRun(chat.executor, "groceries")
      await chat.retrier.retry(failed.id, "step")
      await chat.executor.idle()
      expect(await refusalOf(failed.id)).toBe("not_newest")

      const moved = await endedRun(chat.executor)
      repository = "example/other"
      expect(await refusalOf(moved.id)).toBe("repository_changed")
      repository = "example/repo"
      // A row from before the service recorded its repository, and so
      // from before the run profile.
      await db.query(
        "UPDATE workspaces SET repository = NULL, profile_hash = NULL WHERE run_id = $1",
        [moved.id],
      )
      expect(await refusalOf(moved.id)).toBe("repository_changed")

      for (const run of [live, ticket, gone, moved]) {
        expect(await chainOf(run)).toEqual([run.id])
      }
    } finally {
      await chat.executor.close()
      await server.stop()
    }
  })
})
