// Approvals (spec 5.7) end to end below the HTTP layer: the executor, the SDK
// runner, the real hooks and tool handlers, and a fake claude binary
// (tests/support/fake-claude.ts) that plays the recorded SDK streams.
//
// The recordings of ask-two and ask-three were made with `reason` in the
// match key, so their resume streams defer the repeat call again. Under the
// rule of spec 5.7 the repeat call runs at once. So each script plays the
// recorded lines up to the repeat call, sends the call through the real
// hook, and then plays the recorded tool result and the end of the run.

import { defineAgent, manual as manualTrigger } from "@jrnxf/tiller/define"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  listApprovals,
  openApprovals,
  type ApprovalRecord,
} from "../db/approvals"
import { getToolCall } from "../db/ledger"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  createRun,
  getRun,
  moveRun,
  readEventsAfter,
  type RunRecord,
} from "../db/runs"
import { engineRoutes } from "../http/engine-routes"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createSdkRunner } from "../runtime/sdk-runner"
import { ownerAnswerText, ownerAsk, ownerSkipText } from "../tools/owner"
import { ApprovalError, createApprovals, type Approvals } from "./approvals"
import { createCanceller } from "./cancel"
import { createSteerer } from "./steer"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import askAgent, {
  askTools,
  toolRuns,
} from "@/tests/fixtures/agents/ask-agent/agent"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { FileChange, StoredEvent } from "@jrnxf/tiller/chat/protocol"

import type {
  AnswerApprovalResponse,
  ApiError,
  ApprovalChangesResponse,
} from "../http/api-types"
import type { Registry } from "../registry"
import type { ResumeRunInput, Runner, StartRunInput } from "../runtime/runner"
import type { Agent } from "@/platform/define"
import type { FakeScript, FakeStep } from "@/tests/support/fake-claude"

const origin = "https://tiller.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
  PUBLIC_ORIGIN: origin,
})

// An agent that asks the owner a question with owner.ask. Its recordings
// are defer-allow and defer-deny with the save_note call made a question.
const ownerAgent = defineAgent({
  id: "owner-agent",
  description: "An agent for the owner.ask tests.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manualTrigger()],
  tools: [
    ownerAsk,
    ...askTools.filter((tool) => tool.name !== "demo.save_note"),
  ],
  limits: { maxTurns: 6 },
  title: () => "Owner agent",
  prompt: () => "Ask the owner which tent to pack.",
})

const agents: Agent[] = [askAgent, ownerAgent]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

const sdkDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")
const supportDir = join(import.meta.dir, "..", "..", "tests", "support")
const fixtureSession = "00000000-0000-4000-8000-000000000001"
const root = realpathSync(mkdtempSync(join(tmpdir(), "approvals-test-")))
// The recordings, plus the variants that the tests write next to them.
const fixtureDir = join(root, "fixtures")
cpSync(sdkDir, fixtureDir, { recursive: true })

let postgres: TestPostgres
let db: Db
// Each request goes as a signed-in browser (sign-in spec 5.9).
let api: ReturnType<typeof fetchAs>

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  // The first start of the executable, outside the waits of the tests.
  await Bun.spawn([fakeClaude]).exited
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
  rmSync(root, { recursive: true, force: true })
})

/* ------------------------------------------------------------------
   Recordings and scripts
------------------------------------------------------------------ */

type Line = Record<string, unknown>

