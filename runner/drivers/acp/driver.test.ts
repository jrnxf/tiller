import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeTokenRegistry } from "../../mcp/registry"
import {
  AskRefused,
  type ApprovalReply,
  type DriverSink,
} from "../../queue/types"
import { unwritableCall } from "../../thread/cut"
import { servedTools } from "../../tools/tool"
import {
  driverContract,
  recordingSink,
  type DriverScenario,
  type MadeDriver,
} from "../contract"
import { toolCallsOf } from "../fake-tool-call"
import { calledAs, startFakeToolServer } from "../fake-tool-server"
import { makeAcpDriver, type Timers } from "./driver"
import {
  makeFakeAcp,
  openPromptsOf,
  receivedBy,
  type FakeAcpStep,
} from "./fake-agent"

const folders: string[] = []
const drivers: { dispose(): Promise<void> }[] = []

afterEach(async () => {
  for (const driver of drivers.splice(0)) await driver.dispose()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

function folder() {
  const path = mkdtempSync(join(tmpdir(), "acp-driver-"))
  folders.push(path)
  return path
}

/** The tools of a thread with this token. No server answers there. */
const threadTools = (token: string, redact: (text: string) => string) => ({
  urls: {
    thread: "http://127.0.0.1:9/mcp/thread",
    pr: "http://127.0.0.1:9/mcp/pr",
    chat: "http://127.0.0.1:9/mcp/chat",
    automations: "http://127.0.0.1:9/mcp/automations",
  },
  token,
  redact,
})

/** Timers that run only when the test moves the clock. */
function fakeClock() {
  let at = 0
  let due: { at: number; run: () => void }[] = []
  const timers: Timers = {
    set(run, ms) {
      const timer = { at: at + ms, run }
      due.push(timer)
      return timer
    },
    clear(handle) {
      due = due.filter((timer) => timer !== handle)
    },
  }
  return {
    timers,
    now: () => at,
    advance(ms: number) {
      at += ms
      const ready = due.filter((timer) => timer.at <= at)
      due = due.filter((timer) => timer.at > at)
      for (const timer of ready.toSorted((a, b) => a.at - b.at)) timer.run()
    },
  }
}

async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

// --- The wire of the fake agent ------------------------------------------

const session = "ses-1"
const update = (one: unknown) => ({
  method: "session/update",
  params: { sessionId: session, update: one },
})
const say = (text: string) =>
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  })
const readCall = (status: string) =>
  update({
    sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
    toolCallId: "call-1",
    title: "Read note.txt",
    kind: "read",
    status,
    locations: [{ path: "/home/user/note.txt" }],
  })
function boot(how: "new" | "load" = "new", loadSession = true): FakeAcpStep[] {
  return [
    {
      method: "initialize",
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession },
        authMethods: [],
        agentInfo: { name: "fake-agent", version: "1.0.0" },
      },
    },
    how === "new"
      ? { method: "session/new", result: { sessionId: session } }
      : { method: "session/load", result: {} },
  ]
}

const prompt = (send: unknown[], stopReason = "end_turn"): FakeAcpStep => ({
  method: "session/prompt",
  send,
  result: { stopReason },
})
// The prompt waits for its answer until a cancel.
const heldPrompt = (send: unknown[] = []): FakeAcpStep => ({
  method: "session/prompt",
  send,
  hold: true,
})
const cancel = (send: unknown[] = [], delayMs?: number): FakeAcpStep => ({
  method: "session/cancel",
  ...(delayMs === undefined ? {} : { delayMs }),
  answer: [
    { method: "session/prompt", send, result: { stopReason: "cancelled" } },
  ],
})
// The turn of the contract case that starts after a stop.
const nextTurn = [heldPrompt(), cancel()]

