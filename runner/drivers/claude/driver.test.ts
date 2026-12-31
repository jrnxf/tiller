import {
  query as sdkQuery,
  type PostModelSwitchHookInput,
  type SDKConversationResetMessage,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk"
// The door of the list alone: the client index holds browser code, and the
// runner has no DOM types.
import {
  CLAUDE_PROVIDER,
  modelLabelOf,
} from "@jrnxf/tiller/chat/client/providers"
// The Claude driver on the recordings of tests/fixtures/sdk, through a fake
// query() of the SDK (./fake-query.ts).
import {
  deltaEventSchema,
  resultEventSchema,
  storedEventBodySchema,
  type AttachmentRef,
} from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { unwritableCall } from "../../thread/cut"
import { driverContract, recordingSink, type DriverScenario } from "../contract"
import { turnTools } from "../fake-tool-server"
import { claudeModels, claudeModes } from "./choices"
import { defaultModelName } from "./default-model"
import {
  ASK_TOOL,
  DataFolderRefused,
  denyWrite,
  isClaudeData,
  makeClaudeDriver,
  SKIPPED_MESSAGE,
  SKIPPED_ONE_ANSWER,
  type ClaudeData,
  type ClaudeThreadOptions,
} from "./driver"
import { fakeQuery, load, recordings, type Play } from "./fake-query"
import { isReadBack } from "./input"
import { denyLaterRun, readCheckoutDeny } from "./later-run"
import { makeThreadHome, ThreadHomeRefused } from "./thread-home"

import type {
  ApprovalReply,
  DriverFile,
  DriverSink,
  QuestionAnswer,
} from "../../queue/types"

// A folder that does not exist, for the drivers whose folders the test
// never makes. The driver opens its folders, and on a Mac `/home` is an
// autofs mount: when the automounter sticks, an open of /home blocks the
// whole test file.
const FAKE_HOME = join(tmpdir(), "tiller-driver-test-no-such-home")

// The session of the recordings, and a saved one that differs from it.
const fixtureSession = "00000000-0000-4000-8000-000000000001"
const savedSession = "00000000-0000-4000-8000-000000000009"
const savedData = { sessionId: savedSession, nextStep: 3 }

const steerTool = load("steer-tool")
const steerHeldAt = steerTool.findIndex(
  (m) => m.type === "user" && !isReadBack(m),
)
const toolCall = load("tool-call")
// The tool runs between its call and the first tool result.
const toolHeldAt = toolCall.findIndex((message) => message.type === "user")
const heldTool = { messages: toolCall, holdAt: toolHeldAt }
const toolUseID = "toolu_fixture_01"
// A server in the background, then a second turn that fetches its page.
const liveQuery = load("live-query")
const liveQueryFirstEnd = liveQuery.findIndex((m) => m.type === "result")
const liveQueryTaskEnd = liveQuery.findIndex(
  (m) => m.type === "system" && m.subtype === "task_updated",
)
const liveQueryTasksAt = liveQuery.findIndex(
  (m) => m.type === "system" && m.subtype === "background_tasks_changed",
)

/** Turn 1 of live-query, with its task list changed. */
function turnOne(tasks?: Record<string, unknown>[]): SDKMessage[] {
  return liveQuery
    .slice(0, liveQueryFirstEnd + 1)
    .map((m, i) =>
      i === liveQueryTasksAt && tasks !== undefined
        ? ({ ...m, tasks } as SDKMessage)
        : m,
    )
}

const shellTask = {
  task_id: "s1",
  task_type: "local_bash",
  description: "server",
}
const agentTask = {
  task_id: "a1",
  task_type: "local_agent",
  subagent_type: "general-purpose",
  description: "explore",
}
const taskTurn = load("task-turn")
const taskTurnFirstEnd = taskTurn.findIndex((m) => m.type === "result")
/** The first model call of the task turn. */
const taskTurnCall = taskTurn.findIndex(
  (m, i) => i > taskTurnFirstEnd && m.type === "stream_event",
)
const taskTurnShell = "bg183bq00"

/** The turn that the driver began by itself, at the first `begin`. */
async function beganTurn(record: ReturnType<typeof recordingSink>) {
  for (let i = 0; i < 200; i += 1) {
    const begin = record.calls.find((c) => c.kind === "begin")
    if (begin?.kind === "begin") return begin.turn
    await tick()
  }
  throw new Error("The driver began no turn.")
}
const toolName = "mcp__demo__read_note"

// The input of an AskUserQuestion call, in the shape of the Agent SDK.
const askInput = {
  questions: [
    {
      question: "Which library should format the dates?",
      header: "Library",
      options: [
        { label: "date-fns", description: "Small, one function per import." },
        { label: "Temporal", description: "The new built-in API." },
      ],
      multiSelect: false,
    },
    {
      question: "Which checks should run?",
      header: "Checks",
      options: [
        { label: "Lint", description: "oxlint." },
        { label: "Tests", description: "bun test." },
        { label: "Types", description: "tsc." },
      ],
      multiSelect: true,
    },
  ],
}

function playOf(scenario: DriverScenario): Play {
  switch (scenario) {
    case "answer":
    case "resume":
      return { messages: load("text") }
    case "tool-held":
      return { messages: steerTool, holdAt: steerHeldAt }
    case "silent":
      return { messages: load("text"), holdAt: 0, quiet: true }
    case "approval":
      return {
        messages: toolCall,
        ask: { at: toolHeldAt, toolName, toolUseID },
      }
    case "process-held":
      return heldTool
  }
}

/**
 * The Claude driver of the `process-held` case: the SDK starts its process
 * through the spawn of the driver, and that process is a `sleep` that does
 * not exit when its input closes.
 */
function startsProcess(sink: DriverSink, records: string | undefined) {
  const fake = fakeQuery([playOf("process-held")])
  const driver = makeClaudeDriver({
    sink,
    cwd: join(FAKE_HOME, "project"),
    projectSettings: () => true,
    dataFolder: join(FAKE_HOME, "data"),
    options: () => ({}),
    now: () => 0,
    exitGraceMs: 20,
    readBackGraceMs: 50,
    ...(records === undefined ? {} : { records }),
    query: (params) => {
      params.options?.spawnClaudeCodeProcess?.({
        command: "sleep",
        args: ["30"],
        env: { ...process.env },
        signal: new AbortController().signal,
      })
      return fake.query(params)
    },
  })
  return { fake, driver }
}

function make(
  plays: Play[],
  sink: DriverSink,
  options: ClaudeThreadOptions = {},
  data?: typeof savedData,
  exitGraceMs = 20,
) {
  const fake = fakeQuery(plays)
  const driver = makeClaudeDriver({
    sink,
    cwd: join(FAKE_HOME, "project"),
    projectSettings: () => true,
    dataFolder: join(FAKE_HOME, "data"),
    options: () => options,
    query: fake.query,
    now: () => 0,
    // A next turn waits this long for an open query to end by itself.
    exitGraceMs,
    readBackGraceMs: 50,
    ...(data === undefined ? {} : { data }),
  })
  return { fake, driver }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** An image with its copy, as the host gives it to the driver. */
function imageFile(name: string, bytes: Uint8Array): DriverFile {
  const id = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
  return {
    id,
    name,
    kind: "image",
    bytes: bytes.byteLength,
    path: `/home/user/Library/Application Support/tiller/threads/t/files/${id.slice(0, 12)}/${name}`,
    mediaType: "image/png",
    width: 16,
    height: 16,
    read: async () => bytes,
  }
}

/** A draft with files, and the refs of the files. */
function withFiles(id: string, text: string, files: DriverFile[]) {
  const attachments = files.map(({ id, name, kind, bytes }) => ({
    id,
    name,
    kind,
    bytes,
  }))
  return { id, text, attachments, files }
}

/** The text recording with another answer. */
function withAnswer(
  messages: SDKMessage[],
  change: Record<string, unknown>,
): SDKMessage[] {
  return messages.map((message) =>
    message.type === "result"
      ? ({ ...message, ...change } as SDKMessage)
      : message,
  )
}

driverContract("the Claude driver", (scenario, sink, context) => {
  const { fake, driver } =
    scenario === "process-held"
      ? startsProcess(sink, context?.records)
      : make([playOf(scenario)], sink)
  return {
    driver,
    release: () => fake.release(),
    held: () => fake.held(),
    data: savedData,
  }
})

const textOf = (message: SDKUserMessage | undefined) => message?.message.content

describe("the Claude driver", () => {
  // Bug: a command prints a key of the environment, and the thread keeps it.
  test("the output of a tool holds no secret of the environment", async () => {
    process.env["CLAUDE_TEST_TOKEN"] = "eggs, milk, bread"
    try {
      const record = recordingSink()
      const { driver } = make([{ messages: toolCall }], record.sink)
      await driver.start("turn-1", { id: "d1", text: "Read the note." })
      await record.ended("turn-1")
      const outputs = record.calls.flatMap((call) =>
        call.kind === "event" && call.event.type === "tool.result"
          ? [call.event.output]
          : [],
      )
      expect(outputs).toEqual(["Note groceries: [redacted]."])
    } finally {
      delete process.env["CLAUDE_TEST_TOKEN"]
    }
  })

  // Bug: a steer during a tool call waits for the next turn, so the model
  // ends the turn without it.
  // The recording steer-tool: Claude Code reads the steer back after the
  // tool result, and takes it into the model call after it.
  test("a steer during a tool call reaches the model after the turn", async () => {
    const record = recordingSink()
    const { fake, driver } = make([playOf("tool-held")], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The steer is in the input of the running query, before its result,
    // with priority "next": Claude Code takes it into the next model call.
    const [call] = fake.calls
    expect(fake.calls).toHaveLength(1)
    expect(call?.played).toBe(steerHeldAt)
    expect(call?.prompts).toHaveLength(2)
    expect(textOf(call?.prompts[1])).toBe("Then say bye.")
    expect(call?.prompts[1]?.priority).toBe("next")
    fake.release()
    const outcome = await record.ended("turn-1")
    expect(outcome.result.status).toBe("success")
    expect(call?.interrupts).toBe(0)
  })

  // Bug: a fresh turn goes into the live query, or resumes the saved session,
  // so the run of an automation reads each run before it. The steps of a
  // thread must still not repeat: a note names one by its number.
  test("a fresh Claude session run sees the turns of the run before it", async () => {
    const record = recordingSink()
    const live = { messages: turnOne(), holdAt: turnOne().length }
    const { fake, driver } = make(
      [live, { messages: load("text") }, { messages: load("text") }],
      record.sink,
      {},
      savedData,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await driver.start(
      "turn-2",
      { id: "d2", text: "Check the deploy." },
      { session: "fresh" },
    )
    await record.ended("turn-2")
    await driver.start("turn-3", { id: "d3", text: "And now?" })
    await record.ended("turn-3")

    expect(fake.calls.map((call) => call.options.resume)).toEqual([
      savedSession,
      undefined,
      fixtureSession,
    ])
    expect(fake.most).toBe(1)
    // The owner reads why the server of the first run stopped.
    expect(
      record.calls.find((call) => call.kind === "tasksEnded"),
    ).toMatchObject({ ended: { reason: "session" } })
    const steps = record.calls.flatMap((call) =>
      call.kind === "event" && call.event.type === "step.start"
        ? [call.event.step]
        : [],
    )
    expect(new Set(steps).size).toBe(steps.length)
  })

  // Bug: a tool call that the owner denied runs all the same, or an abort
  // of the question while the approval waits lets the call run.
  test("a denied tool call runs the tool", async () => {
    const answers: ((reply: ApprovalReply) => void)[] = []
    const record = recordingSink(
      () => new Promise((resolve) => answers.push(resolve)),
    )
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")
    const step = record
      .eventsOf("turn-1")
      .find((event) => event.type === "step.start" && event.kind === "tool")
    const ask = (signal: AbortSignal) =>
      canUseTool(
        toolName,
        { name: "groceries" },
        { signal, toolUseID, requestId: "request-1" },
      )

    const denied = ask(new AbortController().signal)
    await record.asked()
    answers[0]?.({ answer: "deny", note: "Not that note." })
    expect(await denied).toEqual({
      behavior: "deny",
      message: "Not that note.",
      toolUseID,
    })
    expect(record.calls.find((call) => call.kind === "approval")).toMatchObject(
      {
        turn: "turn-1",
        request: {
          toolUseId: toolUseID,
          step: step?.type === "step.start" ? step.step : -1,
          input: { name: "groceries" },
          fields: [{ label: "name", value: "groceries", raw: true }],
        },
      },
    )

    // The CLI cancels the question: the call is denied with no answer.
    const abort = new AbortController()
    const waiting = ask(abort.signal)
    abort.abort()
    expect(await waiting).toMatchObject({ behavior: "deny", toolUseID })
    expect(answers).toHaveLength(2)
    fake.release()
    await record.ended("turn-1")
  })

  type Call = {
    command: string
    cwd?: string
    mode?: string
    input?: Record<string, unknown>
    facts?: Record<string, unknown>
  }
  /** A driver whose owner gives the lasting answer when a card has one. */
  async function thread() {
    const record = recordingSink(async (ask) => ({
      answer: ask.options?.some((option) => option.id === "always")
        ? { option: "always" }
        : "deny",
    }))
    const settings: ClaudeThreadOptions = {}
    const { fake, driver } = make([heldTool, heldTool], record.sink, settings)
    await driver.start("turn-1", { id: "d1", text: "Push it." })
    await fake.held()
    const { signal } = new AbortController()
    let calls = 0
    /** Claude Code tells the driver of each call before it runs. */
    const begin = async (
      id: string,
      tool: string,
      tool_input: Record<string, unknown>,
      at: Pick<Call, "cwd" | "mode">,
    ) => {
      const hooks = fake.calls.at(-1)?.options.hooks?.PreToolUse ?? []
      for (const { matcher, hooks: own } of hooks) {
        if (matcher !== undefined && !new RegExp(matcher).test(tool)) continue
        for (const hook of own) {
          await hook(
            {
              hook_event_name: "PreToolUse",
              session_id: savedSession,
              transcript_path: "",
              cwd: at.cwd ?? "/repo",
              permission_mode: at.mode ?? "default",
              tool_name: tool,
              tool_use_id: id,
              tool_input,
            },
            id,
            { signal },
          )
        }
      }
    }
    /** One edit that Claude Code makes with no card. */
    const edit = (mode: string) => begin("toolu_edit", "Edit", {}, { mode })
    /** Runs one call: the buttons of its card, or null with no card. */
    const run = async ({ command, input, facts, ...at }: Call) => {
      calls += 1
      const id = `toolu_${calls}`
      const tool_input = { command, description: "Push", ...input }
      const options = fake.calls.at(-1)?.options
      const canUseTool = options?.canUseTool
      if (canUseTool === undefined)
        throw new Error("The query has no canUseTool.")
      await begin(id, "Bash", tool_input, at)
      const before = record.calls.length
      const result = await canUseTool("Bash", tool_input, {
        signal,
        toolUseID: id,
        requestId: id,
        description: "Push",
        decisionReason: "This command requires approval",
        ...facts,
      })
      // What runs is what the card showed.
      if (result?.behavior === "allow") {
        expect(result.updatedInput).toEqual(tool_input)
      }
      const card = record.calls
        .slice(before)
        .find((call) => call.kind === "approval")
      if (card?.kind !== "approval") {
        expect(result?.behavior).toBe("allow")
        return null
      }
      return card.request.options?.map((option) => option.label) ?? []
    }
    const end = async () => {
      fake.release()
      await record.ended("turn-1")
    }
    return { run, edit, end, fake, driver, settings }
  }
  const buttons = ["Approve", "Always allow `git push` here", "Deny"]

  // Bug: "Always allow `git push` here" lets through a call that its button
  // does not name, or lives on after the thread or a restart of the runner.
  test("a lasting grant answers a call that its button does not name", async () => {
    const first = await thread()
    expect(await first.run({ command: "git push origin main" })).toEqual(
      buttons,
    )
    expect(await first.run({ command: "git push origin next" })).toBeNull()
    expect(await first.run({ command: "git push 2>&1" })).toBeNull()

    // Each of these asks again, with no lasting answer.
    const others: Call[] = [
      { command: "git push && rm -rf build" },
      { command: "git push 2>&1 | sh" },
      { command: "git push 2>&1; rm -rf build" },
      { command: "git push 2>&1 > log" },
      { command: "git push --force 2>&1" },
      { command: "git push", mode: "plan" },
      { command: "git push", input: { dangerouslyDisableSandbox: true } },
      { command: "git push", input: { run_in_background: true } },
      { command: "git push", input: { a_new_key: "x" } },
      { command: "git push", facts: { blockedPath: "/etc" } },
      { command: "git push", facts: { a_new_mark: "x" } },
      { command: "git push", facts: { decisionReason: "An ask rule." } },
    ]
    for (const call of others) {
      expect({ call, card: await first.run(call) }).toEqual({ call, card: [] })
    }
    // Another folder can be another repository, so it gets its own answer.
    expect(await first.run({ command: "git push", cwd: "/repo/sub" })).toEqual(
      buttons,
    )

    // The card says that the grant ends with the thread: a stop, another
    // model and a new session of the agent keep it.
    await first.driver.stop("turn-1")
    first.settings.model = "claude-haiku-4-5"
    await first.driver.start(
      "turn-2",
      { id: "d2", text: "Push again." },
      { session: "fresh" },
    )
    await first.fake.held()
    expect(first.fake.calls).toHaveLength(2)
    expect(await first.run({ command: "git push origin main" })).toBeNull()
    await first.driver.stop("turn-2")

    // A restart makes a new driver, and the grant is in no file.
    const second = await thread()
    expect(await second.run({ command: "git push 2>&1" })).toEqual(buttons)
    expect(await second.run({ command: "git push origin main" })).toBeNull()
    await second.end()
  })

  // Bug: the owner always allows `git push`, Claude changes the script of the
  // push hook with no card, and the next push runs that script with no card.
  test("a lasting push grant runs a hook that Claude changed with no card", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "push-hook-"))
    const made = Bun.spawnSync(["git", "init", "-q", cwd])
    expect(made.success).toBe(true)
    const own = (key: string, value: string) =>
      Bun.spawnSync(["git", "-C", cwd, "config", key, value])
    const command = "git push origin main"
    const before = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = "/dev/null"
    try {
      const { run, edit, end, driver, settings } = await thread()
      const push = (mode: string) => run({ command, cwd, mode })

      // With no hook, the grant holds in each mode.
      expect(await push("acceptEdits")).toEqual(buttons)
      expect(await push("acceptEdits")).toBeNull()

      // A hook appears: that grant answers no push, in no mode.
      own("hook.check.command", "./check.sh")
      own("hook.check.event", "pre-push")
      expect(await push("acceptEdits")).toEqual([])
      expect(await push("auto")).toEqual([])
      // A push in another form gets no button. A command with no push does.
      for (const [command, offers] of [
        [`git -C ${cwd} push`, false],
        ["git push --recurse-submodules=on-demand", false],
        ["timeout 60 git push origin main", false],
        ["timeout 60 git stash push", true],
        ["git commit -m push", true],
      ] as const) {
        const card = await run({ command, cwd, mode: "auto" })
        expect({ command, offers: card?.length !== 0 }).toEqual({
          command,
          offers,
        })
      }
      expect(await push("default")).toEqual(buttons)

      // In Ask, the owner sees each edit, so the new grant holds until Claude
      // could edit with no card.
      expect(await push("default")).toBeNull()
      await edit("acceptEdits")
      expect(await push("default")).toEqual(buttons)

      // The owner takes Accept edits and goes back to Ask while an edit is
      // open: Claude Code can run that edit with no card and with no new call.
      expect(await push("default")).toBeNull()
      settings.mode = "acceptEdits"
      await driver.optionsChanged?.()
      settings.mode = "default"
      await driver.optionsChanged?.()
      expect(await push("default")).toEqual(buttons)
      await end()
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = before
      rmSync(cwd, { recursive: true })
    }
  })

  // Bug: a call with a deep input froze the runner for seconds while it made
  // the card, and then the call failed with no reason and no card.
  test("a deep input of a tool call freezes the runner", async () => {
    const record = recordingSink()
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")
    const levels = 20_000
    const deep: unknown = JSON.parse(
      '{"a":'.repeat(levels) + "1" + "}".repeat(levels),
    )

    expect(
      await canUseTool(
        toolName,
        { deep },
        {
          signal: new AbortController().signal,
          toolUseID,
          requestId: "request-1",
        },
      ),
    ).toEqual({
      behavior: "deny",
      message: unwritableCall(toolName),
      toolUseID,
    })
    expect(record.calls.some((call) => call.kind === "approval")).toBe(false)
    fake.release()
    await record.ended("turn-1")
  })

  // Bug: the agent reads no answer, or an answer under the wrong question,
  // or a skip as a choice that the owner never made.
  test("the answer of the owner reaches the agent as the SDK reads it", async () => {
    const replies: ((answer: QuestionAnswer) => void)[] = []
    const record = recordingSink(
      undefined,
      () => new Promise((resolve) => replies.push(resolve)),
    )
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")
    const ask = (input: Record<string, unknown>) =>
      canUseTool(ASK_TOOL, input, {
        signal: new AbortController().signal,
        toolUseID,
        requestId: "request-1",
      })

    const answered = ask(askInput)
    await record.asked()
    replies[0]?.({
      answers: [{ text: "Luxon" }, { labels: ["Lint", "Types"] }],
    })
    // The answers go by the text of each question, as the SDK docs say,
    // and the labels of a multiple choice join with ", ".
    expect(await answered).toEqual({
      behavior: "allow",
      updatedInput: {
        ...askInput,
        answers: {
          "Which library should format the dates?": "Luxon",
          "Which checks should run?": "Lint, Types",
        },
      },
      toolUseID,
    })
    expect(record.calls.find((c) => c.kind === "question")).toMatchObject({
      turn: "turn-1",
      request: { toolUseId: toolUseID, questions: askInput.questions },
    })

    const skipped = ask(askInput)
    await new Promise((resolve) => setTimeout(resolve, 0))
    replies[1]?.("skip")
    expect(await skipped).toEqual({
      behavior: "deny",
      message: SKIPPED_MESSAGE,
      toolUseID,
    })

    // An input that the owner cannot answer gets a deny, with no card.
    expect(await ask({ questions: [] })).toMatchObject({ behavior: "deny" })
    expect(replies).toHaveLength(2)
    fake.release()
    await record.ended("turn-1")
  })

  // Bug: the owner skips one question of a card and answers the other, and
  // the agent reads no answer, or a choice the owner never made, for the
  // skipped one.
  test("a skip of one question reaches the agent beside the other answer", async () => {
    const record = recordingSink(undefined, () =>
      Promise.resolve({
        answers: [{ skipped: true as const }, { labels: ["Tests"] }],
      }),
    )
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")

    expect(
      await canUseTool(ASK_TOOL, askInput, {
        signal: new AbortController().signal,
        toolUseID,
        requestId: "request-1",
      }),
    ).toEqual({
      behavior: "allow",
      updatedInput: {
        ...askInput,
        answers: {
          "Which library should format the dates?": SKIPPED_ONE_ANSWER,
          "Which checks should run?": "Tests",
        },
      },
      toolUseID,
    })
    fake.release()
    await record.ended("turn-1")
  })

  // Bug: a stop while the question waits leaves the agent waiting, so the
  // turn never ends and the thread host waits on itself.
  test("a stop while a question waits ends the turn one time", async () => {
    const record = recordingSink(undefined, () => new Promise(() => {}))
    const { driver } = make(
      [
        {
          messages: toolCall,
          ask: {
            at: toolHeldAt,
            toolName: ASK_TOOL,
            toolUseID,
            input: askInput,
          },
        },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await record.asked()
    expect(record.calls.at(-1)?.kind).toBe("question")
    await driver.stop("turn-1")
    const outcome = await record.ended("turn-1")
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(outcome.result.status).toBe("error")
    expect(record.endsOf("turn-1")).toHaveLength(1)
  })

  // Bug: the driver ended Claude Code at the first message after the
  // result, and the dev server that the agent started in the background
  // died with it. A next message also started a second Claude Code on the
  // same session, and the cost of the second turn counted the first again.
  test("a message while a task lives goes into the same Claude Code", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: liveQuery }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    expect((await record.ended("turn-1")).result.text).toBe("started")
    const [call] = fake.calls

    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    const outcome = await record.ended("turn-2")
    expect(outcome.result.status).toBe("success")
    expect(outcome.result.text).toBe("200")
    expect(fake.calls).toHaveLength(1)
    expect(fake.most).toBe(1)
    expect(textOf(call?.prompts[1])).toBe("Fetch the page.")
    // The cost of the second turn alone: the total of the query less the
    // total at the end of the first turn.
    const cost = record
      .eventsOf("turn-2")
      .flatMap((event) => (event.type === "cost" ? [event.queryCostUsd] : []))
    expect(cost).toHaveLength(1)
    expect(cost[0]).toBeCloseTo(0.00068165 - 0.00051393, 8)
    const steps = (turn: string) =>
      record
        .eventsOf(turn)
        .flatMap((event) => (event.type === "step.start" ? [event.step] : []))
    expect(Math.min(...steps("turn-2"))).toBeGreaterThan(
      Math.max(...steps("turn-1")),
    )
  })

  // Bug: a cancel of a turn ended Claude Code, and the dev server that an
  // earlier turn started died with it.
  test("a cancel of a turn leaves the dev server running", async () => {
    const record = recordingSink()
    // The server lives on: the recording stops before the task ends.
    const messages = liveQuery.slice(0, liveQueryTaskEnd)
    const holdAt = messages.findIndex(
      (message, index) =>
        index > liveQueryFirstEnd &&
        message.type === "user" &&
        !isReadBack(message),
    )
    const { fake, driver } = make([{ messages, holdAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    await fake.held()
    await driver.stop("turn-2")
    expect((await record.ended("turn-2")).result.status).toBe("error")
    const [call] = fake.calls
    expect(call?.interrupts).toBe(1)
    expect(call?.options.abortController?.signal.aborted).toBe(false)

    // A delete of the thread ends the server with Claude Code.
    await driver.endTasks()
    expect(call?.options.abortController?.signal.aborted).toBe(true)
    expect(fake.calls).toHaveLength(1)
  })

  // Bug: a stop of a turn that waits for the exit of the Claude Code before
  // it (one that stays open after its input closed) waited for the whole
  // exit grace.
  test("a stop of a turn that waits behind an open query ends at once", async () => {
    const text = load("text")
    const record = recordingSink()
    const { fake, driver } = make(
      [
        { messages: text, holdAt: text.length, quiet: true },
        { messages: text },
      ],
      record.sink,
      {},
      undefined,
      60_000,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await fake.held()
    await tick()
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    const stopped = driver.stop("turn-2").then(() => "stopped")
    const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
    expect(await Promise.race([stopped, late])).toBe("stopped")
    expect(fake.calls).toHaveLength(1)
  })

  // Bug: Claude Code starts a turn of its own when a shell in the
  // background ends, after the turn of the thread ended at its result. In
  // acceptEdits or bypassPermissions that turn can run tools with no
  // approval, and the driver dropped it unseen (runner issue 16).
  test("the end of a shell starts a task turn with its own run.start", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: taskTurn }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    expect((await record.ended("turn-1")).result.text).toBe("started")
    const task = await beganTurn(record)
    const outcome = await record.ended(task)
    expect(outcome.result.text).toBe("finished")
    expect(record.eventsOf(task)[0]).toMatchObject({ type: "run.start" })
    const [call] = fake.calls
    expect(call?.interrupts).toBe(0)
    expect(record.endsOf("turn-1")).toHaveLength(1)
    // The summary shows the shell while it runs, and not after it.
    const lists = record.calls.flatMap((c) =>
      c.kind === "tasks" ? [c.list] : [],
    )
    expect(lists).toEqual([
      [
        {
          id: taskTurnShell,
          kind: "shell",
          description: "sleep 3; echo done",
          startedAt: 0,
        },
      ],
      [],
    ])
  })

  // Bug: the thread said "A background task ended." and could not say which
  // one, as the driver told the host nothing of the notice of the agent.
  test("a task that ended tells its command and its exit code", async () => {
    const record = recordingSink()
    const { driver } = make([{ messages: taskTurn }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended(await beganTurn(record))
    expect(record.calls.filter((c) => c.kind === "taskEnded")).toMatchObject([
      {
        ended: {
          task: taskTurnShell,
          kind: "shell",
          status: "completed",
          description: "sleep 3; echo done",
          command: "sleep 3; echo done",
          exitCode: 0,
          output: null,
        },
      },
    ])
  })

  // Bug: only "(exit code 0)" was read, so a failed task had no exit code.
  test.each([
    ["failed", 'Background command "bun test" failed with exit code 1', 1],
    ["completed", 'Command "grep x" completed (exit code 1: no matches)', 1],
    ["completed", 'Agent "review" came to rest', null],
  ])(
    "the notice of a %s task gives its exit code: %s",
    async (status, summary, exitCode) => {
      const record = recordingSink()
      const messages = taskTurn.map((m) =>
        m.type === "system" && m.subtype === "task_notification"
          ? ({ ...m, status, summary } as typeof m)
          : m,
      )
      const { driver } = make([{ messages }], record.sink)
      await driver.start("turn-1", { id: "d1", text: "Run sleep." })
      await record.ended(await beganTurn(record))
      expect(record.calls.filter((c) => c.kind === "taskEnded")).toMatchObject([
        { ended: { status, exitCode } },
      ])
    },
  )

  // Bug: a task turn that runs a tool in a guarded mode got a deny, or ran
  // it before the queue took the turn, with no card for the owner (runner
  // issue 16).
  test("a task turn asks the owner for a tool only after the queue takes it", async () => {
    let take: (taken: boolean) => void = () => undefined
    const taken = new Promise<boolean>((resolve) => (take = resolve))
    const record = recordingSink(undefined, undefined, () => taken)
    const ask = { at: taskTurnCall + 2, toolName, toolUseID: "toolu_task" }
    const { driver } = make([{ messages: taskTurn, ask }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    const task = await beganTurn(record)
    for (let i = 0; i < 5; i += 1) await tick()
    // No card before the queue took the turn.
    expect(record.calls.some((c) => c.kind === "approval")).toBe(false)
    take(true)
    await record.asked()
    const asked = record.calls.find((c) => c.kind === "approval")
    expect(asked?.kind === "approval" && asked.turn).toBe(task)
    expect((await record.ended(task)).result.text).toBe("finished")
  })

  // Bug: task.stop had no way to stop one task: the interrupt of a cancel
  // ends the turn, and an abort ends every task (runner issue 16).
  test("a stop of one task stops that task, with no interrupt and no abort", async () => {
    const record = recordingSink()
    const { fake, driver } = make(
      [{ messages: taskTurn, holdAt: taskTurnFirstEnd + 1 }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    await driver.stopTask?.("unknown")
    await driver.stopTask?.(taskTurnShell)
    const [call] = fake.calls
    expect(call?.stoppedTasks).toEqual([taskTurnShell])
    expect(call?.interrupts).toBe(0)
    expect(call?.options.abortController?.signal.aborted).toBe(false)
    fake.release()
    await driver.endTasks()
  })

  // Bug: a stop that Claude Code took after the stop grace wrote no stop
  // line, and a stop sent again after one that hung never reached Claude
  // Code, so the owner could not stop the task (re-reviews of PR 929). Each
  // stop goes, gives its own answer, and the task gets one line.
  test("a stop sent again reaches Claude Code and writes no second line", async () => {
    const record = recordingSink()
    const answers = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
    ]
    let asked = 0
    const fake = fakeQuery([
      {
        messages: taskTurn,
        holdAt: taskTurnFirstEnd + 1,
        stopTask: () => {
          const answer = answers[asked]
          asked += 1
          return answer?.promise ?? Promise.resolve()
        },
      },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      projectSettings: () => true,
      dataFolder: "/home/user/data",
      options: () => ({}),
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    const hung = driver.stopTask?.(taskTurnShell)
    const refused = driver.stopTask?.(taskTurnShell)
    const again = driver.stopTask?.(taskTurnShell)
    expect(fake.calls[0]?.stoppedTasks).toEqual([
      taskTurnShell,
      taskTurnShell,
      taskTurnShell,
    ])
    answers[1]?.reject(new Error("refused"))
    expect(await refused).toBe(false)
    answers[2]?.resolve()
    expect(await again).toBe(true)
    answers[0]?.resolve()
    expect(await hung).toBe(true)
    expect(await driver.stopTask?.(taskTurnShell)).toBe(true)
    expect(record.calls.filter((c) => c.kind === "taskStopped")).toEqual([
      {
        kind: "taskStopped",
        stopped: {
          task: taskTurnShell,
          description: "sleep 3; echo done",
          command: "sleep 3; echo done",
          durationMs: 0,
          // The file of the recording is gone. That is no empty output.
          output: null,
        },
      },
    ])
    fake.release()
    await driver.endTasks()
  })

  // Bug: a task that ended by itself while its stop hung got a stop line
  // when the stop answered after, so the log said "You stopped" for a task
  // that completed (re-review of PR 929).
  test("a task that completes while its stop hangs gets no stop line", async () => {
    const record = recordingSink()
    const answer = Promise.withResolvers<void>()
    const fake = fakeQuery([
      {
        messages: taskTurn,
        holdAt: taskTurnFirstEnd + 1,
        stopTask: () => answer.promise,
      },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      projectSettings: () => true,
      dataFolder: "/home/user/data",
      options: () => ({}),
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    const hung = driver.stopTask?.(taskTurnShell)
    // The shell completes: its notice says `completed`, and the task turn
    // of Claude Code runs to its end.
    fake.release()
    const task = await beganTurn(record)
    await record.ended(task)
    answer.resolve()
    expect(await hung).toBe(true)
    expect(record.calls.some((c) => c.kind === "taskStopped")).toBe(false)
    await driver.endTasks()
  })

  // Bug: perTaskStopAffordance let a cancel spare a background subagent,
  // which ran on with no turn of the thread, in the mode it started in.
  test("a cancel ends a background subagent", async () => {
    const record = recordingSink()
    const { fake, driver } = make(
      [
        { messages: turnOne([agentTask]), holdAt: liveQueryFirstEnd - 4 },
        { messages: load("text") },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Explore." })
    await fake.held()
    await driver.stop("turn-1")
    expect((await record.ended("turn-1")).result.status).toBe("error")
    const [call] = fake.calls
    expect(call?.options.perTaskStopAffordance).toBeUndefined()
    // The interrupt killed the subagent, so Claude Code exited, and the
    // next message starts a new one.
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    expect((await record.ended("turn-2")).result.status).toBe("success")
    expect(fake.calls).toHaveLength(2)
    expect(fake.most).toBe(1)
  })

  // Bug: a message of a background subagent with no turn of the thread
  // read as a turn of Claude Code's own. The driver interrupted it and held
  // the next message of the owner for the stop grace (10s).
  test("a message of a background subagent never holds the next message", async () => {
    const record = recordingSink()
    const said = liveQuery[liveQueryFirstEnd - 4]
    if (said?.type !== "assistant") throw new Error("No assistant message.")
    const sub = { ...said, parent_tool_use_id: "toolu_bg" } as SDKMessage
    const messages = [...turnOne(), sub]
    const { fake, driver } = make(
      [{ messages, holdAt: messages.length, quiet: true }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await fake.held()
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    await tick()
    const [call] = fake.calls
    expect(call?.interrupts).toBe(0)
    expect(call?.prompts).toHaveLength(2)
    await driver.endTasks()
  })

  /** Turn 1, whose tool call starts a subagent in the background. */
  function backgroundTurn(tasks: Parameters<typeof turnOne>[0]) {
    const call = liveQuery.findIndex((m) => m.type === "assistant")
    return turnOne(tasks).map((m, i) => {
      if (i !== call || m.type !== "assistant") return m
      const content = m.message.content.map((c) =>
        c.type === "tool_use" ? { ...c, name: "Agent" } : c,
      )
      return { ...m, message: { ...m.message, content } } as SDKMessage
    })
  }

  // Bug: a stop of a turn that had its final result and waited only for a
  // background subagent got no interrupt result, as Claude Code was idle.
  // A shell kept the input open, so the turn hung for the stop grace, and
  // then the abort killed the shell too.
  test("a stop of a turn that waits for a background subagent ends at once", async () => {
    const record = recordingSink()
    const messages = backgroundTurn([shellTask, agentTask])
    const { fake, driver } = make(
      [{ messages, holdAt: messages.length, quiet: true }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Explore." })
    await fake.held()
    await tick()
    expect(record.endsOf("turn-1")).toHaveLength(0)
    const stopped = driver.stop("turn-1").then(() => "stopped")
    const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
    expect(await Promise.race([stopped, late])).toBe("stopped")
    expect((await record.ended("turn-1")).result.status).toBe("error")
    // The shell lives on.
    expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(false)
    await driver.endTasks()
  })

  // Bug: Claude Code died while a background subagent worked, and the turn
  // read as done, with no word of the lost subagent.
  test("a turn fails when Claude Code ends before its background subagent", async () => {
    const record = recordingSink()
    const messages = backgroundTurn([agentTask])
    const { driver } = make([{ messages, exit: true }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Explore." })
    const { result } = await record.ended("turn-1")
    expect(result.status).toBe("error")
    expect(result.errors).toEqual([
      "Claude Code ended before its subagent was done.",
    ])
    // The cost of the answer stays.
    expect(result.totalCostUsd).not.toBeNull()
  })

  // Bug: a message of the owner that the queue started while a task turn
  // waited for the queue ran beside that turn in one Claude Code. Its
  // steps belong to the turn of the message (runner spec 5.3, the
  // read-back rule).
  test("a message at the start of a task turn takes its steps", async () => {
    // The queue refuses the task turn: the message started first.
    let refuse: (taken: boolean) => void = () => undefined
    const refused = new Promise<boolean>((resolve) => (refuse = resolve))
    const record = recordingSink(undefined, undefined, () => refused)
    const messages = [...taskTurn, ...liveQuery.slice(liveQueryFirstEnd + 1)]
    // It stands still after the answer of the task turn, so the answer
    // waits with the turn for the queue.
    const answer = messages.findIndex(
      (m, i) => i > taskTurnCall && m.type === "assistant",
    )
    const { fake, driver } = make(
      [{ messages, holdAt: answer + 1 }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    const task = await beganTurn(record)
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    refuse(false)
    fake.release()
    expect((await record.ended("turn-2")).result.text).toBe("200")
    // The answer of the task turn shows in the turn of the message.
    expect(JSON.stringify(record.eventsOf("turn-2"))).toContain("finished")
    expect(record.eventsOf(task)).toEqual([])
    expect(record.endsOf(task)).toHaveLength(0)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.interrupts).toBe(0)
  })

  // Bug: an ambient task (a watcher that Claude Code starts by itself) is
  // not activity, but it kept Claude Code open after each turn for ever.
  test("an ambient task lets Claude Code exit after the turn", async () => {
    const record = recordingSink()
    const watcher = { ...shellTask, description: "watch", ambient: true }
    const first = turnOne([watcher])
    const { fake, driver } = make(
      [{ messages: first, holdAt: first.length }, { messages: load("text") }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(2)
  })

  // Bug: "Claude decides" (no mode) on a live process became the mode
  // default, not the default mode of the settings that a new process reads.
  test("a change to no mode starts a new process", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "acceptEdits" }
    const fake = fakeQuery([
      { messages: liveQuery },
      { messages: load("text") },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      projectSettings: () => true,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = {}
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(2)
    expect(fake.most).toBe(1)
    expect(fake.calls[0]?.changes).toEqual([])
    expect(fake.calls[1]?.options.permissionMode).toBeUndefined()
  })

  // Bug: Claude Code that its settings start in plan (defaultMode) reports
  // the mode that it leaves plan for (measured on claude 2.1.332). The
  // driver wrote it into the options of a process that the owner gave no
  // mode, so the next message of the owner started a new process, and the
  // background tasks of the live query ended.
  test("a mode that Claude Code takes in a process with no mode keeps the live query", async () => {
    const [init, ...rest] = liveQuery
    if (init === undefined) throw new Error("The recording is empty.")
    const left = {
      type: "system",
      subtype: "status",
      status: null,
      permissionMode: "default",
      uuid: crypto.randomUUID(),
      session_id: init.session_id,
    } as SDKMessage
    const record = recordingSink()
    const { fake, driver } = make(
      [
        {
          messages: [
            { ...init, permissionMode: "plan" } as SDKMessage,
            ...rest.slice(0, liveQueryFirstEnd - 1),
            left,
            ...rest.slice(liveQueryFirstEnd - 1),
          ],
        },
        { messages: load("text") },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    const outcome = await record.ended("turn-2")
    expect(fake.calls).toHaveLength(1)
    expect(outcome.result.text).toBe("200")
    expect(fake.calls[0]?.stoppedTasks).toEqual([])
  })

  // Bug: a live process that started without the bypass flag refuses the
  // mode bypassPermissions (measured on claude 2.1.332), so the switch
  // failed.
  test("a switch to bypass ends the live process first", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "default" }
    const first = turnOne()
    const fake = fakeQuery([
      { messages: first, holdAt: first.length },
      { messages: load("text") },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      projectSettings: () => true,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = { mode: "bypassPermissions" }
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(2)
    expect(fake.most).toBe(1)
    expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(true)
    expect(
      fake.calls[0]?.options.allowDangerouslySkipPermissions,
    ).toBeUndefined()
    expect(fake.calls[1]?.options.allowDangerouslySkipPermissions).toBe(true)
  })

  // Bug: a narrower mode after bypassPermissions never reached the live
  // process, so the next turn ran tools with no approval.
  test("a narrowing from bypass reaches the live process", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "bypassPermissions" }
    const fake = fakeQuery([{ messages: liveQuery }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      projectSettings: () => true,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = { mode: "default" }
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.changes).toEqual([{ mode: "default" }])
  })

  // Bug: a steer went into the input as Claude Code gave its answer.
  // Claude Code queued it, but gave its result with no queued turn, and the
  // stream events after the steer counted it as read. The turn ended at
  // that result, and the driver stopped the turn of the steer, so the steer
  // got no answer (steer-late, measured on claude 2.1.332).
  test("a steer as the answer ends keeps the turn for its answer", async () => {
    const messages = load("steer-late")
    // The steer went in when the driver read the first assistant message.
    const sentAt = messages.findIndex((m) => m.type === "assistant") + 1
    const record = recordingSink()
    const { fake, driver } = make([{ messages, holdAt: sentAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
    await fake.held()
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    fake.release()
    const outcome = await record.ended("turn-1")

    expect(outcome.result.text).toBe("Goodbye!")
    expect(fake.calls[0]?.interrupts).toBe(0)
  })

  // Bug: Claude Code clears before it reads the "/clear" back, so the log
  // held the clear above its own message (measured on claude 2.1.332).
  test("a /clear sent into a turn is read before it clears", async () => {
    const late = load("steer-late")
    const sentAt = late.findIndex((m) => m.type === "assistant") + 1
    const readAt = late.findLastIndex(isReadBack)
    const reset: SDKConversationResetMessage = {
      type: "conversation_reset",
      new_conversation_id: crypto.randomUUID(),
      uuid: crypto.randomUUID(),
      session_id: "s1",
      trigger: "clear",
    }
    const messages = late.toSpliced(readAt, 0, reset)
    const record = recordingSink()
    const { fake, driver } = make([{ messages, holdAt: sentAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
    await fake.held()
    await driver.steer("turn-1", { id: "d2", text: "/clear" })
    // The fake reads the message off the input a tick later.
    await tick()
    reset.user_message_uuid = fake.calls[0]?.prompts[1]?.uuid
    expect(reset.user_message_uuid).toBeString()
    fake.release()
    await record.ended("turn-1")

    const order = record.calls.flatMap((c) =>
      c.kind === "event" &&
      (c.event.type === "steer.read" || c.event.type === "context.clear")
        ? [c.event.type]
        : [],
    )
    expect(order).toEqual(["steer.read", "context.clear"])
  })

  // Bug: the deadline for reading a steer cut off a slow answer even
  // after Claude Code read the steer.
  test("a steer can take longer to answer than to read", async () => {
    const messages = load("steer-late")
    // Hold the answer after the second read-back.
    const holdAt = messages.findLastIndex((m) => m.type === "assistant")
    const record = recordingSink()
    const { fake, driver } = make([{ messages, holdAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
    await Bun.sleep(20)
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    await fake.held()
    await Bun.sleep(200)
    fake.release()

    const { result } = await record.ended("turn-1")
    expect(result.status).toBe("success")
    expect(result.text).toBe("Goodbye!")
  })

  // A steer that Claude Code never reads leaves the turn stuck, or nobody
  // hears that it got no answer.
  test.each(["stays open", "exits"])(
    "an unread steer is lost when Claude Code %s",
    async (state) => {
      const recorded = load("steer-late")
      const messages = recorded.slice(
        0,
        recorded.findIndex((m) => m.type === "result") + 1,
      )
      const record = recordingSink()
      const { fake, driver } = make(
        [{ messages, holdAt: messages.length - 1, exit: state === "exits" }],
        record.sink,
      )
      await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
      await fake.held()
      await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
      fake.release()
      const { result, unread } = await record.ended("turn-1")
      expect(result.status).toBe("success")
      expect(unread).toEqual(["d2"])
    },
  )

  // Bug: after a stop, Claude Code ran the unread steer as a turn of its
  // own, with tools, while the thread showed the turn as stopped.
  test("a stop leaves an unread steer in the queue of Claude Code", async () => {
    const messages = load("steer-late")
    const record = recordingSink()
    const { fake, driver } = make([{ messages, holdAt: 3 }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
    await fake.held()
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    await driver.stop("turn-1")

    expect(fake.calls[0]?.queueCancelled).toBe(true)
    expect((await record.ended("turn-1")).unread).toEqual(["d2"])
  })

  // Bug: a Claude Code that failed as it started showed "Prompt <id> got no
  // answer from Claude Code." first, and the cause after it, cut at the
  // end of the line. The cause can hold the password of a proxy URL, which
  // Claude Code prints as it is, with no escape (claude 2.1.332).
  const failed = "Claude Code returned an error result: "
  const headOf = (key: string) => `${failed}Invalid proxy URL in ${key}: "`
  const head = headOf("HTTPS_PROXY")
  const tail = '" cannot be parsed as a URL.'
  const proxy = (value: string, key = "HTTPS_PROXY") =>
    `${headOf(key)}${value}${tail}\nProxy settings must be a complete URL including the scheme, e.g. "http://proxy.example.com:8080".\nFix or unset ${key} and restart Claude Code.`
  const kept = `${failed}git@github.com:org/repo and ssh://git@host.example.com/org/repo are not reachable`
  test.each([
    [
      "a password",
      proxy("http://user:fixture-secret@proxy.example.com:99999"),
      `${head}[redacted]${tail}`,
    ],
    [
      "no scheme",
      proxy("user:fixture-secret@proxy.example.com:8080"),
      `${head}[redacted]${tail}`,
    ],
    [
      "a / in the password",
      proxy("http://user:fixture/secret@proxy.example.com:8080"),
      `${head}[redacted]${tail}`,
    ],
    [
      "an @ in the password",
      proxy("http://user:fixture@secret@proxy.example.com:8080"),
      `${head}[redacted]${tail}`,
    ],
    [
      'a " in the password',
      proxy('http://user:fixture"secret@proxy.example.com:8080'),
      `${head}[redacted]${tail}`,
    ],
    [
      "a \\ in the password",
      proxy("http://user:fixture\\secret@proxy.example.com:8080"),
      `${head}[redacted]${tail}`,
    ],
    [
      "the closing text in the password",
      proxy(`http://user:fixture${tail}secret@proxy.example.com:8080`),
      `${head}[redacted]${tail}`,
    ],
    [
      // Only this row reads a closing text that is not after the head.
      "the closing text before the head only",
      `${failed}x${tail} Invalid proxy URL in HTTPS_PROXY: "http://user:fixture/secret@proxy.example.com:8080`,
      `${failed}x${tail} Invalid proxy URL in HTTPS_PROXY: "[redacted]`,
    ],
    [
      "a line that ends in the quotes",
      `${head}http://user:fixture-secret`,
      `${head}[redacted]`,
    ],
    [
      "no scheme and no quotes",
      `${failed}could not reach user:fixture-secret@proxy.example.com:8080`,
      `${failed}could not reach user:[redacted]@proxy.example.com:8080`,
    ],
    [
      "a path and a query after the host",
      proxy(
        "http://user:fixture-pw@proxy.example.com:99999/?token=fixture-secret",
      ),
      `${head}[redacted]${tail}`,
    ],
    [
      "an @ in the query",
      proxy("http://user:pw@127.0.0.1:99999/?t=a@fixture-secret"),
      `${head}[redacted]${tail}`,
    ],
    [
      "a value with no @",
      proxy("http://proxy.example.com:99999/?token=fixture-secret"),
      `${head}[redacted]${tail}`,
    ],
    [
      "a lowercase key",
      proxy("http://user:fixture/secret@proxy.example.com:8080", "https_proxy"),
      `${headOf("https_proxy")}[redacted]${tail}`,
    ],
    [
      "a URL password outside the proxy line",
      `${failed}could not reach https://user:fixture-secret@host.example.com`,
      `${failed}could not reach https://user:[redacted]@host.example.com`,
    ],
    ["a git address, kept as it is", kept, kept],
  ])(
    "a Claude Code that fails as it starts shows its cause first: %s",
    async (_name, cause, expected) => {
      const record = recordingSink()
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: join(FAKE_HOME, "project"),
        projectSettings: () => true,
        dataFolder: join(FAKE_HOME, "data"),
        options: () => ({}),
        query() {
          throw new Error(cause)
        },
      })
      await driver.start("turn-1", { id: "d1", text: "Go." })
      const { result } = await record.ended("turn-1")
      // The thread view shows the first line of the first error.
      expect(result.errors[0]).toBe(expected)
      expect(result.errors[1]).toContain("d1")
      expect(JSON.stringify(result)).not.toContain("fixture")
    },
  )

  // Built by hand from task_updated onward to model a resumed query
  // that starts with the notice.
  const recordedNotice = load("notice-prompt")
  const noticeStream = recordedNotice.slice(
    recordedNotice.findIndex(
      (m) => m.type === "system" && m.subtype === "task_updated",
    ),
  )

  // A notice result used to pass for the answer if Claude Code exited
  // just after it took the prompt.
  test("a prompt read after a notice needs its own answer", async () => {
    const messages = noticeStream.slice(
      0,
      noticeStream.findLastIndex(isReadBack) + 1,
    )
    const record = recordingSink()
    const { driver } = make([{ messages, exit: true }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Reply with ok." })
    expect((await record.ended("turn-1")).result.subtype).toBe("driver_failed")
  })

  // Bug: a shell in the background ended as the prompt went in. Claude Code
  // gave a turn of its own for the notice, with a model call and no queued
  // turn, before it took the prompt. The turn ended at the result of that
  // notice turn, with no answer to the prompt (notice-prompt, measured on
  // claude 2.1.332).
  test("a notice turn before the prompt was read does not end the turn", async () => {
    const messages = noticeStream
    const record = recordingSink()
    const { fake, driver } = make([{ messages }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Reply with ok." })
    const outcome = await record.ended("turn-1")

    expect(outcome.result.text).toBe("ok")
    expect(fake.calls[0]?.interrupts).toBe(0)
  })

  // Bug: a model call for a notice before the prompt made a second,
  // empty notice pass for the answer to the prompt.
  test("an empty notice after the prompt cannot reuse an earlier model call", async () => {
    const notice = noticeStream.find((m) => m.type === "result")
    if (notice?.subtype !== "success") throw new Error("Missing notice result.")
    const afterPrompt = noticeStream.findLastIndex(isReadBack) + 1
    const messages = [
      ...noticeStream.slice(0, afterPrompt),
      { ...notice, result: "" },
      ...noticeStream.slice(afterPrompt),
    ]
    const record = recordingSink()
    const { driver } = make([{ messages }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Reply with ok." })
    expect((await record.ended("turn-1")).result.text).toBe("ok")
  })

  // Bug: the driver skipped each first result with the origin
  // task-notification. When Claude Code takes the prompt into that turn,
  // no other result comes, and the turn never ended.
  test("a notice turn that answers the prompt ends the turn", async () => {
    const text = load("text")
    const record = recordingSink()
    const { driver } = make(
      [
        {
          messages: withAnswer(text, {
            origin: { kind: "task-notification" },
          }),
        },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    const outcome = await record.ended("turn-1")

    expect(outcome.result.status).toBe("success")
    expect(outcome.result.text).not.toBeNull()
  })

  // Bug: the owner stops the turn as Claude Code gives its answer, and the
  // answer comes after the stop. The turn ended with that success result,
  // so the thread showed a stopped turn as done.
  test("a stop before the result ends the turn as stopped", async () => {
    const text = load("text")
    const resultAt = text.findIndex((message) => message.type === "result")
    const record = recordingSink()
    const { fake, driver } = make(
      [{ messages: text, holdAt: resultAt, lateStop: true }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await fake.held()
    await driver.stop("turn-1")
    const outcome = await record.ended("turn-1")

    expect(outcome.result).toMatchObject({
      status: "error",
      subtype: "error_during_execution",
      stopReason: null,
      terminalReason: "aborted_tools",
    })
    // The spend of the turn stays: the model gave its answer.
    expect(outcome.result.totalCostUsd).toBeGreaterThan(0)
    expect(record.endsOf("turn-1")).toHaveLength(1)
  })

  // Bug: a file of the draft is dropped, so the log shows a file that the
  // agent never saw. A draft that comes with no copies starts no turn.
  test("a draft with attachments starts a turn with no files", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: load("text") }], record.sink)
    const attachments: AttachmentRef[] = [
      { id: "file-1", name: "a.png", kind: "image", bytes: 1 },
    ]
    await expect(
      driver.start("turn-1", { id: "d1", text: "See this.", attachments }),
    ).rejects.toThrow("copies")
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await expect(
      driver.steer("turn-1", { id: "d2", text: "And this.", attachments }),
    ).rejects.toThrow("copies")
    await record.ended("turn-1")
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.prompts).toHaveLength(1)
  })

  // Runner issue 10, test 2, "an image over the API limit fails the turn".
  // Bug: an image over 5 MiB goes as a block, and the API refuses the
  // request, so the turn fails.
  test("an image over 5 MiB goes as a path line", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: load("text") }], record.sink)
    const big = imageFile("big.png", new Uint8Array(6 * 1024 * 1024))
    await driver.start("turn-1", withFiles("d1", "See this.", [big]))
    await record.ended("turn-1")
    expect(textOf(fake.calls[0]?.prompts[0])).toEqual([
      {
        type: "text",
        text: `See this.\n\nAttached: "big.png" (6 MiB) at "${big.path}"`,
      },
    ])
  })

  // Runner issue 10, test 3. Bug: an image after the text makes Claude Code
  // start the skill of a `/` message (it reads the last block alone).
  test("a slash command with an image does not start its skill", async () => {
    const record = recordingSink()
    const { fake, driver } = make([playOf("tool-held")], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const red = readFileSync(
      join(import.meta.dir, "../../../tests/fixtures/files/red-square.png"),
    )
    const image = imageFile("red-square.png", red)
    await driver.steer("turn-1", withFiles("d2", "/review", [image]))
    await tick()
    const content = textOf(fake.calls[0]?.prompts[1])
    expect(Array.isArray(content) ? content.map((b) => b.type) : []).toEqual([
      "image",
      "text",
    ])
    expect(Array.isArray(content) ? content.at(-1) : null).toEqual({
      type: "text",
      text: "/review",
    })
    fake.release()
    await record.ended("turn-1")
  })

  // Bug (runner issue 21): a thread with no place folder runs in home, and
  // the data folder is under home. Sandboxed Bash could swap `files` for a
  // link and write in the rest of the data folder. Each query now denies a
  // write in the data folder, by its path and by its real path.
  test("a thread with no place folder cannot write in the data folder", async () => {
    const home = mkdtempSync(join(tmpdir(), "claude-home-"))
    try {
      // `Library` is a link, so the data folder has two spellings.
      mkdirSync(join(home, "real", "tiller"), { recursive: true })
      symlinkSync(join(home, "real"), join(home, "Library"))
      const dataFolder = join(home, "Library", "tiller")
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: home,
        projectSettings: () => false,
        options: () => ({ mode: "bypassPermissions" }),
        query: fake.query,
        now: () => 0,
        files: join(dataFolder, "threads", "t1", "files"),
        dataFolder,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      await record.ended("turn-1")
      const options = fake.calls[0]?.options
      expect(options?.cwd).toBe(home)
      expect(options?.settings).toEqual({
        permissions: {
          deny: [
            `Edit(/${dataFolder}/**)`,
            `Edit(/${join(realpathSync(home), "real", "tiller")}/**)`,
            ...denyLaterRun(),
            ...(await readCheckoutDeny(home)),
          ],
        },
        useAutoModeDuringPlan: false,
      })
      // The user settings of the owner still load beside the deny rules. A
      // thread with no folder has no trust mark, so it loads no project or
      // local settings (runner spec 5.11).
      expect(options?.settingSources).toEqual(["user"])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  // Bug: Claude Code reads the rule as a glob, so a data folder named
  // `d[x]` stayed writable. Live runs: a backslash escape stops the Write
  // tool but not the Bash sandbox, and `?` stops both.
  test("a glob character in the last folder of the data folder still denies it", () => {
    expect(denyWrite(join(FAKE_HOME, "a[gents]*"))).toEqual([
      `Edit(/${join(FAKE_HOME, "a?gents??")}/**)`,
    ])
  })

  // A glob character above the last folder leaves that folder free to move
  // out from under the rule, so the runner refuses to start.
  test("a data folder with a glob character above its last folder is refused", () => {
    expect(() => denyWrite(join(FAKE_HOME, "d[x]", "tiller"))).toThrow(
      DataFolderRefused,
    )
  })

  // Bug: the agent writes a file named `files`, and each later turn of the
  // thread fails at the start of its query.
  test("a file in place of the copies folder fails no turn", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-files-"))
    try {
      const files = join(folder, "files")
      writeFileSync(files, "the agent's file")
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: join(FAKE_HOME, "project"),
        projectSettings: () => true,
        dataFolder: join(FAKE_HOME, "data"),
        options: () => ({}),
        query: fake.query,
        now: () => 0,
        files,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      const { result } = await record.ended("turn-1")
      expect(result.subtype).toBe("success")
      expect(fake.calls[0]?.options).not.toHaveProperty("additionalDirectories")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  // Bug: the agent put a link in place of the copies folder after a turn.
  // A next turn that joined the live query kept the link in
  // `additionalDirectories`, so the agent could read what the link names.
  test("a link in place of the copies folder after a turn starts a new process", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-files-"))
    try {
      const files = join(folder, "files")
      const record = recordingSink()
      const first = turnOne()
      const fake = fakeQuery([
        { messages: first, holdAt: first.length },
        { messages: load("text") },
      ])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: join(FAKE_HOME, "project"),
        dataFolder: join(FAKE_HOME, "data"),
        options: () => ({}),
        query: fake.query,
        now: () => 0,
        exitGraceMs: 20,
        projectSettings: () => true,
        files,
      })
      await driver.start("turn-1", { id: "d1", text: "Start the server." })
      await record.ended("turn-1")
      expect(fake.calls[0]?.options.additionalDirectories).toEqual([files])
      rmSync(files, { recursive: true })
      symlinkSync(join(folder, "secret"), files)
      await driver.start("turn-2", { id: "d2", text: "Say hi." })
      // A turn that joined the live query would wait there for ever: the
      // play of the first query stands still with no answer.
      const ended = record.ended("turn-2").then(() => "ended")
      const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
      expect(await Promise.race([ended, late])).toBe("ended")
      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(true)
      expect(fake.calls[1]?.options).not.toHaveProperty("additionalDirectories")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  // Bug: the agent put a link in place of the copies folder during the
  // change of a mode for the next turn. The check before the change passed,
  // so the turn joined the live query with the link in
  // `additionalDirectories` (review of PR 561).
  test("a turn after an option change starts a new process when a link replaces the copies folder", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-files-"))
    try {
      const files = join(folder, "files")
      const record = recordingSink()
      const first = turnOne()
      const swap = () => {
        rmSync(files, { recursive: true, force: true })
        symlinkSync(join(folder, "secret"), files)
      }
      let options: ClaudeThreadOptions = { mode: "default" }
      const fake = fakeQuery([
        { messages: first, holdAt: first.length, onChange: swap },
        { messages: load("text") },
      ])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: join(FAKE_HOME, "project"),
        projectSettings: () => true,
        dataFolder: join(FAKE_HOME, "data"),
        options: () => options,
        query: fake.query,
        now: () => 0,
        exitGraceMs: 20,
        files,
      })
      await driver.start("turn-1", { id: "d1", text: "Start the server." })
      await record.ended("turn-1")
      options = { mode: "acceptEdits" }
      await driver.start("turn-2", { id: "d2", text: "Say hi." })
      const ended = record.ended("turn-2").then(() => "ended")
      const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
      expect(await Promise.race([ended, late])).toBe("ended")
      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[1]?.options).not.toHaveProperty("additionalDirectories")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  // Bug: a task turn ran in the live query after the agent put a link in
  // place of the copies folder, so the agent could read what the link
  // names in a turn that no message of the owner started (review of PR
  // 600).
  test("a link in place of the copies folder ends the live query before a task turn", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-files-"))
    try {
      const files = join(folder, "files")
      const record = recordingSink()
      const fake = fakeQuery([{ messages: taskTurn, holdAt: taskTurnCall }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: join(FAKE_HOME, "project"),
        projectSettings: () => true,
        dataFolder: join(FAKE_HOME, "data"),
        options: () => ({}),
        query: fake.query,
        now: () => 0,
        exitGraceMs: 20,
        files,
      })
      await driver.start("turn-1", { id: "d1", text: "Run sleep." })
      await record.ended("turn-1")
      await fake.held()
      rmSync(files, { recursive: true })
      symlinkSync(join(folder, "secret"), files)
      fake.release()
      const aborted = () =>
        fake.calls[0]?.options.abortController?.signal.aborted === true
      for (let i = 0; i < 200 && !aborted(); i += 1) await tick()
      expect(aborted()).toBe(true)
      expect(record.calls.some((c) => c.kind === "begin")).toBe(false)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  // Bug: Claude Code started a task turn after the owner took the mark of
  // the folder back. The process had loaded the hooks of the folder at its
  // start, so another user who wrote them ran a command in a turn that no
  // message of the owner started (runner spec 5.11).
  test("a mark taken back ends the live query before a task turn", async () => {
    const record = recordingSink()
    let trusted = true
    const fake = fakeQuery([{ messages: taskTurn, holdAt: taskTurnCall }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => trusted,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({}),
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    expect(fake.calls[0]?.options.settingSources).toEqual([
      "user",
      "project",
      "local",
    ])
    // Claude Code writes the cause of a failed start into a result only
    // with this key, and the env of the SDK replaces the whole environment.
    expect(
      fake.calls[0]?.options.env?.CLAUDE_CODE_STARTUP_FAILURE_RESULTS,
    ).toBe("1")
    expect(fake.calls[0]?.options.env?.PATH).toBe(process.env.PATH)
    trusted = false
    fake.release()
    const aborted = () =>
      fake.calls[0]?.options.abortController?.signal.aborted === true
    for (let i = 0; i < 200 && !aborted(); i += 1) await tick()
    expect(aborted()).toBe(true)
    expect(record.calls.some((c) => c.kind === "begin")).toBe(false)
  })

  // Bug: the check of the mark ran only after the changes of the options,
  // which wait up to 10s each on a process whose mark the owner took back.
  // A mark that came back in that time let the task turn run.
  test("a mark taken back before the option changes ends the live query", async () => {
    const record = recordingSink()
    let trusted = true
    let options: ClaudeThreadOptions = { mode: "acceptEdits" }
    const fake = fakeQuery([
      {
        messages: taskTurn,
        holdAt: taskTurnCall,
        onChange: () => {
          trusted = true
          return undefined
        },
      },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => trusted,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    trusted = false
    options = { mode: "default" }
    fake.release()
    const aborted = () =>
      fake.calls[0]?.options.abortController?.signal.aborted === true
    for (let i = 0; i < 200 && !aborted(); i += 1) await tick()
    expect(aborted()).toBe(true)
    expect(fake.calls[0]?.changes).toEqual([])
    expect(record.calls.some((c) => c.kind === "begin")).toBe(false)
  })

  // Bug: Claude Code lists its tools at the start of its process, and a
  // background task keeps that process. A run of an automation then finds no
  // tool that its message names, the turn of the owner after it keeps that
  // tool, or a new process ends the server that the owner runs.
  test("a turn in the live query keeps the tools of the turn before it", async () => {
    const record = recordingSink()
    const tools = turnTools()
    const fake = fakeQuery([{ messages: liveQuery }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({}),
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      readBackGraceMs: 50,
      threadTools: tools.access,
    })
    tools.set("quiet")
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    const [live] = fake.calls
    expect(live?.options.mcpServers).toHaveProperty("run")
    tools.set(null)
    await driver.start("turn-2", { id: "d2", text: "Fetch its page." })
    // A steer goes in after the message that waits for the tools.
    await driver.steer("turn-2", { id: "d3", text: "Now." })
    await record.ended("turn-2")

    expect(fake.calls).toHaveLength(1)
    expect(record.calls.some(({ kind }) => kind === "tasksEnded")).toBe(false)
    expect(live?.prompts.map(({ message }) => message.content)).toEqual([
      "Start the server.",
      "Fetch its page.",
      "Now.",
    ])
    // Claude Code drops only a server that a call named.
    expect(live?.changes).toEqual([
      { servers: ["run"], prompts: 1 },
      { servers: [], prompts: 1 },
    ])
  })

  test("a turn that the owner stopped while its tools change still runs", async () => {
    const record = recordingSink()
    const tools = turnTools()
    const asked = Promise.withResolvers<void>()
    const change = Promise.withResolvers<void>()
    const fake = fakeQuery([
      {
        messages: liveQuery,
        onChange: () => {
          asked.resolve()
          return change.promise
        },
      },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({}),
      query: (input) => {
        const query = fake.query(input)
        const { interrupt } = query
        // Claude Code answers the change of its tools first.
        query.interrupt = async () => {
          await change.promise
          await Bun.sleep(0)
          return interrupt()
        }
        return query
      },
      now: () => 0,
      exitGraceMs: 20,
      threadTools: tools.access,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    tools.set("quiet")
    await driver.start("turn-2", { id: "d2", text: "Watch it." })
    await asked.promise
    const stopped = driver.stop("turn-2")
    change.resolve()
    await stopped
    expect(
      fake.calls[0]?.prompts.map(({ message }) => message.content),
    ).toEqual(["Start the server."])
  })

  // Bug: an option change that needs a new process ended the live query
  // at once, while the thread was idle, with the background tasks of the
  // owner and no trace (review of PR 600). The change waits for the next
  // message of the owner, and the live query keeps the stricter values.
  test("an option change keeps the live query and its tasks until the next message", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = {
      model: "claude-haiku-5-5",
      mode: "acceptEdits",
      effort: "low",
    }
    const fake = fakeQuery([
      { messages: taskTurn, holdAt: taskTurnFirstEnd + 1 },
      { messages: load("text") },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    const lists = () => record.calls.filter((c) => c.kind === "tasks")
    const before = lists().length
    // Each change needs a new process.
    options = { mode: "bypassPermissions" }
    await driver.optionsChanged?.()
    options = {}
    await driver.optionsChanged?.()
    // Only the mode stays back to none.
    options = { model: "claude-haiku-5-5", effort: "low" }
    await driver.optionsChanged?.()
    const live = fake.calls[0]
    expect(live?.options.abortController?.signal.aborted).toBe(false)
    expect(lists()).toHaveLength(before)
    // No bypass, and the model and the effort stay: only the stricter
    // mode reached the live query.
    expect(live?.changes).toEqual([{ mode: "default" }])
    // The composer says that the mode waits for the next message.
    const pending = () => record.calls.filter((c) => c.kind === "pending")
    expect(pending().at(-1)).toEqual({ kind: "pending", list: ["mode"] })
    // The next message starts the new process.
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    for (let i = 0; i < 200 && fake.calls.length < 2; i += 1) await tick()
    expect(fake.calls).toHaveLength(2)
    await record.ended("turn-2")
    // The owner sees why the task went away, and nothing waits any more.
    const ended = record.calls.filter((c) => c.kind === "tasksEnded")
    expect(ended).toHaveLength(1)
    expect(ended[0]).toMatchObject({
      ended: { reason: "option", options: ["mode"] },
    })
    expect(ended[0]).toMatchObject({ ended: { tasks: [expect.anything()] } })
    expect(pending().at(-1)).toEqual({ kind: "pending", list: [] })
  })

  // Bug: `/model` changed the model of Claude Code only. The pick kept the old
  // name, and a session that went back to the default resumed on the picked
  // model.
  test("/model changes the thread, and its default does not resume the old model", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = {}
    const fake = fakeQuery([{ messages: taskTurn }, { messages: taskTurn }])
    const make = (data?: ClaudeData) =>
      makeClaudeDriver({
        sink: record.sink,
        cwd: join(FAKE_HOME, "project"),
        projectSettings: () => true,
        dataFolder: join(FAKE_HOME, "data"),
        options: () => options,
        query: fake.query,
        now: () => 0,
        exitGraceMs: 20,
        ...(data === undefined ? {} : { data }),
      })
    const driver = make()
    await driver.start("turn-1", { id: "d1", text: "/model sonnet" })
    await record.ended("turn-1")
    const switchTo = async (
      requested: string | null,
      to: string,
      source: PostModelSwitchHookInput["source"] = "command",
    ) => {
      const input: PostModelSwitchHookInput = {
        hook_event_name: "PostModelSwitch",
        session_id: "",
        transcript_path: "",
        cwd: "",
        from_model: "",
        to_model: to,
        requested_model: requested,
        source,
        context_tokens: 0,
        prompt_cache_warm: false,
        cache_ttl: "5m",
        estimated_cache_write_usd: 0,
        pricing: "catalog",
      }
      const { signal } = new AbortController()
      for (const { hooks } of fake.calls[0]?.options.hooks?.PostModelSwitch ??
        []) {
        for (const hook of hooks) await hook(input, undefined, { signal })
      }
    }
    await switchTo("sonnet", "claude-sonnet-5-5")
    // A fallback of Claude Code is no pick of the owner.
    await switchTo(null, "claude-haiku-5-5", "auto")
    options = { model: "claude-sonnet-5-5" }
    await driver.optionsChanged?.()
    expect(fake.calls[0]?.changes).toEqual([])
    await switchTo(null, "claude-opus-5-5")
    const changed = record.calls.filter((c) => c.kind === "modelChanged")
    expect(changed.map(({ model }) => model)).toEqual(["claude-sonnet-5-5", ""])
    // The next process resumes the session, and must name the default.
    options = {}
    const saved = record.calls.findLast((c) => c.kind === "saved")?.data
    if (saved === undefined || !isClaudeData(saved)) throw new Error("No data.")
    await make(saved).start("turn-2", { id: "d2", text: "Say hi." })
    for (let i = 0; i < 200 && fake.calls.length < 2; i += 1) await tick()
    expect(fake.calls[1]?.options.resume).toBeDefined()
    expect(fake.calls[1]?.options.model).toBe(
      defaultModelName(join(FAKE_HOME, "project")) ?? "default",
    )
  })

  // Bug: Claude Code runs no hook when `/model default` switches nothing, so a
  // thread with today's default as its own model kept that model.
  test("/model default with no switch lets go of the model of the thread", async () => {
    const record = recordingSink()
    const fake = fakeQuery([{ messages: taskTurn }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({ model: "claude-opus-5-5" }),
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "/model default" })
    await record.ended("turn-1")
    const changed = record.calls.filter((c) => c.kind === "modelChanged")
    expect(changed.map(({ model }) => model)).toEqual([""])
  })

  // Bug: a task turn ended the live query, with the tasks of the owner, for
  // a change that waits for a new process or for a model that Claude Code
  // refused (review of PR 600). Neither makes the turn unsafe.
  test("a task turn with a pending change runs in the live query", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = {
      model: "claude-haiku-5-5",
      mode: "acceptEdits",
    }
    const refuseModel = (change: Record<string, unknown>) =>
      "model" in change ? Promise.reject(new Error("refused")) : undefined
    const fake = fakeQuery([
      { messages: taskTurn, holdAt: taskTurnCall, onChange: refuseModel },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    // Bypass waits for a new process, and Claude Code refuses the model.
    options = { model: "claude-sonnet-5-5", mode: "bypassPermissions" }
    fake.release()
    const task = await beganTurn(record)
    expect((await record.ended(task)).result.text).toBe("finished")
    expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(false)
    expect(fake.calls[0]?.changes).toEqual([])
    // The refused model leaves the chain open: a later mode change lands.
    options = { model: "claude-haiku-5-5", mode: "default" }
    await driver.optionsChanged?.()
    expect(fake.calls[0]?.changes).toEqual([{ mode: "default" }])
  })

  // A guard: a mode change that Claude Code never answers holds the chain
  // of changes. The change of the owner returns after the grace time, and
  // the next message starts a new process in place of a wait for ever
  // (re-review 3 of PR 600).
  test("a mode change that hangs lets the next message start a new process", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "acceptEdits" }
    const hang = (change: Record<string, unknown>) =>
      "mode" in change ? new Promise<void>(() => {}) : undefined
    const first = turnOne()
    const fake = fakeQuery([
      { messages: first, holdAt: first.length, onChange: hang },
      { messages: load("text") },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      stopGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = { mode: "default" }
    await driver.optionsChanged?.()
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    const ended = record.ended("turn-2").then(() => "ended")
    const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
    expect(await Promise.race([ended, late])).toBe("ended")
    expect(fake.calls).toHaveLength(2)
    expect(fake.calls[1]?.options.permissionMode).toBe("default")
  })

  // Bug: two changes of the options that overlapped each checked the
  // options of the query before Claude Code answered, so a task turn ran in
  // acceptEdits on Sonnet after the owner picked default on Haiku (review
  // of PR 600).
  test("option changes that overlap land in the order of the owner", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = {
      model: "claude-haiku-5-5",
      mode: "plan",
    }
    let modelCall = () => {}
    const slowModel = new Promise<void>((resolve) => {
      modelCall = resolve
    })
    const slow = (change: Record<string, unknown>) => {
      if (!("model" in change)) return undefined
      modelCall()
      return new Promise<void>((resolve) => setTimeout(resolve, 60))
    }
    const fake = fakeQuery([
      { messages: taskTurn, holdAt: taskTurnCall, onChange: slow },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    options = { model: "claude-sonnet-5-5", mode: "acceptEdits" }
    fake.release()
    // The task turn waits on the model while the owner changes again.
    await slowModel
    options = { model: "claude-haiku-5-5", mode: "default" }
    await driver.optionsChanged?.()
    const changes = fake.calls[0]?.changes ?? []
    expect(changes.filter((c) => "mode" in c).at(-1)).toEqual({
      mode: "default",
    })
    expect(changes.filter((c) => "model" in c).at(-1)).toEqual({
      model: "claude-haiku-5-5",
    })
  })

  // Bug: a task turn ran in the live query in a mode that Claude Code
  // refused to take, so it ran in the mode that the owner left (review of
  // PR 600).
  test("a mode that Claude Code refuses ends the live query before a task turn", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "acceptEdits" }
    const refuse = (change: Record<string, unknown>) =>
      "mode" in change ? Promise.reject(new Error("refused")) : undefined
    const fake = fakeQuery([
      { messages: taskTurn, holdAt: taskTurnCall, onChange: refuse },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
    })
    await driver.start("turn-1", { id: "d1", text: "Run sleep." })
    await record.ended("turn-1")
    await fake.held()
    options = { mode: "default" }
    fake.release()
    const aborted = () =>
      fake.calls[0]?.options.abortController?.signal.aborted === true
    for (let i = 0; i < 200 && !aborted(); i += 1) await tick()
    expect(aborted()).toBe(true)
    expect(record.calls.some((c) => c.kind === "begin")).toBe(false)
  })

  // Bug: an option change after the start of a turn and before its query
  // started reached the query only as a live change. When Claude Code
  // refused it, the turn of the owner ran in the mode that the owner left:
  // bypassPermissions after a move to plan (re-review 3 of PR 600).
  test("a mode change before the query starts runs the turn in the new mode", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "bypassPermissions" }
    const refuse = (change: Record<string, unknown>) =>
      "mode" in change ? Promise.reject(new Error("refused")) : undefined
    const fake = fakeQuery([{ messages: load("text"), onChange: refuse }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => options,
      query: fake.query,
      now: () => 0,
      beforeQuery: async () => {
        options = { mode: "plan" }
      },
    })
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await record.ended("turn-1")
    expect(fake.calls[0]?.options.permissionMode).toBe("plan")
    expect(fake.calls[0]?.options).not.toHaveProperty(
      "allowDangerouslySkipPermissions",
    )
  })

  // Bug: a stop while the runner restores its CLI still starts Claude Code,
  // which can call tools until the grace abort.
  test("a stop during the restore of the CLI starts no query", async () => {
    const record = recordingSink()
    const fake = fakeQuery([{ messages: load("text") }])
    let restored = () => {}
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({}),
      query: fake.query,
      now: () => 0,
      beforeQuery: () =>
        new Promise<void>((resolve) => {
          restored = resolve
        }),
    })
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    const stopping = driver.stop("turn-1")
    restored()
    await stopping
    expect((await record.ended("turn-1")).result.subtype).toBe("driver_stopped")
    expect(fake.calls).toHaveLength(0)
  })

  // Bug: the runner forces a permission mode, so a thread does not run in
  // the mode that Claude gives it (runner rule 5).
  test("a thread with no mode set runs with a mode of the runner", async () => {
    const record = recordingSink()
    const options: ClaudeThreadOptions = {}
    const { fake, driver } = make(
      [{ messages: load("text") }, { messages: load("text") }],
      record.sink,
      options,
    )
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await record.ended("turn-1")
    options.mode = "plan"
    await driver.start("turn-2", { id: "d2", text: "Plan it." })
    await record.ended("turn-2")

    const [first, second] = fake.calls
    expect(first?.options).not.toHaveProperty("permissionMode")
    expect(first?.options.settingSources).toEqual(["user", "project", "local"])
    // A mode that the owner set reaches the next query.
    expect(second?.options.permissionMode).toBe("plan")
    // Bug: Claude Code pushed a branch in plan mode with no card. The first
    // query has the setting too, because a live query can change to plan.
    const asks = expect.objectContaining({ useAutoModeDuringPlan: false })
    expect(fake.calls.map(({ options: sent }) => sent.settings)).toEqual([
      asks,
      asks,
    ])
  })

  // Bug: a thread with no folder runs in the home folder with no trust
  // mark, and loads `~/.mcp.json` and the hooks of
  // `~/.claude/settings.local.json` (runner spec 5.11).
  test("a thread with no folder runs the MCP servers of the home folder", async () => {
    const record = recordingSink()
    const fake = fakeQuery([{ messages: load("text") }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: FAKE_HOME,
      projectSettings: () => false,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({}),
      query: fake.query,
      now: () => 0,
    })
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await record.ended("turn-1")

    expect(fake.calls[0]?.options.settingSources).toEqual(["user"])
  })

  // Bug: a Claude thread with no folder runs in the home folder, and its
  // agent can write each file there (runner issue 29, case 2).
  test("a Claude thread with no folder runs in its own folder with the sandbox and no write outside it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "thread-home-")))
    try {
      const data = join(root, "runner")
      mkdirSync(data, { mode: 0o700 })
      const thread = "00000000-0000-4000-8000-0000000000aa"
      const cwd = makeThreadHome(data, thread)
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd,
        folderless: true,
        projectSettings: () => false,
        dataFolder: data,
        options: () => ({ mode: "bypassPermissions" }),
        query: fake.query,
        now: () => 0,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      await record.ended("turn-1")

      const options = fake.calls[0]?.options
      // An empty folder of its own, outside the data folder, whose deny
      // rule would block each write.
      expect(options?.cwd).toBe(join(root, "homes", thread))
      expect(options?.cwd).not.toBe(homedir())
      expect(readdirSync(cwd)).toEqual([])
      expect(lstatSync(cwd).mode & 0o777).toBe(0o700)
      expect(options?.settings).toMatchObject({
        permissions: { blockWritesOutsideWorkingDirectories: true },
        sandbox: {
          enabled: true,
          failIfUnavailable: true,
          allowUnsandboxedCommands: false,
        },
        useAutoModeDuringPlan: false,
      })
      // A link in place of the folder is not followed.
      rmSync(cwd, { recursive: true })
      symlinkSync(root, cwd)
      expect(() => makeThreadHome(data, thread)).toThrow(ThreadHomeRefused)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // Bug: a resume after a restart starts a new session, so the agent has
  // lost the conversation of the thread.
  test("a resume starts a new session in place of the saved one", async () => {
    const record = recordingSink()
    const { fake, driver } = make(
      [{ messages: load("text") }, { messages: load("text") }],
      record.sink,
      { effort: "high" },
    )
    const note = "Your last turn was cut. Go on from where you stopped."
    await driver.resume("turn-1", savedData, note)
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "And now?" })
    await record.ended("turn-2")

    const [resumed, next] = fake.calls
    // The resume names the saved session, not the one of the recording.
    expect(resumed?.options.resume).toBe(savedSession)
    expect(resumed?.options).not.toHaveProperty("forkSession")
    expect(textOf(resumed?.prompts[0])).toBe(note)
    // A later turn goes on in the session that the init named.
    expect(next?.options.resume).toBe(fixtureSession)
    // Claude Code keeps no effort in a session, so each query sends it.
    expect(resumed?.options.effort).toBe("high")
    expect(next?.options.effort).toBe("high")
  })

  // Bug: a recording gives an event that the app cannot read.
  test.each(recordings())(
    "the events of the recording %s pass the schemas of the protocol",
    async (name) => {
      const record = recordingSink()
      const messages = load(name)
      const { driver } = make([{ messages }], record.sink)
      await driver.start("turn-1", { id: "d1", text: "Go." })
      // A steer for each read-back after the first, so the whole recording
      // plays.
      const reads = messages.filter(isReadBack).length
      for (let index = 1; index < reads; index += 1) {
        await driver.steer("turn-1", { id: `s${index}`, text: "And this." })
      }
      const outcome = await record.ended("turn-1")

      expect(resultEventSchema.safeParse(outcome.result).success).toBe(true)
      for (const call of record.calls) {
        if (call.kind === "event") {
          expect(storedEventBodySchema.safeParse(call.event).error).toBe(
            undefined,
          )
        }
        if (call.kind === "live") {
          expect(deltaEventSchema.safeParse(call.delta).error).toBe(undefined)
        }
      }
      expect(record.endsOf("turn-1")).toHaveLength(1)
    },
  )
})

// A runner without /v1/providers still needs the same modes and model labels.
test("the fallback provider holds the modes, the models and the default of the driver", () => {
  // It has no lines: an older runner sends none.
  expect(CLAUDE_PROVIDER.modes).toEqual(
    claudeModes.modes.map(({ value, label }) => ({ value, label })),
  )
  expect(CLAUDE_PROVIDER.defaultMode).toBe(claudeModes.default)
  expect(
    CLAUDE_PROVIDER.models.map((model) => ({
      value: model.value,
      label: model.label,
    })),
  ).toEqual(claudeModels.filter((model) => model.value !== ""))
  expect(claudeModels[0]).toEqual({ value: "", label: modelLabelOf("") })
})

// The tool server of the runner (tools for threads spec, section 5.4).
describe("the Claude driver with the thread tools", () => {
  test("an SDK failure puts the thread token in the stored result", async () => {
    const record = recordingSink()
    const token = "fixture-thread-token"
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: join(FAKE_HOME, "project"),
      projectSettings: () => true,
      dataFolder: join(FAKE_HOME, "data"),
      options: () => ({}),
      threadTools: {
        urls: { thread: "", pr: "", chat: "", automations: "" },
        token,
      },
      query() {
        throw new Error(`Connection failed with Bearer ${token}`)
      },
    })
    await driver.start("turn-1", { id: "d1", text: "Go." })
    const { result } = await record.ended("turn-1")
    expect(result.errors.join(" ")).toContain("Connection failed")
    expect(result.errors.join(" ")).not.toContain(token)
  })

  // Bug: the SDK puts the MCP servers with their headers on the command line
  // by default (`mcpServersDelivery: "argv"`), where each user of the Mac
  // reads the token with `ps`. The real SDK builds the command line here;
  // only the process it starts is a stand-in that keeps its stdin.
  test("the token of a thread is on the command line of Claude Code", async () => {
    const folder = mkdtempSync(join(tmpdir(), "driver-tools-"))
    const stdin = join(folder, "stdin")
    const token = "tok_FIXTURE_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const seen: SpawnOptions[] = []
    try {
      const record = recordingSink()
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: folder,
        projectSettings: () => true,
        dataFolder: folder,
        options: () => ({}),
        records: join(folder, "shells"),
        stopGraceMs: 20,
        exitGraceMs: 20,
        threadTools: {
          urls: {
            thread: "http://127.0.0.1:9/mcp/thread",
            pr: "http://127.0.0.1:9/mcp/pr",
            chat: "http://127.0.0.1:9/mcp/chat",
            automations: "http://127.0.0.1:9/mcp/automations",
          },
          token,
        },
        query: (params) => {
          const spawnReal = params.options?.spawnClaudeCodeProcess
          if (spawnReal === undefined) throw new Error("No spawn option.")
          return sdkQuery({
            ...params,
            options: {
              ...params.options,
              spawnClaudeCodeProcess(options) {
                seen.push(options)
                return spawnReal({
                  ...options,
                  command: "/bin/sh",
                  args: ["-c", 'cat > "$0"', stdin],
                })
              },
            },
          })
        },
      })
      await driver.start("turn-1", { id: "d1", text: "List the threads." })
      const deadline = Date.now() + 5_000
      while (!readIfAny(stdin).includes('"subtype":"initialize"')) {
        if (Date.now() > deadline) throw new Error("No initialize on stdin.")
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await driver.stop("turn-1")

      const [spawned] = seen
      expect(spawned).toBeDefined()
      expect(spawned?.args.join(" ")).not.toContain(token)
      expect(JSON.stringify(spawned?.env)).not.toContain(token)
      // The token reached Claude Code: over stdin, in the initialize request.
      expect(readIfAny(stdin)).toContain(`Bearer ${token}`)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

// Bug: a deny rule named only the real path, and the Write tool may match a
// rule only by the path that it gets. A rule read again at a thread start
// names the folder that a moved link points at, not the runner's.
describe("the deny rules of a data folder behind a link", () => {
  test("name the given path and the real path of the start, after the link moves", async () => {
    const root = mkdtempSync(join(tmpdir(), "claude-deny-"))
    try {
      mkdirSync(join(root, "first"))
      mkdirSync(join(root, "second"))
      const dataFolder = join(root, "data")
      symlinkSync(join(root, "first"), dataFolder)
      const real = realpathSync(dataFolder)
      // The agent points the link elsewhere before the next thread starts.
      rmSync(dataFolder)
      symlinkSync(join(root, "second"), dataFolder)
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: root,
        projectSettings: () => true,
        options: () => ({ mode: "bypassPermissions" }),
        query: fake.query,
        now: () => 0,
        files: join(real, "threads", "t1", "files"),
        dataFolder,
        realDataFolder: real,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      await record.ended("turn-1")
      expect(fake.calls[0]?.options?.settings).toEqual({
        permissions: {
          deny: [
            `Edit(/${dataFolder}/**)`,
            `Edit(/${real}/**)`,
            ...denyLaterRun(),
            ...(await readCheckoutDeny(root)),
          ],
        },
        useAutoModeDuringPlan: false,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

// Bug: a driver that drops the checkout rules lets a thread redirect its
// worktree's .git file to a git folder of its own, whose `core.fsmonitor`
// runs at the next `git status`.
describe("the deny rules of the checkout of the thread", () => {
  test("name the .git file of a linked worktree", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "claude-tree-")))
    try {
      const main = join(root, "main")
      const tree = join(root, "tree")
      mkdirSync(main)
      for (const args of [
        ["init", "-q"],
        ["commit", "-q", "--allow-empty", "-m", "first"],
        ["worktree", "add", "-q", tree],
      ]) {
        const done = Bun.spawnSync(
          [
            "git",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            ...args,
          ],
          {
            cwd: main,
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_CONFIG_NOSYSTEM: "1",
            },
          },
        )
        expect(done.exitCode).toBe(0)
      }
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: tree,
        options: () => ({ mode: "bypassPermissions" }),
        query: fake.query,
        now: () => 0,
        files: join(root, "data", "threads", "t1", "files"),
        dataFolder: join(root, "data"),
        realDataFolder: join(root, "data"),
        projectSettings: () => true,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      await record.ended("turn-1")
      const settings = fake.calls[0]?.options?.settings
      const deny =
        typeof settings === "object" ? settings.permissions?.deny : undefined
      expect(deny).toContain(`Edit(/${tree}/.git)`)
      expect(settings).toEqual({
        permissions: { deny: expect.any(Array) },
        useAutoModeDuringPlan: false,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

function readIfAny(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : ""
}