function lines(file: string): string[] {
  return readFileSync(join(fixtureDir, file), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
}

function parsedLine(file: string, index: number): Line {
  const line = lines(file)[index]
  if (line === undefined) throw new Error(`${file} has no line ${index}.`)
  return JSON.parse(line) as Line
}

function writeVariant(file: string, content: string[]): void {
  writeFileSync(join(fixtureDir, file), `${content.join("\n")}\n`)
}

type ToolUse = { id: string; name: string; input: Record<string, unknown> }

function toolUseOf(file: string, index: number): ToolUse {
  const message = parsedLine(file, index).message as { content: ToolUse[] }
  const use = message.content[0]
  if (use === undefined) throw new Error(`${file}:${index} has no tool use.`)
  return use
}

// The PreToolUse hook call and the tool call of the CLI for the tool use of
// a recorded assistant line.
function call(file: string, index: number): FakeStep {
  const use = toolUseOf(file, index)
  const [, server, tool] = use.name.split("__")
  return {
    type: "tool",
    server: server ?? "",
    tool: tool ?? "",
    toolUseId: use.id,
    input: use.input,
  }
}

function play(file: string, from?: number, to?: number): FakeStep {
  return { type: "fixture", file, from, to }
}

const waitUser: FakeStep = { type: "wait_user" }

// ask-two: save_note (01) and send_mail (02) in one turn. The result defers 02.
const twoStart: FakeStep[] = [
  waitUser,
  play("ask-two.start.jsonl", 0, 12),
  call("ask-two.start.jsonl", 11),
  play("ask-two.start.jsonl", 12, 26),
  call("ask-two.start.jsonl", 25),
  play("ask-two.start.jsonl", 26),
]

// The CLI runs the deferred call (02) before system:init. Then the model
// calls save_note again (03), and it runs at once.
function twoResume(variant = "ask-two"): FakeStep[] {
  return [
    waitUser,
    play(`${variant}.resume.jsonl`, 0, 4),
    call(`${variant}.start.jsonl`, 25),
    play(`${variant}.resume.jsonl`, 4, 28),
    call(`${variant}.resume.jsonl`, 27),
    play(`${variant}.resume.jsonl`, 28, 32),
    // The tool result of 03 and the end of the run.
    play(`${variant}.resume-2.jsonl`, 4, 5),
    play(`${variant}.resume-2.jsonl`, 6),
  ]
}

// The model does not call save_note again and ends.
const twoResumeNoRepeat: FakeStep[] = [
  waitUser,
  play("ask-two.resume.jsonl", 0, 4),
  call("ask-two.start.jsonl", 25),
  play("ask-two.resume.jsonl", 4, 7),
  play("ask-two.resume-2.jsonl", 7),
]

// ask-three: save_note (01), send_mail (02), add_event (03). The result
// defers 03.
const threeStart: FakeStep[] = [
  waitUser,
  play("ask-three.start.jsonl", 0, 14),
  call("ask-three.start.jsonl", 13),
  play("ask-three.start.jsonl", 14, 24),
  call("ask-three.start.jsonl", 23),
  play("ask-three.start.jsonl", 24, 37),
  call("ask-three.start.jsonl", 36),
  play("ask-three.start.jsonl", 37),
]

// The replay of 03, then save_note (04) and send_mail (05) again.
function threeResume(denyNote: string): FakeStep[] {
  const saved = lines("ask-three.resume-2.jsonl")[22] ?? ""
  const denied = lines("defer-deny.resume.jsonl")[3] ?? ""
  return [
    waitUser,
    play("ask-three.resume.jsonl", 0, 4),
    call("ask-three.start.jsonl", 36),
    play("ask-three.resume.jsonl", 4, 26),
    call("ask-three.resume.jsonl", 25),
    play("ask-three.resume.jsonl", 26, 39),
    call("ask-three.resume.jsonl", 38),
    play("ask-three.resume.jsonl", 39, 43),
    {
      type: "emit",
      message: JSON.parse(
        saved.replaceAll("toolu_fixture_06", "toolu_fixture_04"),
      ),
    },
    {
      type: "emit",
      message: JSON.parse(
        denied
          .replaceAll("toolu_fixture_01", "toolu_fixture_05")
          .replaceAll("mcp__demo__save_note", "mcp__demo__send_mail")
          .replaceAll("not now, the trip is cancelled.", denyNote),
      ),
    },
    play("ask-three.resume-2.jsonl", 23),
  ]
}

// One save_note call (defer-allow and defer-deny).
const allowStart: FakeStep[] = [
  waitUser,
  play("defer-allow.start.jsonl", 0, 15),
  call("defer-allow.start.jsonl", 14),
  play("defer-allow.start.jsonl", 15),
]
const allowResume: FakeStep[] = [
  waitUser,
  play("defer-allow.resume.jsonl", 0, 4),
  call("defer-allow.start.jsonl", 14),
  play("defer-allow.resume.jsonl", 4),
]
const denyStart: FakeStep[] = [
  waitUser,
  play("defer-deny.start.jsonl", 0, 13),
  call("defer-deny.start.jsonl", 12),
  play("defer-deny.start.jsonl", 13),
]
const denyResume: FakeStep[] = [
  waitUser,
  play("defer-deny.resume.jsonl", 0, 3),
  call("defer-deny.start.jsonl", 12),
  play("defer-deny.resume.jsonl", 3),
]

// ask-two where the model saves "pack the stove" on resume: a call that
// matches no answer.
function writeStoveVariant(): void {
  const stove = (line: string) =>
    line
      .replaceAll("pack the tent", "pack the stove")
      .replaceAll('"partial_json":" the tent"', '"partial_json":" the stove"')
  writeVariant("ask-stove.start.jsonl", lines("ask-two.start.jsonl"))
  writeVariant(
    "ask-stove.resume.jsonl",
    lines("ask-two.resume.jsonl").map((line, index) =>
      index >= 16 ? stove(line) : line,
    ),
  )
  writeVariant(
    "ask-stove.resume-2.jsonl",
    lines("ask-two.resume-2.jsonl").map(stove),
  )
}

// ask-two where the second call is save_note with the input of the first:
// two calls that cannot be told apart. The line numbers stay the same.
function writeSameVariant(): void {
  const start = lines("ask-two.start.jsonl")
  const first = toolUseOf("ask-two.start.jsonl", 11)
  const same = start.map((line, index) => {
    if (index < 13 || index > 29) return line
    const parsed = JSON.parse(line) as Line
    if (index === 13) return line.replace("mcp__demo__send_mail", first.name)
    const event = parsed.event as { delta?: { partial_json?: string } }
    if (event?.delta?.partial_json !== undefined) {
      event.delta.partial_json = index === 15 ? JSON.stringify(first.input) : ""
      return JSON.stringify(parsed)
    }
    if (index === 25) {
      const message = parsed.message as { content: ToolUse[] }
      const use = message.content[0]
      if (use !== undefined) {
        use.name = first.name
        use.input = first.input
      }
      return JSON.stringify(parsed)
    }
    if (index === 29) {
      parsed.deferred_tool_use = {
        id: "toolu_fixture_02",
        name: first.name,
        input: first.input,
      }
      return JSON.stringify(parsed)
    }
    return line
  })
  writeVariant("ask-same.start.jsonl", same)
  writeVariant(
    "ask-same.resume.jsonl",
    lines("ask-two.resume.jsonl").map((line, index) => {
      if (index === 1) {
        const parsed = JSON.parse(line) as Line
        parsed.deferred_tool_use = {
          id: "toolu_fixture_02",
          name: first.name,
          input: first.input,
        }
        return JSON.stringify(parsed)
      }
      return line.replaceAll(
        "Sent the mail to crew@example.com.",
        "Saved the note trip.",
      )
    }),
  )
  writeVariant("ask-same.resume-2.jsonl", lines("ask-two.resume-2.jsonl"))
}

/* ------------------------------------------------------------------
   The fake binary and a runner that launches one per stream
------------------------------------------------------------------ */

type LogEntry = { kind: string; [key: string]: unknown }

// One executable for all launches. macOS scans each new executable at its
// first start, one at a time for the whole machine: 0.3s alone and 2s with 8
// processes that each start new ones. With a new executable for each launch,
// a launch waited past the 3s of waitFor while other tests ran. Each launch
// has its own link, whose folder holds its script.
const fakeClaude = join(root, "claude")
writeFileSync(
  fakeClaude,
  `#!/bin/sh\nscript="$(dirname "$0")/script.json"\n[ -f "$script" ] || exit 0\nexec "${process.execPath}" "${join(supportDir, "fake-claude.ts")}" "$script" "$@"\n`,
)
chmodSync(fakeClaude, 0o755)

type Fake = { executable: string; dataDir: string; log(): LogEntry[] }

let fakes = 0

function fake(steps: FakeStep[]): Fake {
  const dir = join(root, `fake-${++fakes}`)
  const logPath = join(dir, "log.jsonl")
  const executable = join(dir, "claude")
  const script: FakeScript = { steps, log: logPath, fixtureDir }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "script.json"), JSON.stringify(script))
  symlinkSync(fakeClaude, executable)
  return {
    executable,
    dataDir: join(dir, "data"),
    log() {
      if (!existsSync(logPath)) return []
      return readFileSync(logPath, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as LogEntry)
    },
  }
}