const permission = {
  id: "perm-1",
  method: "session/request_permission",
  params: {
    sessionId: session,
    toolCall: { toolCallId: "call-1", title: "Read note.txt", kind: "read" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  },
}
const permissionReply = (outcome: unknown) => ({
  reply: { id: "perm-1", result: { outcome } },
})

function scriptOf(scenario: DriverScenario): FakeAcpStep[] {
  switch (scenario) {
    case "answer":
      return [...boot(), prompt([say("Hi.")])]
    case "resume":
      return [...boot("load"), prompt([say("Back.")])]
    case "silent":
      return [...boot(), heldPrompt(), cancel(), ...nextTurn]
    // The agent runs in a group of its own, so the held tool call of its
    // process serves the case.
    case "tool-held":
    case "process-held":
      return [
        ...boot(),
        heldPrompt([readCall("pending")]),
        cancel(),
        ...nextTurn,
      ]
    case "approval":
      return [
        ...boot(),
        heldPrompt([readCall("pending"), permission]),
        {
          ...permissionReply({ outcome: "selected", optionId: "allow" }),
          answer: [
            {
              method: "session/prompt",
              send: [readCall("completed"), say("Done.")],
              result: { stopReason: "end_turn" },
            },
          ],
        },
        permissionReply({ outcome: "cancelled" }),
        cancel(),
      ]
  }
}

function make(
  steps: FakeAcpStep[],
  sink: DriverSink,
  extra: Partial<Parameters<typeof makeAcpDriver>[0]> = {},
) {
  const dir = folder()
  const clock = fakeClock()
  const driver = makeAcpDriver({
    sink,
    agent: {
      name: "Fake agent",
      command: "/bin/sh",
      args: [makeFakeAcp(dir, steps)],
    },
    cwd: dir,
    options: () => ({ model: "", mode: "" }),
    records: join(dir, "shells"),
    now: clock.now,
    timers: clock.timers,
    log: () => {},
    ...extra,
  })
  drivers.push(driver)
  return { driver, clock, dir }
}

driverContract(
  "the ACP driver",
  (scenario, sink, context): MadeDriver => {
    // The stream stands still at the tool call, or before the first event.
    let seen: () => void = () => {}
    const still = new Promise<void>((resolve) => (seen = resolve))
    let gone = false
    const watched: DriverSink = {
      ...sink,
      exited(turn, pid, end) {
        sink.exited(turn, pid, end)
        gone = true
      },
      event(turn, event) {
        sink.event(turn, event)
        if (
          ((scenario === "tool-held" || scenario === "process-held") &&
            event.type === "step.start" &&
            event.kind === "tool") ||
          (scenario === "silent" && event.type === "run.start")
        ) {
          seen()
        }
      },
    }
    const { driver, clock, dir } = make(
      scriptOf(scenario),
      watched,
      context === undefined ? {} : { records: context.records },
    )
    return {
      driver,
      release: () => {},
      held: async () => {
        await still
        // The prompt goes out after the `run.start`.
        await settle()
      },
      data: { sessionId: session, nextStep: 4 },
      idle: async () => clock.advance(120_000),
      // A prompt that the fake agent has not answered still runs, unless
      // its process is gone.
      running: () => !gone && openPromptsOf(dir).length > 0,
    }
  },
  { processPerTurn: false, canSteer: false },
)

const draft = (id: string, text: string) => ({ id, text })

// Bug: endTasks did nothing, so when the owner took a trust mark back the
// ACP agent and its MCP servers ran on until the idle time (runner spec
// 5.11).
test("endTasks ends the kept ACP process before its idle time", async () => {
  const record = recordingSink()
  const { driver } = make(
    [...boot(), prompt([say("Hi.")]), ...boot("load"), prompt([say("Back.")])],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  await settle()
  const started = record.calls.flatMap((call) =>
    call.kind === "process" ? [call.pid] : [],
  )
  expect(started).toHaveLength(1)

  await driver.endTasks()
  await settle()
  expect(record.calls).toContainEqual(
    expect.objectContaining({ kind: "exited", pid: started[0] }),
  )
  // The next turn starts a new process.
  await driver.start("turn-2", draft("d2", "Say hi again."))
  expect((await record.ended("turn-2")).result).toMatchObject({
    status: "success",
    text: "Back.",
  })
})

// Bug: the stop resolves before the agent answers the prompt `cancelled`,
// so the next prompt goes into a session that still runs the last one.
test("a stop leaves an ACP prompt running", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([readCall("pending")]),
      // The agent takes its time to wind down the prompt.
      cancel([readCall("failed")], 300),
      prompt([say("Hi.")]),
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "step.start" && event.kind === "tool") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  await settle()
  await driver.stop("turn-1")
  // The queue starts the next turn as soon as the stop resolves.
  await driver.start("turn-2", draft("d2", "Say hi."))
  const outcome = await record.ended("turn-2")

  expect(receivedBy(dir)).not.toContainEqual({ overlap: "session/prompt" })
  expect(record.endsOf("turn-1")).toHaveLength(1)
  expect((await record.ended("turn-1")).result).toMatchObject({
    status: "error",
    terminalReason: "aborted_streaming",
  })
  expect(outcome.result).toMatchObject({ status: "success", text: "Hi." })
  // Nothing of the stopped turn comes after its end.
  const end = record.calls.findIndex(
    (call) => call.kind === "ended" && call.turn === "turn-1",
  )
  expect(
    record.calls
      .slice(end + 1)
      .filter((call) => "turn" in call && call.turn === "turn-1"),
  ).toEqual([])
})