type Launch =
  | { kind: "start"; input: StartRunInput }
  | { kind: "resume"; input: ResumeRunInput }

// Each stream of a run is a new child, as with the real CLI. The scripts
// play in the order of the launches.
function scriptedRunner(scripts: FakeStep[][]) {
  const launched: Fake[] = []
  const launches: Launch[] = []
  const next = () => {
    const steps = scripts.shift()
    if (steps === undefined) throw new Error("No script left for a launch.")
    const child = fake(steps)
    launched.push(child)
    return createSdkRunner({
      sessionStore: { append: async () => {}, load: async () => null },
      dataDir: child.dataDir,
      credentials: { planToken: "plan-token-for-tests" },
      sourceEnv: { PATH: process.env.PATH, HOME: root },
      now: () => 1_000,
      executable: child.executable,
    })
  }
  const runner: Runner = {
    start(input) {
      launches.push({ kind: "start", input })
      return next().start(input)
    },
    resume(input) {
      launches.push({ kind: "resume", input })
      return next().resume(input)
    },
  }
  return { runner, launched, launches, scripts }
}

type Setup = ReturnType<typeof scriptedRunner> & {
  executor: Executor
  approvals: Approvals
}

const open: Executor[] = []

afterAll(async () => {
  await Promise.all(open.map((executor) => executor.close()))
})

function setup(scripts: FakeStep[][]): Setup {
  const scripted = scriptedRunner(scripts)
  const executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: scripted.runner,
  })
  open.push(executor)
  return {
    ...scripted,
    executor,
    approvals: createApprovals({ db, executor }),
  }
}

const manual = { kind: "manual" } as const