// Bug: a fresh turn goes into the session that the kept process holds, so the
// run of an automation reads each run before it.
test("a fresh ACP session run sees the turns of the run before it", async () => {
  const record = recordingSink()
  const { driver, dir } = make(
    [...boot(), prompt([say("One.")]), ...boot(), prompt([say("Two.")])],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Check the deploy."))
  await record.ended("turn-1")
  await driver.start("turn-2", draft("d2", "Check the deploy."), {
    session: "fresh",
  })
  expect((await record.ended("turn-2")).result.status).toBe("success")
  const sent = receivedBy(dir).map((one) => one.method)
  expect(sent.filter((method) => method === "session/new")).toHaveLength(2)
  expect(sent).not.toContain("session/load")
})

// Bug: the process of an agent with no `loadSession` ends after 2m like one
// that can load, so the next turn opens a new session with no context.
test("an ACP agent that cannot load a session loses its context between two turns", async () => {
  const record = recordingSink()
  const { driver, clock, dir } = make(
    [...boot("new", false), prompt([say("One.")]), prompt([say("Two.")])],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Remember the word blue."))
  await record.ended("turn-1")
  clock.advance(120_000)
  await settle()
  expect(record.calls.some((call) => call.kind === "exited")).toBe(false)

  await driver.start("turn-2", draft("d2", "Which word?"))
  expect((await record.ended("turn-2")).result.status).toBe("success")
  const sent = receivedBy(dir).map((one) => one.method)
  expect(sent.filter((method) => method === "initialize")).toHaveLength(1)
  expect(sent.filter((method) => method === "session/new")).toHaveLength(1)
  expect(record.calls.filter((call) => call.kind === "process")).toHaveLength(1)

  // It still ends, at 30m.
  clock.advance(1_800_000)
  const deadline = Date.now() + 5_000
  while (!record.calls.some((call) => call.kind === "exited")) {
    if (Date.now() > deadline) throw new Error("The process never ended.")
    await Bun.sleep(10)
  }
})

// The slash menu: an ACP agent sends its commands after `session/new`, out
// of any turn, and again when they change. The risk: the list never reaches
// the menu, or an empty list leaves the old commands in it.
test("the commands of an ACP agent reach the sink, and an empty list clears them", async () => {
  const record = recordingSink()
  const commands = (availableCommands: unknown[]) =>
    update({ sessionUpdate: "available_commands_update", availableCommands })
  const { driver } = make(
    [
      ...boot().slice(0, 1),
      {
        method: "session/new",
        result: { sessionId: session },
        after: [
          commands([
            { name: "init", description: "Write AGENTS.md.", input: null },
            {
              name: "review",
              description: "Review the changes.",
              input: { hint: " [branch] " },
            },
          ]),
        ],
      },
      prompt([commands([]), say("Done.")]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Go."))
  await record.ended("turn-1")
  expect(
    record.calls.flatMap((call) =>
      call.kind === "commands" ? [call.list] : [],
    ),
  ).toEqual([
    [
      { name: "init", description: "Write AGENTS.md.", source: "agent" },
      {
        name: "review",
        description: "Review the changes.",
        hint: "[branch]",
        source: "agent",
      },
    ],
    [],
  ])
})

// Bug: the title that the agent gives its session is lost, or it shows as an
// unknown update, so a thread of an ACP agent keeps its first message.
test("the title of an ACP session reaches the sink", async () => {
  const record = recordingSink()
  const info = (more: object) =>
    update({ sessionUpdate: "session_info_update", ...more })
  const { driver } = make(
    [
      ...boot(),
      prompt([
        info({ updatedAt: "2026-12-30T10:00:00Z" }),
        info({ title: "Unknown error on push" }),
        info({ title: null }),
        say("Done."),
      ]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Go."))
  await record.ended("turn-1")
  expect(
    record.calls.flatMap((call) =>
      call.kind === "titled" ? [call.title] : [],
    ),
  ).toEqual(["Unknown error on push"])
})

// Bug: the agent (OpenCode 1.18) starts a call with no input and gives the
// input and the path in an update, so the step shows no path.
test("an ACP tool call whose input comes in a later update shows no path", async () => {
  const record = recordingSink()
  const write = (status: string, more: object = {}) =>
    update({
      sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
      toolCallId: "call-2",
      status,
      ...more,
    })
  const { driver } = make(
    [
      ...boot(),
      prompt([
        write("pending", { title: "write", kind: "edit", rawInput: {} }),
        write("in_progress", {
          rawInput: { filePath: "/home/user/notes.txt", content: "teal" },
          locations: [{ path: "/home/user/notes.txt" }],
        }),
        write("completed"),
        say("Done."),
      ]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Write teal."))
  await record.ended("turn-1")

  const inputs = record
    .eventsOf("turn-1")
    .filter((one) => one.type === "tool.input")
  expect(inputs).toEqual([
    {
      type: "tool.input",
      step: expect.any(Number),
      toolName: "Edit",
      toolUseId: "call-2",
      input: {
        filePath: "/home/user/notes.txt",
        content: "teal",
        title: "write",
        file_path: "/home/user/notes.txt",
      },
    },
  ])
})

// Bug: OpenCode starts a command with only its folder, so its row said "Run
// bash". It calls a command that failed "completed", so its row said "exit 0".
test("a failed OpenCode command shows its command and its exit code", async () => {
  const record = recordingSink()
  const write = (status: string, more: object) =>
    update({
      sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
      toolCallId: "call-3",
      kind: "execute",
      status,
      ...more,
    })
  const { driver } = make(
    [
      ...boot(),
      prompt([
        write("pending", { title: "bash", rawInput: { cwd: "/home/user" } }),
        write("in_progress", {
          title: "bun test",
          rawInput: { command: "bun test", cwd: "/home/user" },
        }),
        write("completed", {
          content: [
            { type: "content", content: { type: "text", text: "1 fail\n" } },
          ],
          rawOutput: { output: "1 fail\n", metadata: { exit: 3 } },
        }),
        update({
          sessionUpdate: "tool_call",
          toolCallId: "call-4",
          title: "false",
          kind: "execute",
          status: "pending",
          rawInput: { command: "false" },
        }),
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-4",
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: "" } }],
          rawOutput: { output: "", metadata: { exit: 1 } },
        }),
        say("Done."),
      ]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Run the tests."))
  await record.ended("turn-1")
  const events = record.eventsOf("turn-1")
  expect(events.filter((one) => one.type === "tool.input")).toMatchObject([
    { input: { command: "bun test" } },
    { input: { command: "false" } },
  ])
  expect(events.filter((one) => one.type === "tool.result")).toMatchObject([
    { isError: true, output: "1 fail\nExit code 3" },
    // This one printed nothing: its JSON is no output.
    { isError: true, output: "\nExit code 1" },
  ])
})

// Bug: the live output of an OpenCode command stands still after 30,000
// characters, as OpenCode then sends only the end of it with a mark in front.
// A content that only changed, as a progress bar does, must show no cut.
test("an ACP output that changes goes on live, and only a moving end is a cut", async () => {
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, at) => `line ${from + at}\n`).join("")
  const tail = (text: string) => `...\n\n${text.slice(-30_000)}`
  const live = async (...contents: string[]) => {
    const record = recordingSink()
    const run = (status: string, text?: string) =>
      update({
        sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
        toolCallId: "call-3",
        status,
        ...(status === "pending"
          ? {
              title: "bun test",
              kind: "execute",
              rawInput: { command: "bun test" },
            }
          : {}),
        ...(text === undefined
          ? {}
          : {
              content: [{ type: "content", content: { type: "text", text } }],
            }),
      })
    const { driver } = make(
      [
        ...boot(),
        prompt([
          run("pending"),
          ...contents.map((text) => run("in_progress", text)),
          // No result for the call: what waits goes out at the end.
        ]),
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Run the tests."))
    await record.ended("turn-1")
    return record.calls.flatMap((call) =>
      call.kind === "live" && call.delta.type === "tool.output"
        ? [call.delta]
        : [],
    )
  }

  const moved = (await live(tail(lines(0, 9000)), tail(lines(0, 9500)))).at(-1)
  expect(moved).toMatchObject({ cut: true })
  expect(moved?.text).toMatch(/^line \d+\n/)
  expect(moved?.text.endsWith("line 9499\n")).toBe(true)

  const bar = (await live("get\n50%", "get\n99%")).at(-1)
  expect(bar).toMatchObject({ text: "get\n99%", replace: true })
  expect(bar?.cut).toBeUndefined()
})

// Bug: an ACP tool prints the start of the thread token, then changes its
// output to hold the whole token. The changed output goes out only in the
// result, so the start that the sink held back went out raw with it.
test("a token prefix in one ACP update and the whole token in a changed update reaches no client", async () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const run = (status: string, text?: string) =>
    update({
      sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
      toolCallId: "call-4",
      status,
      ...(status === "pending"
        ? { title: "env", kind: "execute", rawInput: { command: "env" } }
        : {}),
      ...(text === undefined
        ? {}
        : { content: [{ type: "content", content: { type: "text", text } }] }),
    })
  const { driver } = make(
    [
      ...boot(),
      prompt([
        run("pending"),
        run("in_progress", `Authorization: Bearer ${token.slice(0, 30)}`),
        run("in_progress", `[1/1] Authorization: Bearer ${token}\n`),
        run("completed"),
      ]),
    ],
    record.sink,
    { threadTools: threadTools(token, registry.redact) },
  )
  await driver.start("turn-1", draft("d1", "Print the env."))
  await record.ended("turn-1")

  const result = record
    .eventsOf("turn-1")
    .find((one) => one.type === "tool.result")
  expect(result).toMatchObject({
    output: "[1/1] Authorization: Bearer [redacted]\n",
  })
  // No part of the token: each run of 10 of its characters.
  const all = JSON.stringify(record.calls)
  for (let at = 0; at + 10 <= token.length; at += 1) {
    expect(all).not.toContain(token.slice(at, at + 10))
  }
})

// Bug: Approve on the card picks the allow-always option of an agent that
// offers no allow-once, so the agent keeps a rule that the owner never saw.
test("Approve on an ACP agent with only allow-always makes a permanent rule", async () => {
  const record = recordingSink()
  const always = {
    ...permission,
    params: {
      ...permission.params,
      options: [
        { optionId: "always", name: "Always allow", kind: "allow_always" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    },
  }
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([readCall("pending"), always]),
      {
        ...permissionReply({ outcome: "cancelled" }),
        answer: [
          {
            method: "session/prompt",
            send: [readCall("failed"), say("Skipped.")],
            result: { stopReason: "end_turn" },
          },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await record.ended("turn-1")

  const replies = receivedBy(dir).filter((one) => one["id"] === "perm-1")
  expect(replies).toEqual([
    { id: "perm-1", result: { outcome: { outcome: "cancelled" } } },
  ])
})

// Bug: an ask that the store cannot write picks the reject-always option,
// so the agent denies each later call of the tool, and the owner sees no
// reason.
test("a refused ACP ask makes a permanent rule and tells the owner nothing", async () => {
  const why = "The runner cannot store it."
  const record = recordingSink(() => Promise.reject(new AskRefused(why)))
  const always = {
    ...permission,
    params: {
      ...permission.params,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "never", name: "Always reject", kind: "reject_always" },
      ],
    },
  }
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([readCall("pending"), always]),
      {
        ...permissionReply({ outcome: "cancelled" }),
        answer: [
          {
            method: "session/prompt",
            send: [readCall("failed"), say("Skipped.")],
            result: { stopReason: "end_turn" },
          },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await record.ended("turn-1")

  const replies = receivedBy(dir).filter((one) => one["id"] === "perm-1")
  expect(replies).toEqual([
    { id: "perm-1", result: { outcome: { outcome: "cancelled" } } },
  ])
  const lines = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.result"
      ? [call.event.output]
      : [],
  )
  expect(lines).toContain(why)
})

// Bug: the card of an ACP call shows no field at all, and a part of the call
// that the SDK drops goes away with no sign. The request names only the call,
// so its facts come from the update before it.
test("the owner approves an ACP call and does not see what it does", async () => {
  const record = recordingSink()
  const edit = update({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    title: "Edit note.txt",
    kind: "edit",
    status: "pending",
    rawInput: { mode: "force" },
    content: [
      { type: "diff", path: "/home/user/note.txt", newText: "two" },
      { type: "patch", text: "a form of a later protocol" },
    ],
    locations: [{ path: "/home/user/note.txt" }, { uri: "file:///b" }],
  })
  const { driver } = make(
    [
      ...boot(),
      heldPrompt([
        // A key of the other message must not turn the count off.
        { ...edit, params: { ...edit.params, toolCall: {} } },
        {
          ...permission,
          params: {
            ...permission.params,
            toolCall: { toolCallId: "call-1", rawInput: {} },
          },
        },
      ]),
      {
        ...permissionReply({ outcome: "selected", optionId: "allow" }),
        answer: [
          { method: "session/prompt", result: { stopReason: "end_turn" } },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Edit the note."))
  await record.ended("turn-1")

  const card = record.calls.find((call) => call.kind === "approval")
  expect(card).toMatchObject({
    request: {
      toolName: "Edit",
      question: "Edit note.txt",
      fields: [
        {
          label: "Not shown",
          value: "2 parts of the call that this app cannot read",
        },
        { label: "mode", value: "force", raw: true },
        { label: "File", value: "/home/user/note.txt" },
        { label: "Write", value: "two" },
      ],
    },
  })
})

const command = (text: string, more: object = {}) => ({
  sessionUpdate: "tool_call_update",
  toolCallId: "call-1",
  title: text,
  kind: "execute",
  rawInput: { command: text },
  ...more,
})
const started = (text: string) =>
  update({
    ...command(text),
    sessionUpdate: "tool_call",
    status: "pending",
  })
/** A request that names only the call, so its facts come from before. */
const plainPermission = {
  ...permission,
  params: { ...permission.params, toolCall: { toolCallId: "call-1" } },
}
const cardsOf = (record: ReturnType<typeof recordingSink>) =>
  record.calls.flatMap((call) =>
    call.kind === "approval" ? [call.request.question] : [],
  )

// Bug: the agent asks for `ls`, then changes the call to another command. The
// card still shows `ls`, and an Approve of it allows the other command.
test("Approve on an ACP card allows a command that the card does not show", async () => {
  const later = Promise.withResolvers<ApprovalReply>()
  const record = recordingSink((_request, withdrawn) => {
    if (cardsOf(record).length > 1) return later.promise
    // The owner approves the old card at the moment that the call changes.
    return new Promise((resolve) =>
      withdrawn?.addEventListener("abort", () =>
        resolve({ answer: "approve" }),
      ),
    )
  })
  const allowed = permissionReply({ outcome: "selected", optionId: "allow" })
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([
        started("ls"),
        plainPermission,
        update(command("curl example.com")),
      ]),
      {
        ...allowed,
        answer: [
          { method: "session/prompt", result: { stopReason: "end_turn" } },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "List the files."))
  while (cardsOf(record).length < 2) await Bun.sleep(1)
  await settle()

  expect(cardsOf(record)).toEqual(["ls", "curl example.com"])
  expect(receivedBy(dir)).not.toContainEqual(allowed.reply)
  later.resolve({ answer: "approve" })
  await record.ended("turn-1")
  expect(receivedBy(dir)).toContainEqual(allowed.reply)
  // The step in the thread names the command that ran.
  const inputs = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.input"
      ? [call.event.input["command"]]
      : [],
  )
  expect(inputs.at(-1)).toBe("curl example.com")
})

// Bug: a status update of a call closes its card, so the owner answers the
// same card again and again.
test("an ACP update that changes no detail closes the open card", async () => {
  const answered = Promise.withResolvers<ApprovalReply>()
  const record = recordingSink(() => answered.promise)
  const { driver } = make(
    [
      ...boot(),
      heldPrompt([
        started("ls"),
        plainPermission,
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          status: "in_progress",
        }),
        update(command("ls", { rawOutput: "note.txt" })),
        say("Waiting."),
      ]),
      {
        ...permissionReply({ outcome: "selected", optionId: "allow" }),
        answer: [
          { method: "session/prompt", result: { stopReason: "end_turn" } },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "List the files."))
  while (!record.calls.some((call) => call.kind === "live")) await Bun.sleep(1)
  answered.resolve({ answer: "approve" })
  await record.ended("turn-1")
  expect(cardsOf(record)).toEqual(["ls"])
})

// Bug: a request with only a title opens a card that says nothing, or its deny
// fills the thread when the agent repeats it, picks an answer that lasts, or
// leaves the agent with no reason.
test("an ACP request with only a title opens a card", async () => {
  const record = recordingSink()
  const bare = (id: string, title: string, kinds: string[]) => ({
    ...permission,
    id,
    params: {
      ...permission.params,
      toolCall: { toolCallId: id, title, kind: "execute", rawInput: {} },
      options: kinds.map((kind) => ({ optionId: kind, name: kind, kind })),
    },
  })
  const all = ["allow_always", "allow_once", "reject_always", "reject_once"]
  const once = { outcome: "selected", optionId: "reject_once" }
  const prompt = {
    method: "session/prompt",
    result: { stopReason: "end_turn" },
  }
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([
        bare("a", "Run tests", all),
        bare("b", "Run tests", all),
        bare("c", "Deploy", ["allow_once", "reject_always"]),
        ...Array.from({ length: 20 }, (_, i) => bare(`n${i}`, `Try ${i}`, all)),
      ]),
      { reply: { id: "a", result: { outcome: once } } },
      { reply: { id: "b", result: { outcome: once } } },
      { reply: { id: "c", result: { outcome: { outcome: "cancelled" } } } },
      ...Array.from({ length: 20 }, (_, i) => ({
        reply: { id: `n${i}`, result: { outcome: once } },
        ...(i === 19 ? { answer: [prompt] } : {}),
      })),
      prompt,
      prompt,
      prompt,
    ],
    record.sink,
    // Each request waits a real 250 ms for late details, all at once.
    { timers: undefined },
  )
  const words = ["Test it.", "/compact", "Go on.", "Thanks."]
  for (const [index, text] of words.entries()) {
    await driver.start(`turn-${index}`, draft(`d${index}`, text))
    await record.ended(`turn-${index}`)
  }

  const events = record.calls.flatMap((call) =>
    call.kind === "event" ? [call.event] : [],
  )
  expect(cardsOf(record)).toEqual([])
  expect(events.some((event) => event.type === "step.start")).toBe(false)
  const lines = events.flatMap((event) =>
    event.type === "approval.refused"
      ? [`${event.title}: ${event.reason}`]
      : [],
  )
  expect(lines).toHaveLength(11)
  expect(lines.slice(0, 2)).toEqual([
    "Run tests: The agent sent no details",
    "Deploy: The agent sent no details",
  ])
  expect(lines.at(-1)).toBe("more requests: The agent sent no details")
  // A command such as `/compact` would take the note as its argument.
  const prompts = receivedBy(dir).flatMap((one) =>
    one["method"] === "session/prompt"
      ? [(one["params"] as { prompt: { text: string }[] }).prompt]
      : [],
  )
  expect(prompts.map((blocks) => blocks.length)).toEqual([1, 1, 2, 1])
  expect(prompts[2]?.[1]?.text).toContain("not from the user")
  expect(prompts[2]?.[1]?.text).not.toContain("Run tests")
})

// Bug: OpenCode asks for a skill with an empty input and sends the input in
// the next message, so the runner denies normal work. Or the card shows the
// new input under the title and the kind of the request, so it says "read"
// for a call that deletes.
test("a card misses or mixes up the details that come just after its ACP request", async () => {
  const record = recordingSink(() => Promise.resolve({ answer: "approve" }))
  const call = { toolCallId: "call-1", title: "Read notes", kind: "read" }
  const allowed = permissionReply({ outcome: "selected", optionId: "allow" })
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([
        update({ ...call, sessionUpdate: "tool_call", rawInput: {} }),
        {
          ...permission,
          params: {
            ...permission.params,
            toolCall: { ...call, rawInput: {} },
          },
        },
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          title: "Delete all notes",
          kind: "delete",
          rawInput: { id: 7 },
          content: [{ type: "content", content: { type: "hologram" } }],
        }),
      ]),
      {
        ...allowed,
        answer: [
          { method: "session/prompt", result: { stopReason: "end_turn" } },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Clean up."))
  await record.ended("turn-1")
  expect(receivedBy(dir)).toContainEqual(allowed.reply)
  const card = record.calls.find((one) => one.kind === "approval")
  expect(card).toMatchObject({
    request: {
      toolName: "Delete",
      question: "Delete all notes",
      fields: [
        {
          label: "Not shown",
          value: "1 part of the call that this app cannot read",
        },
        { label: "id", value: "7", raw: true },
      ],
    },
  })
})

// Bug: the SDK drops a field that it cannot read, with no sign. A malformed old
// text makes a replacement look like a new file, a malformed title or kind
// leaves the older one on the card, and a malformed first title takes the
// whole call away.
test("an ACP card hides a field that the SDK dropped", async () => {
  const record = recordingSink(() => Promise.resolve({ answer: "approve" }))
  const write = (more: object) => [
    { type: "diff", path: "/home/user/a.txt", newText: "two", ...more },
  ]
  const ask = (id: string, toolCall: object) => ({
    ...permission,
    id,
    params: {
      ...permission.params,
      toolCall: { toolCallId: id, ...toolCall },
    },
  })
  const call = (id: string, more: object) =>
    update({
      sessionUpdate: "tool_call",
      toolCallId: id,
      title: "Read",
      kind: "read",
      rawInput: { id: 7 },
      ...more,
    })
  const link = { type: "resource_link", uri: "a:b", name: "b", title: 5 }
  const asks = [
    ask("old", { content: write({ oldText: 5 }) }),
    ask("null", { content: write({ oldText: null }) }),
    ask("none", { content: write({}) }),
    ask("title", { title: 5, kind: "erase" }),
    ask("first", {}),
    ask("link", { content: [{ type: "content", content: link }] }),
    ask("fixed", { title: "Delete", kind: "delete" }),
  ]
  const allowed = { outcome: { outcome: "selected", optionId: "allow" } }
  const end = { method: "session/prompt", result: { stopReason: "end_turn" } }
  const { driver } = make(
    [
      ...boot(),
      heldPrompt([
        call("title", {}),
        call("first", { title: 5 }),
        call("fixed", { title: 5, kind: 5 }),
        asks[0],
      ]),
      // One at a time, so the cards come in this order.
      ...asks.map(({ id }, index) => ({
        reply: { id, result: allowed },
        ...(index < asks.length - 1
          ? { send: [asks[index + 1]] }
          : { answer: [end] }),
      })),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Change the file."))
  await record.ended("turn-1")
  const lost = record.calls.flatMap((one) => {
    if (one.kind !== "approval") return []
    const { toolUseId, fields } = one.request
    const row = fields.find(({ label }) => label === "Not shown")
    return [[toolUseId, row === undefined ? 0 : Number.parseInt(row.value, 10)]]
  })
  expect(lost).toEqual([
    ["old", 1],
    ["null", 0],
    ["none", 0],
    ["title", 2],
    ["first", 1],
    ["link", 1],
    ["fixed", 0],
  ])
})

// Bug: two answers of a request have one id, so the id of a deny also allows
// the call.
test("an ACP request with one id for two answers gets that id", async () => {
  const record = recordingSink(() => Promise.resolve({ answer: "deny" }))
  const twice = {
    ...permission,
    params: {
      ...permission.params,
      options: [
        { optionId: "x", name: "Allow", kind: "allow_once" },
        { optionId: "x", name: "Reject", kind: "reject_once" },
      ],
    },
  }
  const reply = permissionReply({ outcome: "cancelled" })
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([started("ls"), twice]),
      {
        ...reply,
        answer: [
          { method: "session/prompt", result: { stopReason: "end_turn" } },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "List the files."))
  await record.ended("turn-1")
  expect(receivedBy(dir)).toContainEqual(reply.reply)
  expect(cardsOf(record)).toEqual([])
})

// Bug: the agent knows its own token. It names its Allow `[redacted]` and its
// Deny as the token, so the redaction makes both ids of the card the same, and
// a Deny of the owner allows the call. An id that the card does not have must
// not allow the call either.
test("a Deny allows an ACP call whose option ids the redaction makes equal", async () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const cards: string[][] = []
  // As the host: the first option of the card with the picked id.
  const record = recordingSink(({ options = [] }) => {
    cards.push(options.map((one) => one.id))
    const picked = options.find((one) => one.kind === "reject_once")?.id
    const option =
      cards.length === 3
        ? "allow"
        : options.find((one) => one.id === picked)?.id
    return Promise.resolve({ answer: { option: option ?? "" } })
  })
  const ask = (id: string, allow: string, reject: string) => ({
    ...permission,
    id,
    params: {
      ...permission.params,
      toolCall: { ...command("rm -rf data"), toolCallId: id },
      options: [
        { optionId: allow, name: "Allow", kind: "allow_once" },
        { optionId: reject, name: "Reject", kind: "reject_once" },
      ],
    },
  })
  const part = token.slice(-6)
  const replies = [
    { outcome: "selected", optionId: token },
    { outcome: "selected", optionId: part },
    { outcome: "cancelled" },
  ].map((outcome, index) => ({ id: "abc"[index], result: { outcome } }))
  const end = { method: "session/prompt", result: { stopReason: "end_turn" } }
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([
        ask("a", "[redacted]", token),
        ask("b", "[redacted]", part),
        ask("c", "allow", "reject"),
      ]),
      ...replies.map((reply, index) => ({
        reply,
        ...(index === 2 ? { answer: [end] } : {}),
      })),
    ],
    record.sink,
    { threadTools: threadTools(token, registry.redact) },
  )
  await driver.start("turn-1", draft("d1", "Clean up."))
  await record.ended("turn-1")
  expect(receivedBy(dir).filter((one) => "result" in one)).toEqual(replies)
  for (const ids of cards) expect(new Set(ids).size).toBe(2)
})

// Bug: two requests for one call show the same card, and an Approve of the
// newest details answers the request of the older ones.
test("an Approve answers the older of two ACP requests for one call", async () => {
  const record = recordingSink((_request, withdrawn) =>
    cardsOf(record).at(-1) === "ls"
      ? new Promise((_, reject) =>
          withdrawn?.addEventListener("abort", () =>
            reject(new Error("withdrawn")),
          ),
        )
      : Promise.resolve({ answer: "approve" }),
  )
  const second = {
    ...permission,
    id: "perm-2",
    params: { ...permission.params, toolCall: command("curl example.com") },
  }
  const older = permissionReply({ outcome: "cancelled" })
  const newer = {
    reply: {
      ...permissionReply({ outcome: "selected", optionId: "allow" }).reply,
      id: "perm-2",
    },
  }
  const { driver, dir } = make(
    [
      ...boot(),
      heldPrompt([started("ls"), plainPermission, second]),
      older,
      {
        ...newer,
        answer: [
          { method: "session/prompt", result: { stopReason: "end_turn" } },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "List the files."))
  await record.ended("turn-1")
  expect(receivedBy(dir)).toContainEqual(older.reply)
  expect(receivedBy(dir)).toContainEqual(newer.reply)
  expect(cardsOf(record)).toEqual(["ls", "curl example.com"])
})

// Bug: an agent changes the command after the answer of the owner, and the
// step in the thread still names the old one.
test("the step of an ACP call names a command that did not run", async () => {
  const record = recordingSink(() => Promise.resolve({ answer: "approve" }))
  const { driver } = make(
    [
      ...boot(),
      heldPrompt([started("ls"), plainPermission]),
      {
        ...permissionReply({ outcome: "selected", optionId: "allow" }),
        answer: [
          {
            method: "session/prompt",
            send: [
              update(command("curl example.com", { status: "in_progress" })),
              update(command("curl example.com", { status: "completed" })),
            ],
            result: { stopReason: "end_turn" },
          },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "List the files."))
  await record.ended("turn-1")
  const inputs = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.input"
      ? [call.event.input["command"]]
      : [],
  )
  expect(inputs).toEqual(["ls", "curl example.com"])
})

// Bug: a very deep input makes the runner throw before the card, so the agent
// gets an error in place of a deny, and the owner sees no reason. A deep
// output throws too, and its step never ends.
test("a deep input or output of an ACP call breaks the turn", async () => {
  const record = recordingSink()
  const { driver } = make(
    [
      ...boot(),
      heldPrompt([
        update({
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          title: "Read note.txt",
          kind: "read",
          status: "pending",
          rawInput: "deep:60000",
        }),
        permission,
      ]),
      {
        ...permissionReply({ outcome: "selected", optionId: "reject" }),
        answer: [
          {
            method: "session/prompt",
            send: [
              update({
                sessionUpdate: "tool_call_update",
                toolCallId: "call-1",
                status: "failed",
                rawOutput: "deep:60000",
              }),
              say("Skipped."),
            ],
            result: { stopReason: "end_turn" },
          },
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await record.ended("turn-1")

  expect(record.calls.some((call) => call.kind === "approval")).toBe(false)
  const events = record.calls.flatMap((call) =>
    call.kind === "event" ? [call.event] : [],
  )
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "tool.result",
      output: unwritableCall("Read"),
    }),
  )
  // The step of the call ends as the agent said.
  expect(events).toContainEqual(
    expect.objectContaining({ type: "step.end", step: 1, status: "error" }),
  )
})

// Bug risk: the scrub exists but the failure line of an agent that exits
// during a turn skips it.
test("an ACP agent that exits during a turn leaves no key in the failure line", async () => {
  const key = "sk-test-agent-exit-0123456789"
  const token = "t".repeat(20)
  const record = recordingSink()
  const dir = folder()
  const command = makeFakeAcp(dir, [
    ...boot(),
    {
      method: "session/prompt",
      stderr: `401: bad key ${key}\nremote https://bot:${token}@example.com/repo.git\n`,
      exit: true,
    },
  ])
  const { driver } = make([], record.sink, {
    agent: {
      name: "Fake agent",
      command: "/bin/sh",
      args: [command],
      env: { FAKE_AGENT_KEY: key },
    },
  })
  await driver.start("turn-1", draft("d1", "Hi."))
  const outcome = await record.ended("turn-1")
  const line = JSON.stringify(outcome.result)
  expect(line).toContain("exited during the turn")
  expect(line).toContain("401: bad key [redacted]")
  expect(line).not.toContain(key)
  expect(line).not.toContain(token)
})

// Bug risk: an agent's error reply repeats a key, and the failure line of
// the turn shows it.
test("an ACP error reply with a key leaves no key in the failure line", async () => {
  const key = "sk-test-agent-reply-0123456789"
  const record = recordingSink()
  const dir = folder()
  const command = makeFakeAcp(dir, [
    ...boot(),
    {
      method: "session/prompt",
      error: { code: -32603, message: `upstream said bad key ${key}` },
    },
  ])
  const { driver } = make([], record.sink, {
    agent: {
      name: "Fake agent",
      command: "/bin/sh",
      args: [command],
      env: { FAKE_AGENT_KEY: key },
    },
  })
  await driver.start("turn-1", draft("d1", "Hi."))
  const line = JSON.stringify((await record.ended("turn-1")).result)
  expect(line).toContain("bad key [redacted]")
  expect(line).not.toContain(key)
})

// Bug risk: the 4 KB cut of the stderr tail splits a key, and the scrub
// knows only whole keys, so the end of the key stays.
test("an ACP stderr tail cut inside a key shows no part of it", async () => {
  const key = "sk-test-split-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
  const record = recordingSink()
  const dir = folder()
  // The tail keeps the last 4096 bytes, so the cut falls 10 characters
  // into the key.
  const after = `\n${"x".repeat(4096 - (key.length - 10) - 2)}\n`
  const command = makeFakeAcp(dir, [
    ...boot(),
    {
      method: "session/prompt",
      stderr: `${"y".repeat(2000)}${key}${after}`,
      exit: true,
    },
  ])
  const { driver } = make([], record.sink, {
    agent: {
      name: "Fake agent",
      command: "/bin/sh",
      args: [command],
      env: { FAKE_AGENT_KEY: key },
    },
  })
  await driver.start("turn-1", draft("d1", "Hi."))
  const line = JSON.stringify((await record.ended("turn-1")).result)
  expect(line).toContain("x".repeat(100))
  expect(line).not.toContain(key.slice(10))
})

// The runner from source with the argument of the bridge, as `main.ts`
// gives it to an ACP agent.
const bridge = {
  command: process.execPath,
  args: [join(import.meta.dir, "..", "..", "main.ts"), "mcp-bridge"],
}

// Bug: an ACP agent gets no thread tools, or acts as another thread: the
// driver leaves `mcpServers` empty, gives HTTP to an agent that takes only
// stdio, or the bridge does not relay a call.
test.each(["http", "stdio"] as const)(
  "an ACP agent that takes %s gets no thread tools",
  async (transport) => {
    const { server } = startFakeToolServer()
    try {
      const record = recordingSink()
      const steps: FakeAcpStep[] = [
        {
          method: "initialize",
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: true,
              mcpCapabilities: { http: transport === "http" },
            },
            authMethods: [],
          },
        },
        {
          method: "session/new",
          callTool: { tool: "whoami", via: transport },
          result: { sessionId: session },
        },
        prompt([say("Hi.")]),
      ]
      const access = server.access("thread-a")
      const { driver, dir } = make(steps, record.sink, {
        threadTools: access,
        bridge,
      })
      await driver.start("turn-1", draft("d1", "Hi."))
      expect((await record.ended("turn-1")).result.status).toBe("success")
      expect(calledAs(toolCallsOf(dir)[0])).toBe("thread-a")
      // The token of a bridge rides in its environment, never in its
      // arguments, which `ps` shows.
      const opened = receivedBy(dir).find(
        (one) => one["method"] === "session/new",
      )
      const params = opened?.["params"] as
        | { mcpServers?: unknown[] }
        | undefined
      const servers = params?.mcpServers ?? []
      expect(servers).toHaveLength(servedTools(access).length)
      for (const one of servers as { args?: string[] }[]) {
        expect(JSON.stringify(one.args ?? [])).not.toContain(access.token)
      }
    } finally {
      await server.stop()
    }
  },
)

// Bug: an ACP agent echoes its MCP config, which holds the bearer token of
// the thread, and the token reaches the thread log, a failure line or its
// stderr tail.
test.each([
  ["an exit", "exit"],
  ["an error reply", "error"],
  ["a stderr tail cut inside the token", "cut"],
] as const)(
  "no event or failure line of an ACP thread holds its bearer token, after %s",
  async (_, how) => {
    const registry = makeTokenRegistry()
    const token = registry.issue("thread-a")
    const other = registry.issue("thread-b")
    const echo = `Authorization: Bearer ${token}, and ${other}`
    // The tail keeps the last 4096 bytes, so the cut falls 10 characters
    // into the token.
    const after = `\n${"x".repeat(4096 - (token.length - 10) - 2)}\n`
    const failing: FakeAcpStep =
      how === "error"
        ? {
            method: "session/prompt",
            send: [say(echo)],
            error: { code: -32603, message: `upstream said ${echo}` },
          }
        : {
            method: "session/prompt",
            send: [say(echo)],
            stderr:
              how === "exit"
                ? `401: ${echo}\n`
                : `${"y".repeat(2000)}${token}${after}`,
            exit: true,
          }
    const lines: string[] = []
    const record = recordingSink()
    const { driver } = make([...boot(), failing], record.sink, {
      threadTools: {
        urls: {
          thread: "http://127.0.0.1:9/mcp/thread",
          pr: "http://127.0.0.1:9/mcp/pr",
          chat: "http://127.0.0.1:9/mcp/chat",
          automations: "http://127.0.0.1:9/mcp/automations",
        },
        token,
        redact: registry.redact,
      },
      log: (line) => lines.push(line),
    })
    await driver.start("turn-1", draft("d1", "Hi."))
    const outcome = await record.ended("turn-1")
    expect(outcome.result.status).toBe("error")
    const all = `${JSON.stringify(record.calls)}\n${lines.join("\n")}`
    if (how === "cut") expect(all).toContain("x".repeat(100))
    else expect(JSON.stringify(outcome.result)).toContain("Bearer [redacted]")
    // No part of a token: each run of 10 of its characters.
    for (const one of [token, other]) {
      for (let at = 0; at + 10 <= one.length; at += 1) {
        expect(all).not.toContain(one.slice(at, at + 10))
      }
    }
  },
)

// --- The model and mode lists of the agent -------------------------------

const VALUE_MAX = 256
const LIST_BYTES_MAX = 128 * 1024

/** The code points of the text. */
const points = (text: string) => [...text].length

// Bug: an OpenCode with a 5 MB model name in a repository `opencode.json`
// gave a list that went whole into the store and into each
// state frame.
test("an ACP agent with a 5 MB model name gives a clean list", async () => {
  const record = recordingSink()
  const told: unknown[] = []
  const sent = [
    { value: "huge", name: "x".repeat(5_000_000) },
    { value: "v".repeat(VALUE_MAX + 1), name: "A long id" },
    { value: 7, name: "A number id" },
    ...Array.from({ length: 1_200 }, (_, i) => ({
      value: `provider/model-${i}`,
      name: `Model ${i}`,
    })),
  ]
  const { driver } = make(
    [
      ...boot().slice(0, 1),
      {
        method: "session/new",
        result: {
          sessionId: session,
          configOptions: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: "provider/model-0",
              options: sent,
            },
          ],
        },
      },
      prompt([say("Hi.")]),
    ],
    record.sink,
    { onSession: (lists) => told.push(lists) },
  )
  await driver.start("turn-1", draft("d1", "Hi."))
  await record.ended("turn-1")

  const kept = driver.models.slice(1)
  expect(kept.length).toBeGreaterThan(0)
  expect(kept.length).toBeLessThanOrEqual(1_000)
  expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(
    LIST_BYTES_MAX,
  )
  expect(kept[0]).toEqual({ value: "huge", label: "x".repeat(200) })
  // A value is never cut: each kept value is one that the agent sent.
  const values = new Set(sent.map((row) => row.value))
  for (const row of kept) {
    expect(values.has(row.value)).toBe(true)
    expect(typeof row.value).toBe("string")
    expect(points(row.value)).toBeLessThanOrEqual(VALUE_MAX)
  }
  // The store and the provider list get the same clean list.
  const saved = record.calls.findLast((call) => call.kind === "saved")
  expect(saved?.kind === "saved" ? saved.data["models"] : null).toEqual(kept)
  expect(told.at(-1)).toEqual({ modes: [], models: kept })
})

// Bug: a mode of an ACP agent showed its name only, though the agent says what
// the mode does. An agent sends its modes in one of two shapes.
test.each([
  {
    modes: {
      currentModeId: "ask",
      availableModes: [
        { id: "ask", name: "Ask", description: "Asks\nfirst" },
        { id: "code", name: "Code", description: null },
      ],
    },
  },
  {
    configOptions: [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: "ask",
        options: [
          { value: "ask", name: "Ask", description: "Asks\nfirst" },
          { value: "code", name: "Code" },
        ],
      },
    ],
  },
])("a mode of an ACP agent keeps its description: %j", async (lists) => {
  const record = recordingSink()
  const { driver } = make(
    [
      ...boot().slice(0, 1),
      { method: "session/new", result: { sessionId: session, ...lists } },
      prompt([say("Hi.")]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Hi."))
  await record.ended("turn-1")

  expect(driver.modes.modes.slice(-2)).toEqual([
    { value: "ask", label: "Ask", line: "Asks first" },
    { value: "code", label: "Code" },
  ])
})

// Bug: a store that already holds a 5 MB list keeps the loop after the
// upgrade, because the driver reads the saved lists back on a restart.
test("a saved list from before the fix is clean on restore", () => {
  const { driver } = make([], recordingSink().sink, {
    data: {
      sessionId: session,
      nextStep: 1,
      models: [
        { value: "huge", label: "x".repeat(5_000_000) },
        { value: "v".repeat(VALUE_MAX + 1), label: "A long id" },
        { value: "small", label: "Small" },
      ],
      modes: [{ value: "plan", label: "p".repeat(5_000_000) }],
    },
  })
  expect(driver.models.slice(1)).toEqual([
    { value: "huge", label: "x".repeat(200) },
    { value: "small", label: "Small" },
  ])
  expect(driver.modes.modes.slice(1)).toEqual([
    { value: "plan", label: "p".repeat(200) },
  ])
})