// Ends under the 5s limit of a test, so a stuck wait names what it waited for
// and the last value it saw. 3s is far above the slowest test of this file on
// CI (0.4s) and the slowest whole test on a loaded Mac (2s).
async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  what: string,
  timeoutMs = 3_000,
): Promise<T> {
  const start = Date.now()
  let last = await read()
  while (!done(last)) {
    const waited = Date.now() - start
    if (waited > timeoutMs) {
      const seen = JSON.stringify(last)?.slice(0, 500)
      throw new Error(
        `Timed out after ${waited}ms: ${what}. Last seen: ${seen}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
    last = await read()
  }
  return last
}

async function settled(runId: string, state: string): Promise<RunRecord> {
  const run = await waitFor(
    () => getRun(db, runId),
    (seen) => seen?.state === state,
    `the run ${runId} in ${state}`,
  )
  if (run === null) throw new Error("No run.")
  return run
}

// Starts a run and resolves when it waits for the owner.
async function startWaiting(setupOf: Setup): Promise<RunRecord> {
  const run = await setupOf.executor.submit({
    agentId: "ask-agent",
    trigger: manual,
  })
  await settled(run.id, "waiting")
  await setupOf.executor.idle()
  return run
}

function byTool(approvals: ApprovalRecord[], tool: string): ApprovalRecord {
  const found = approvals.find((approval) => approval.toolName === tool)
  if (found === undefined) throw new Error(`No approval for ${tool}.`)
  return found
}

function hooks(child: Fake) {
  return child
    .log()
    .filter((entry) => entry.kind === "hook")
    .map((entry) => ({
      toolUseId: entry.toolUseId,
      decision: entry.decision,
      reason: entry.reason,
    }))
}

function userTexts(child: Fake): string[] {
  return child
    .log()
    .filter((entry) => entry.kind === "user")
    .map((entry) => {
      const message = (entry.message as { message: { content: unknown } })
        .message
      if (typeof message.content === "string") return message.content
      const blocks = Array.isArray(message.content) ? message.content : []
      return blocks
        .map((block: { type?: unknown; text?: unknown }) =>
          block.type === "text" && typeof block.text === "string"
            ? block.text
            : "",
        )
        .join("")
    })
}

function processGone(child: Fake): boolean {
  const pid = child.log().find((entry) => entry.kind === "argv")?.pid
  if (typeof pid !== "number") return false
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

function ranOnce(): void {
  const ids = toolRuns.map((run) => run.toolUseId)
  expect(new Set(ids).size).toBe(ids.length)
}

function ofType<T extends StoredEvent["type"]>(
  events: StoredEvent[],
  type: T,
): Extract<StoredEvent, { type: T }>[] {
  return events.filter(
    (event): event is Extract<StoredEvent, { type: T }> => event.type === type,
  )
}

/* ------------------------------------------------------------------
   Tests
------------------------------------------------------------------ */

describe("an ask call", () => {
  test("stores its approval, the run waits, and no process is left", async () => {
    toolRuns.length = 0
    const s = setup([twoStart])
    const run = await startWaiting(s)

    const approvals = await listApprovals(db, run.id)
    expect(approvals).toHaveLength(2)
    const note = byTool(approvals, "demo.save_note")
    const mail = byTool(approvals, "demo.send_mail")
    expect(note).toMatchObject({
      runId: run.id,
      wait: 1,
      toolUseId: "toolu_fixture_01",
      input: { title: "trip", body: "pack the tent" },
      question: 'Save the note "trip"?',
      effect: "Writes a note to the notes of the owner.",
      fields: [{ label: "Title", value: "trip" }],
      body: "pack the tent",
      calls: 1,
      uses: 0,
      state: "pending",
      note: null,
      answeredAt: null,
    })
    expect(note.reason).toContain("trip")
    expect(mail).toMatchObject({
      toolUseId: "toolu_fixture_02",
      input: { to: "crew@example.com", subject: "trip" },
      reason: "User asked me to email the crew about the trip.",
      question: "Send a mail to crew@example.com?",
      fields: [
        { label: "To", value: "crew@example.com" },
        { label: "Subject", value: "trip" },
      ],
      body: null,
      state: "pending",
    })
    // Each approval sits at the step of its call.
    const stored = await readEventsAfter(db, run.id, 0)
    const steps = new Map(
      ofType(stored, "step.start").map((event) => [
        event.toolUseId,
        event.step,
      ]),
    )
    expect(note.step).toBe(steps.get("toolu_fixture_01") ?? -1)
    expect(mail.step).toBe(steps.get("toolu_fixture_02") ?? -1)
    // The approval events come after the result, one for each approval.
    const opened = ofType(stored, "approval")
    expect(opened.map((event) => event.id).toSorted()).toEqual(
      [note.id, mail.id].toSorted(),
    )
    const resultSeq = ofType(stored, "result").at(-1)?.seq ?? Infinity
    for (const event of opened) expect(event.seq).toBeGreaterThan(resultSeq)
    expect(opened.find((event) => event.id === mail.id)).toMatchObject({
      step: mail.step,
      toolName: "demo.send_mail",
      reason: mail.reason,
      question: mail.question,
      effect: mail.effect,
      fields: mail.fields,
      body: null,
      state: "pending",
    })

    // Both calls were deferred, nothing ran, and the child is gone.
    expect(hooks(s.launched[0] as Fake)).toEqual([
      { toolUseId: "toolu_fixture_01", decision: "defer", reason: null },
      { toolUseId: "toolu_fixture_02", decision: "defer", reason: null },
    ])
    expect(toolRuns).toEqual([])
    expect(s.launched[0]?.log().at(-1)).toMatchObject({ kind: "exit" })
    expect(processGone(s.launched[0] as Fake)).toBe(true)
    expect(s.executor.slots()).toEqual({ live: 0, queued: 0 })
  })

  test("a waiting run adds no tokens, no cost and no new process", async () => {
    toolRuns.length = 0
    const s = setup([twoStart, twoStart])
    const run = await startWaiting(s)

    const before = await getRun(db, run.id)
    const launches = s.launched.length
    const events = (await readEventsAfter(db, run.id, 0)).length
    // Another run takes a slot and gives it back. The waiting run must not
    // move with it.
    await startWaiting(s)
    const after = await getRun(db, run.id)

    expect(after?.state).toBe("waiting")
    expect(after?.costUsd).toBe(before?.costUsd ?? -1)
    expect(after?.tokens).toEqual(before?.tokens)
    // The one new process is the one of the other run.
    expect(s.launched).toHaveLength(launches + 1)
    expect(await readEventsAfter(db, run.id, 0)).toHaveLength(events)
    expect(s.executor.slots()).toEqual({ live: 0, queued: 0 })
    expect(processGone(s.launched[0] as Fake)).toBe(true)
  })

  test("of a tool with no approval view gets a plain view from its input", async () => {
    toolRuns.length = 0
    const s = setup([threeStart])
    const run = await startWaiting(s)
    const event = byTool(await listApprovals(db, run.id), "demo.add_event")
    expect(event).toMatchObject({
      input: { title: "trip", date: "2026-12-05" },
      fields: [
        { label: "title", value: "trip" },
        { label: "date", value: "2026-12-05" },
      ],
      body: null,
    })
  })
})

describe("several ask calls in one turn", () => {
  test("two calls: one resume after the last answer, and each call runs one time", async () => {
    toolRuns.length = 0
    const s = setup([twoStart, twoResume()])
    const run = await startWaiting(s)
    const approvals = await listApprovals(db, run.id)
    const note = byTool(approvals, "demo.save_note")
    const mail = byTool(approvals, "demo.send_mail")

    const first = await s.approvals.answer(note.id, { decision: "approve" })
    expect(first.approval.state).toBe("approved")
    expect(first.run.state).toBe("waiting")
    // One answer of two: no resume yet.
    await s.executor.idle()
    expect(s.launches).toHaveLength(1)
    expect((await getRun(db, run.id))?.state).toBe("waiting")

    await s.approvals.answer(mail.id, { decision: "approve" })
    await settled(run.id, "succeeded")
    await s.executor.idle()

    expect(s.launches.map((launch) => launch.kind)).toEqual(["start", "resume"])
    expect(toolRuns.map((r) => [r.tool, r.toolUseId])).toEqual([
      ["send_mail", "toolu_fixture_02"],
      ["save_note", "toolu_fixture_03"],
    ])
    ranOnce()
    expect(hooks(s.launched[1] as Fake)).toEqual([
      { toolUseId: "toolu_fixture_02", decision: "allow", reason: null },
      { toolUseId: "toolu_fixture_03", decision: "allow", reason: null },
    ])
    const after = await listApprovals(db, run.id)
    expect(after.map((a) => [a.toolName, a.state, a.uses])).toEqual([
      ["demo.save_note", "approved", 1],
      ["demo.send_mail", "approved", 1],
    ])
    // The resume reads the run from the database.
    const resume = s.launches[1]
    if (resume?.kind !== "resume") throw new Error("No resume.")
    expect(resume.input.sessionId).toBe(fixtureSession)
    expect(resume.input.mapperState.nextSeq).toBeGreaterThan(1)
    expect(processGone(s.launched[1] as Fake)).toBe(true)
  })

  test("three calls with one deny: the denied call never runs, and the model gets the note", async () => {
    toolRuns.length = 0
    const denyNote = "Not now, the crew knows."
    const s = setup([threeStart, threeResume(denyNote)])
    const run = await startWaiting(s)
    const approvals = await listApprovals(db, run.id)
    expect(approvals.map((a) => a.toolName)).toEqual([
      "demo.save_note",
      "demo.send_mail",
      "demo.add_event",
    ])

    await s.approvals.answer(byTool(approvals, "demo.add_event").id, {
      decision: "approve",
    })
    await s.approvals.answer(byTool(approvals, "demo.send_mail").id, {
      decision: "deny",
      note: denyNote,
    })
    expect(s.launches).toHaveLength(1)
    await s.approvals.answer(byTool(approvals, "demo.save_note").id, {
      decision: "approve",
    })
    await settled(run.id, "succeeded")
    await s.executor.idle()

    expect(toolRuns.map((r) => [r.tool, r.toolUseId])).toEqual([
      ["add_event", "toolu_fixture_03"],
      ["save_note", "toolu_fixture_04"],
    ])
    ranOnce()
    expect(hooks(s.launched[1] as Fake)).toEqual([
      { toolUseId: "toolu_fixture_03", decision: "allow", reason: null },
      { toolUseId: "toolu_fixture_04", decision: "allow", reason: null },
      {
        toolUseId: "toolu_fixture_05",
        decision: "deny",
        reason: `The owner denied this call. Note from the owner: ${denyNote}`,
      },
    ])
    const after = await listApprovals(db, run.id)
    expect(after.map((a) => [a.toolName, a.state, a.uses, a.note])).toEqual([
      ["demo.save_note", "approved", 1, null],
      ["demo.send_mail", "denied", 1, denyNote],
      ["demo.add_event", "approved", 1, null],
    ])
  })

  test("an approved call that the model does not make again is marked not used", async () => {
    toolRuns.length = 0
    const s = setup([twoStart, twoResumeNoRepeat])
    const run = await startWaiting(s)
    const approvals = await listApprovals(db, run.id)
    for (const approval of approvals) {
      await s.approvals.answer(approval.id, { decision: "approve" })
    }
    await settled(run.id, "succeeded")
    await s.executor.idle()

    expect(toolRuns.map((r) => r.toolUseId)).toEqual(["toolu_fixture_02"])
    const after = await listApprovals(db, run.id)
    expect(after.map((a) => [a.toolName, a.state, a.uses])).toEqual([
      ["demo.save_note", "not_used", 0],
      ["demo.send_mail", "approved", 1],
    ])
    // The mark is in the transcript too, before the end of the run.
    const updates = ofType(
      await readEventsAfter(db, run.id, 0),
      "approval.update",
    )
    expect(updates.at(-1)).toMatchObject({
      id: byTool(after, "demo.save_note").id,
      state: "not_used",
    })
  })

  test("a call that matches no answer gets a new approval and a new wait", async () => {
    toolRuns.length = 0
    writeStoveVariant()
    const s = setup([
      twoStart.map((step) =>
        step.type === "fixture"
          ? { ...step, file: step.file.replace("ask-two", "ask-stove") }
          : step,
      ),
      [
        waitUser,
        play("ask-stove.resume.jsonl", 0, 4),
        call("ask-stove.start.jsonl", 25),
        play("ask-stove.resume.jsonl", 4, 28),
        call("ask-stove.resume.jsonl", 27),
        play("ask-stove.resume.jsonl", 28),
      ],
      [
        waitUser,
        play("ask-stove.resume-2.jsonl", 0, 4),
        call("ask-stove.resume.jsonl", 27),
        play("ask-stove.resume-2.jsonl", 4),
      ],
    ])
    const run = await startWaiting(s)
    for (const approval of await listApprovals(db, run.id)) {
      await s.approvals.answer(approval.id, { decision: "approve" })
    }
    // The resume defers the new call, and the run waits again.
    await waitFor(
      async () => (await listApprovals(db, run.id)).length,
      (count) => count === 3,
      "the new approval",
    )
    await settled(run.id, "waiting")
    await s.executor.idle()
    const second = await listApprovals(db, run.id)
    const stove = second[2]
    expect(stove).toMatchObject({
      wait: 2,
      toolName: "demo.save_note",
      toolUseId: "toolu_fixture_03",
      input: { title: "trip", body: "pack the stove" },
      state: "pending",
    })
    expect(toolRuns.map((r) => r.toolUseId)).toEqual(["toolu_fixture_02"])

    await s.approvals.answer(stove?.id ?? "", { decision: "approve" })
    await settled(run.id, "succeeded")
    await s.executor.idle()
    expect(toolRuns.map((r) => [r.toolUseId, r.input])).toEqual([
      ["toolu_fixture_02", { to: "crew@example.com", subject: "trip" }],
      ["toolu_fixture_03", { title: "trip", body: "pack the stove" }],
    ])
    ranOnce()
    expect(
      (await listApprovals(db, run.id)).map((a) => [a.wait, a.state]),
    ).toEqual([
      [1, "not_used"],
      [1, "approved"],
      [2, "approved"],
    ])
  })

  test("two calls with the same name and input get one answer, used one time for each call", async () => {
    toolRuns.length = 0
    writeSameVariant()
    const s = setup([
      twoStart.map((step) =>
        step.type === "fixture"
          ? { ...step, file: step.file.replace("ask-two", "ask-same") }
          : step.type === "tool" && step.toolUseId === "toolu_fixture_02"
            ? call("ask-same.start.jsonl", 25)
            : step,
      ),
      twoResume("ask-same"),
    ])
    const run = await startWaiting(s)
    const approvals = await listApprovals(db, run.id)
    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({
      toolName: "demo.save_note",
      toolUseId: "toolu_fixture_02",
      calls: 2,
      uses: 0,
    })
    expect(
      ofType(await readEventsAfter(db, run.id, 0), "approval"),
    ).toHaveLength(1)

    await s.approvals.answer(approvals[0]?.id ?? "", { decision: "approve" })
    await settled(run.id, "succeeded")
    await s.executor.idle()
    expect(toolRuns.map((r) => [r.tool, r.toolUseId])).toEqual([
      ["save_note", "toolu_fixture_02"],
      ["save_note", "toolu_fixture_03"],
    ])
    ranOnce()
    expect((await listApprovals(db, run.id))[0]).toMatchObject({
      state: "approved",
      uses: 2,
    })
  })
})

describe("the answer of the owner", () => {
  test("an approve note reaches the model with the resume", async () => {
    toolRuns.length = 0
    const s = setup([allowStart, allowResume])
    const run = await startWaiting(s)
    const [approval] = await listApprovals(db, run.id)
    const answered = await s.approvals.answer(approval?.id ?? "", {
      decision: "approve",
      note: "Add the stove too.",
    })
    expect(answered.approval).toMatchObject({
      state: "approved",
      note: "Add the stove too.",
    })
    expect(answered.approval.answeredAt).not.toBeNull()
    await settled(run.id, "succeeded")
    await s.executor.idle()
    expect(toolRuns.map((r) => r.toolUseId)).toEqual(["toolu_fixture_01"])
    const [prompt] = userTexts(s.launched[1] as Fake)
    expect(prompt).toContain("Add the stove too.")
    expect(prompt).toContain("demo.save_note")
  })

  test("a deny takes the pending notes of the run and the typed note", async () => {
    toolRuns.length = 0
    const s = setup([denyStart, denyResume])
    const run = await startWaiting(s)
    // A message while the run waits is a note for the answer (T25).
    const steerer = createSteerer({ db, executor: s.executor })
    expect(await steerer.steer(run.id, "The trip moved.")).toMatchObject({
      kind: "note",
    })
    const [approval] = await listApprovals(db, run.id)
    const answered = await s.approvals.answer(approval?.id ?? "", {
      decision: "deny",
      note: "Not now.",
    })
    expect(answered.approval.note).toBe("The trip moved.\n\nNot now.")
    // The answer took the note, so no note waits any more.
    expect(await steerer.pendingNotes(run.id)).toEqual([])
    await settled(run.id, "succeeded")
    await s.executor.idle()

    expect(toolRuns).toEqual([])
    expect(hooks(s.launched[1] as Fake)).toEqual([
      {
        toolUseId: "toolu_fixture_01",
        decision: "deny",
        reason:
          "The owner denied this call. Note from the owner: The trip moved.\n\nNot now.",
      },
    ])
    // The deny note goes with the deny, not again in the prompt.
    expect(userTexts(s.launched[1] as Fake)).toEqual([""])
    const updates = ofType(
      await readEventsAfter(db, run.id, 0),
      "approval.update",
    )
    expect(updates).toEqual([
      expect.objectContaining({
        id: approval?.id,
        state: "denied",
        note: "The trip moved.\n\nNot now.",
      }),
    ])
  })

  test("a second answer fails, and the first one holds; an unknown approval is not found", async () => {
    const s = setup([twoStart])
    const run = await startWaiting(s)
    const [approval] = await listApprovals(db, run.id)
    await s.approvals.answer(approval?.id ?? "", { decision: "approve" })
    const error = await s.approvals
      .answer(approval?.id ?? "", { decision: "deny" })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApprovalError)
    expect((error as ApprovalError).reason).toBe("already_answered")
    expect((await listApprovals(db, run.id))[0]?.state).toBe("approved")
    // An answer for an approval that does not exist is not found.
    const unknown = await s.approvals
      .answer("00000000-0000-4000-8000-000000000000", { decision: "approve" })
      .catch((e: unknown) => e)
    expect((unknown as ApprovalError).reason).toBe("not_found")
  })

  test("two answers at once: one wins, and the run resumes one time", async () => {
    toolRuns.length = 0
    const s = setup([allowStart, allowResume, allowResume])
    const run = await startWaiting(s)
    const [approval] = await listApprovals(db, run.id)
    const results = await Promise.allSettled([
      s.approvals.answer(approval?.id ?? "", { decision: "approve" }),
      s.approvals.answer(approval?.id ?? "", { decision: "approve" }),
    ])
    expect(results.map((r) => r.status).toSorted()).toEqual([
      "fulfilled",
      "rejected",
    ])
    await settled(run.id, "succeeded")
    await s.executor.idle()
    expect(s.launches.map((launch) => launch.kind)).toEqual(["start", "resume"])
    expect(toolRuns).toHaveLength(1)
  })

  test("a cancel of a waiting run marks its approvals, and a later answer fails", async () => {
    const s = setup([twoStart])
    const run = await startWaiting(s)
    const approvals = await listApprovals(db, run.id)
    const note = byTool(approvals, "demo.save_note")
    const mail = byTool(approvals, "demo.send_mail")
    await s.approvals.answer(note.id, { decision: "approve" })

    const cancelled = await createCanceller({
      db,
      executor: s.executor,
    }).cancel(run.id)
    expect(cancelled.state).toBe("cancelled")
    const after = await listApprovals(db, run.id)
    expect(after.map((a) => [a.toolName, a.state])).toEqual([
      ["demo.save_note", "not_used"],
      ["demo.send_mail", "cancelled"],
    ])
    // The marks come before the end marker of the cancel.
    const stored = await readEventsAfter(db, run.id, 0)
    expect(stored.at(-1)).toMatchObject({ type: "run.cancel", from: "waiting" })
    expect(stored.slice(-3, -1)).toEqual([
      expect.objectContaining({ type: "approval.update", id: note.id }),
      expect.objectContaining({
        type: "approval.update",
        id: mail.id,
        state: "cancelled",
      }),
    ])

    const error = await s.approvals
      .answer(mail.id, { decision: "approve" })
      .catch((e: unknown) => e)
    expect((error as ApprovalError).reason).toBe("run_ended")
    expect(s.launches).toHaveLength(1)
  })
})

describe("after a restart", () => {
  test("a new executor resumes from the database, and the tool runs one time", async () => {
    toolRuns.length = 0
    const before = setup([allowStart])
    const run = await startWaiting(before)
    const saved = await getRun(db, run.id)
    await before.executor.close()

    const after = setup([allowResume])
    const [approval] = await listApprovals(db, run.id)
    await after.approvals.answer(approval?.id ?? "", { decision: "approve" })
    await settled(run.id, "succeeded")
    await after.executor.idle()

    expect(toolRuns.map((r) => r.toolUseId)).toEqual(["toolu_fixture_01"])
    const resume = after.launches[0]
    if (resume?.kind !== "resume") throw new Error("No resume.")
    expect(resume.input.sessionId).toBe(saved?.sessionId ?? "")
    // The answer event took one seq after the save.
    const state = saved?.mapperState as unknown as ResumeRunInput["mapperState"]
    expect(resume.input.mapperState).toEqual({
      ...state,
      nextSeq: state.nextSeq + 1,
    })
  })

  test("an answer that came while no executor ran resumes at the next start", async () => {
    toolRuns.length = 0
    const before = setup([allowStart])
    const run = await startWaiting(before)
    await before.executor.close()
    const [approval] = await listApprovals(db, run.id)
    // The executor is closed, so the answer is stored and nothing runs.
    await before.approvals.answer(approval?.id ?? "", { decision: "approve" })
    expect((await getRun(db, run.id))?.state).toBe("waiting")

    const after = setup([allowResume])
    await after.executor.recover()
    await settled(run.id, "succeeded")
    await after.executor.idle()
    expect(toolRuns.map((r) => r.toolUseId)).toEqual(["toolu_fixture_01"])
  })
})

// A recording with its save_note call made an owner.ask question. The
// first input delta takes the whole input, as in writeSameVariant.
function writeQuestionVariant(from: string, to: string): void {
  const question = {
    question: "Which tent do I pack?",
    choices: ["The small tent", "The big tent"],
  }
  for (const part of ["start", "resume"]) {
    let streamed = false
    writeVariant(
      `${to}.${part}.jsonl`,
      lines(`${from}.${part}.jsonl`).map((line) => {
        const parsed = JSON.parse(
          line
            .replaceAll("mcp__demo__save_note", "mcp__owner__ask")
            .replaceAll(
              '"title":"trip","body":"pack the tent"',
              JSON.stringify(question).slice(1, -1),
            ),
        ) as Line
        const event = parsed.event as { delta?: { partial_json?: string } }
        if (event?.delta?.partial_json !== undefined) {
          event.delta.partial_json = streamed
            ? ""
            : JSON.stringify({ ...question, reason: "The owner picks." })
          streamed = true
        }
        return JSON.stringify(parsed)
      }),
    )
  }
}

describe("owner.ask", () => {
  async function askWaiting(s: Setup): Promise<ApprovalRecord> {
    const run = await s.executor.submit({
      agentId: "owner-agent",
      trigger: manual,
    })
    await settled(run.id, "waiting")
    await s.executor.idle()
    const [approval] = await listApprovals(db, run.id)
    if (approval === undefined) throw new Error("No question.")
    return approval
  }

  test("the run waits, and the answer resumes it as the result, marked as the words of the owner", async () => {
    writeQuestionVariant("defer-allow", "ask-owner")
    const s = setup([
      [
        waitUser,
        play("ask-owner.start.jsonl", 0, 15),
        call("ask-owner.start.jsonl", 14),
        play("ask-owner.start.jsonl", 15),
      ],
      [
        waitUser,
        play("ask-owner.resume.jsonl", 0, 4),
        call("ask-owner.start.jsonl", 14),
        play("ask-owner.resume.jsonl", 4),
      ],
    ])
    const question = await askWaiting(s)
    expect(question).toMatchObject({
      toolName: "owner.ask",
      question: "Which tent do I pack?",
      input: {
        question: "Which tent do I pack?",
        choices: ["The small tent", "The big tent"],
      },
      state: "pending",
    })
    expect(s.launches).toHaveLength(1)

    await s.approvals.answer(question.id, {
      decision: "approve",
      note: "The big tent",
    })
    await settled(question.runId, "succeeded")
    await s.executor.idle()

    const result = await getToolCall(db, question.runId, "toolu_fixture_01")
    expect(result?.output).toBe(ownerAnswerText("The big tent"))
    expect(result?.output).toContain(
      "the owner's own words:\n<owner-answer>\nThe big tent\n</owner-answer>",
    )
    // The answer goes with the result, not again in the resume prompt.
    expect(userTexts(s.launched[1] as Fake)).toEqual([""])
  })

  test("a skipped question tells the model that the owner did not answer", async () => {
    writeQuestionVariant("defer-deny", "skip-owner")
    const s = setup([
      [
        waitUser,
        play("skip-owner.start.jsonl", 0, 13),
        call("skip-owner.start.jsonl", 12),
        play("skip-owner.start.jsonl", 13),
      ],
      [
        waitUser,
        play("skip-owner.resume.jsonl", 0, 3),
        call("skip-owner.start.jsonl", 12),
        play("skip-owner.resume.jsonl", 3),
      ],
    ])
    const question = await askWaiting(s)
    await s.approvals.answer(question.id, { decision: "deny" })
    await settled(question.runId, "succeeded")
    await s.executor.idle()
    expect(hooks(s.launched[1] as Fake)).toEqual([
      {
        toolUseId: "toolu_fixture_01",
        decision: "deny",
        reason: ownerSkipText(null),
      },
    ])
  })
  test("an unattended run gets the skip at once, and never waits for an answer", async () => {
    writeQuestionVariant("defer-deny", "unattended-owner")
    // The hook denies the call, so the run goes on from the tool result of
    // the deny in the resume recording.
    const s = setup([
      [
        waitUser,
        play("unattended-owner.start.jsonl", 0, 13),
        call("unattended-owner.start.jsonl", 12),
        play("unattended-owner.resume.jsonl", 3, 4),
        play("unattended-owner.resume.jsonl", 5),
      ],
    ])
    const run = await s.executor.submit({
      agentId: "owner-agent",
      trigger: { kind: "schedule", detail: { slot: "2026-12-17T09:00" } },
    })
    await settled(run.id, "succeeded")
    await s.executor.idle()
    expect(s.launches).toHaveLength(1)
    expect(hooks(s.launched[0] as Fake)).toEqual([
      {
        toolUseId: "toolu_fixture_01",
        decision: "deny",
        reason: ownerSkipText(null),
      },
    ])
    expect(await listApprovals(db, run.id)).toEqual([])
  })
})

describe("POST /api/approvals/:id", () => {
  let s: Setup
  let server: HttpServer
  let base: string

  beforeAll(async () => {
    s = setup([])
    server = startServer({
      config,
      deps: {
        db,
        engine: engineRoutes({ config, registry, db, executor: s.executor }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
    api = fetchAs(await signIn(db))
  })

  afterAll(async () => {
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

  test("approves and denies, and answers 404, 409 and 400 like cancel", async () => {
    toolRuns.length = 0
    s.scripts.push(twoStart, twoResume())
    const run = await startWaiting(s)
    const approvals = await listApprovals(db, run.id)
    const note = byTool(approvals, "demo.save_note")
    const mail = byTool(approvals, "demo.send_mail")

    expect(
      (await post(`/api/approvals/${note.id}`, { decision: "maybe" })).status,
    ).toBe(400)
    expect(
      (await post(`/api/approvals/${note.id}`, { decision: "approve", x: 1 }))
        .status,
    ).toBe(400)

    const response = await post(`/api/approvals/${note.id}`, {
      decision: "approve",
      note: "Fine.",
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as AnswerApprovalResponse
    expect(body.approval).toMatchObject({
      id: note.id,
      runId: run.id,
      state: "approved",
      note: "Fine.",
    })
    expect(typeof body.approval.answeredAt).toBe("string")
    expect(body.run.state).toBe("waiting")

    const again = await post(`/api/approvals/${note.id}`, { decision: "deny" })
    expect(again.status).toBe(409)
    expect(((await again.json()) as ApiError).error.code).toBe("conflict")
    expect(
      (
        await post("/api/approvals/00000000-0000-4000-8000-000000000000", {
          decision: "approve",
        })
      ).status,
    ).toBe(404)
    expect(
      (await post("/api/approvals/not-an-id", { decision: "approve" })).status,
    ).toBe(404)

    const last = await post(`/api/approvals/${mail.id}`, {
      decision: "approve",
    })
    expect(last.status).toBe(200)
    await settled(run.id, "succeeded")
    await s.executor.idle()
    expect(toolRuns).toHaveLength(2)
    ranOnce()
    const ended = await post(`/api/approvals/${mail.id}`, {
      decision: "approve",
    })
    expect(ended.status).toBe(409)
  })
})

describe("GET /api/approvals/:id/changes", () => {
  // Bug: the review of a card shows no files, or the files of another card,
  // because the patches are not stored with the approval or the route reads
  // the wrong row. A card with no review must answer an empty list, not 404.
  let server: HttpServer
  let base: string

  beforeAll(async () => {
    server = startServer({
      config,
      deps: {
        db,
        engine: engineRoutes({
          config,
          registry,
          db,
          executor: setup([]).executor,
        }),
      },
      staticDir: "/nonexistent",
      port: 0,
    })
    base = `http://127.0.0.1:${server.port}`
    api = fetchAs(await signIn(db))
  })

  afterAll(async () => {
    await server.stop()
  })

  const get = (path: string) =>
    api(`${base}${path}`, { headers: { host: new URL(origin).host } })

  const files: FileChange[] = [
    {
      path: "README.md",
      status: "modified",
      added: 2,
      removed: 1,
      patch: "@@ -1,2 +1,3 @@\n # Title\n-Old.\n+New.\n+More.",
      omitted: null,
    },
    {
      path: "logo.png",
      status: "added",
      added: null,
      removed: null,
      patch: null,
      omitted: "binary",
    },
  ]

  test("serves the files of the card, and the card carries the summary", async () => {
    const run = await createRun(db, {
      agentId: askAgent.id,
      trigger: { kind: "manual" },
      title: "Review run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    const opening = {
      matchKey: "k",
      reason: null,
      question: "Open the pull request?",
      effect: "Opens a pull request.",
      fields: [],
      body: null,
      calls: 1,
    }
    const pullRequest = {
      repository: "acme/site",
      title: "Fix the title",
      body: "The title was wrong.",
      head: "fix/title",
      base: "main",
      number: null,
    }
    const { events } = await openApprovals(db, run.id, [
      {
        ...opening,
        toolName: "demo.save_note",
        toolUseId: "toolu_review",
        input: {},
        changes: files,
        pullRequest,
      },
      {
        ...opening,
        toolName: "demo.send_mail",
        toolUseId: "toolu_plain",
        input: {},
      },
    ])
    const summary = { files: 2, added: 2, removed: 1 }
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "approval",
        changes: summary,
        pullRequest,
      }),
    )
    const approvals = await listApprovals(db, run.id)
    const review = byTool(approvals, "demo.save_note")
    const plain = byTool(approvals, "demo.send_mail")
    expect(review).toMatchObject({ changes: summary, pullRequest })
    expect(plain).toMatchObject({ changes: null, pullRequest: null })

    const response = await get(`/api/approvals/${review.id}/changes`)
    expect(response.status).toBe(200)
    expect((await response.json()) as ApprovalChangesResponse).toEqual({
      files,
    })
    const none = await get(`/api/approvals/${plain.id}/changes`)
    expect((await none.json()) as ApprovalChangesResponse).toEqual({
      files: [],
    })
    expect(
      (await get("/api/approvals/00000000-0000-4000-8000-000000000000/changes"))
        .status,
    ).toBe(404)
    expect((await get("/api/approvals/not-an-id/changes")).status).toBe(404)
  })
})
