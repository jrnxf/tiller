import { isRunnerLineId } from "@jrnxf/tiller/chat/protocol"
import { afterAll, afterEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { makeTokenRegistry } from "../../mcp/registry"
import {
  AskRefused,
  type ApprovalAsk,
  type ApprovalReply,
  type DriverSink,
  type TurnOutcome,
} from "../../queue/types"
import {
  driverContract,
  recordingSink,
  type DriverScenario,
  type MadeDriver,
} from "../contract"
import { toolCallsOf } from "../fake-tool-call"
import { calledAs, startFakeToolServer, turnTools } from "../fake-tool-server"
import { NO_NOTE_LINE } from "./asks"
import { holdsDataFolder, makeCodexDriver, type Timers } from "./driver"
import {
  commandPidsOf,
  makeFakeCodex,
  openTurnsOf,
  receivedBy,
  startsOf,
  tempsOf,
  type FakeCodexStep,
} from "./fake-app-server"
import { codexServerName } from "./map"

const folders: string[] = []
const drivers: { dispose(): Promise<void> }[] = []

// Each driver reads the owner's Codex config (`ownerUntrusts`). The tests
// give it a throwaway `CODEX_HOME`, never the real `~/.codex`. The check of a
// lasting grant reads the git config, so git gets a throwaway home too.
const codexHome = mkdtempSync(join(tmpdir(), "codex-home-"))
const testEnv = {
  CODEX_HOME: codexHome,
  HOME: codexHome,
  XDG_CONFIG_HOME: undefined,
  GIT_CONFIG_GLOBAL: undefined,
  GIT_CONFIG_NOSYSTEM: "1",
  // Each one takes the lasting answer of a tool at a web address away.
  HTTPS_PROXY: undefined,
  https_proxy: undefined,
  ALL_PROXY: undefined,
  all_proxy: undefined,
  SSL_CERT_FILE: undefined,
  NIX_SSL_CERT_FILE: undefined,
  SSL_CERT_DIR: undefined,
  CODEX_CA_CERTIFICATE: undefined,
}
const savedEnv = Object.keys(testEnv).map(
  (key) => [key, process.env[key]] as const,
)
function setEnv(entries: Iterable<readonly [string, string | undefined]>) {
  for (const [key, value] of entries) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
setEnv(Object.entries(testEnv))
afterAll(() => {
  setEnv(savedEnv)
  rmSync(codexHome, { recursive: true, force: true })
})

afterEach(async () => {
  for (const driver of drivers.splice(0)) await driver.dispose()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

function folder() {
  // The temp folder of a Mac is behind a link, and a link gets no lasting
  // answer.
  const path = realpathSync(mkdtempSync(join(tmpdir(), "codex-driver-")))
  folders.push(path)
  return path
}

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

// --- The wire of the fake Codex ------------------------------------------

// Unique, as in Codex: a stop looks for the processes of the thread on the
// whole machine, and another run of this file can be there.
const thread = `thr-${crypto.randomUUID()}`
const note = (method: string, params: unknown) => ({ method, params })
const turnOf = (id: string, status = "inProgress", error: unknown = null) => ({
  id,
  items: [],
  status,
  error,
  durationMs: null,
})
const turnStarted = (turn: string) =>
  note("turn/started", { threadId: thread, turn: turnOf(turn) })
const turnCompleted = (turn: string, status = "completed") =>
  note("turn/completed", { threadId: thread, turn: turnOf(turn, status) })
const item = (phase: "started" | "completed", turn: string, one: unknown) =>
  note(`item/${phase}`, { threadId: thread, turnId: turn, item: one })
const agentMessage = (id: string, text: string) => ({
  type: "agentMessage",
  id,
  text,
  phase: null,
})
/** The item of a message that the agent reads, with the id of its steer. */
const readBack = (turn: string, id: string) =>
  item("started", turn, {
    type: "userMessage",
    id: `item-${id}`,
    clientId: id,
    content: [],
  })
const command = (
  id: string,
  status: string,
  output: string | null = null,
  exitCode: number | null = null,
) => ({
  type: "commandExecution",
  id,
  // Codex 0.167.1 runs each command in a login shell.
  command: "/bin/zsh -lc 'cat note.txt'",
  cwd: "/home/user",
  status,
  aggregatedOutput: output,
  exitCode,
})
const delta = (method: string, turn: string, itemId: string, text: string) =>
  note(method, { threadId: thread, turnId: turn, itemId, delta: text })

/**
 * `owner` is the config of the owner, with no key of the folder. `own` is what
 * the folder `cwd` sets.
 */
function boot(
  how: "start" | "resume" = "start",
  owner: Record<string, unknown> = {},
  own: Record<string, unknown> = {},
  cwd = "/",
): FakeCodexStep[] {
  return [
    {
      method: "initialize",
      result: { userAgent: "codex_cli_rs/0.167.1 (Mac OS 26.1.0; arm64)" },
    },
    { method: "initialized" },
    {
      method: "account/read",
      result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true },
    },
    { method: "config/read", result: { config: owner, origins: {} } },
    {
      method: "config/read",
      result: {
        layers: [
          {
            name: { type: "project", dotCodexFolder: join(cwd, ".codex") },
            config: own,
          },
        ],
      },
    },
    {
      method: how === "start" ? "thread/start" : "thread/resume",
      result: { thread: { id: thread }, model: "gpt-test" },
    },
  ]
}

function answer(turn: string, text: string): unknown[] {
  return [
    turnStarted(turn),
    item("started", turn, agentMessage(`m-${turn}`, "")),
    delta("item/agentMessage/delta", turn, `m-${turn}`, text),
    item("completed", turn, agentMessage(`m-${turn}`, text)),
    note("thread/tokenUsage/updated", {
      threadId: thread,
      turnId: turn,
      tokenUsage: {
        last: {
          totalTokens: 120,
          inputTokens: 100,
          cachedInputTokens: 40,
          cacheWriteInputTokens: 0,
          outputTokens: 20,
          reasoningOutputTokens: 5,
        },
      },
    }),
    turnCompleted(turn),
  ]
}

const startTurn = (turn: string, after: unknown[] = []): FakeCodexStep => ({
  method: "turn/start",
  result: { turn: turnOf(turn) },
  after,
})
// Codex keeps no command of these scripts after the interrupt.
const noTerminals: FakeCodexStep = {
  method: "thread/backgroundTerminals/list",
  result: { data: [] },
}
const interruptTurn = (turn: string): FakeCodexStep => ({
  method: "turn/interrupt",
  result: {},
  after: [turnCompleted(turn, "interrupted")],
})
// The command waits for its result until a steer or a stop.
const heldCommand = (turn: string) => [
  turnStarted(turn),
  item("started", turn, command("c1", "inProgress")),
]
// Codex asks before it runs the held command.
const commandApproval = (turn: string, id = 50) => ({
  id,
  method: "item/commandExecution/requestApproval",
  params: {
    kind: "command",
    threadId: thread,
    turnId: turn,
    itemId: "c1",
    startedAtMs: 0,
    environmentId: null,
    reason: null,
    command: "/bin/zsh -lc 'curl -sI https://example.com'",
    cwd: "/home/user",
  },
})
const userInput = (turn: string, questions: unknown[], id = 60) => ({
  id,
  method: "item/tool/requestUserInput",
  params: {
    threadId: thread,
    turnId: turn,
    itemId: "q1",
    questions,
    isBlocking: true,
    autoResolutionMs: null,
  },
})
const askOne = (
  id: string,
  question: string,
  options: unknown[] | null,
  isSecret = false,
) => ({ id, header: id, question, isOther: true, isSecret, options })
function scriptOf(scenario: DriverScenario): FakeCodexStep[] {
  switch (scenario) {
    case "answer":
      return [...boot(), startTurn("t1", answer("t1", "Hi."))]
    case "approval":
      return [
        ...boot(),
        startTurn("t1", [...heldCommand("t1"), commandApproval("t1")]),
        { reply: { id: 50, result: { decision: "cancel" } } },
        interruptTurn("t1"),
        noTerminals,
      ]
    case "resume":
      return [...boot("resume"), startTurn("t1", answer("t1", "Back."))]
    case "silent":
      return [...boot(), startTurn("t1"), interruptTurn("t1")]
    // Codex runs in a group of its own, so the held tool call of its
    // process serves the case.
    case "tool-held":
    case "process-held":
      return [
        ...boot(),
        startTurn("t1", heldCommand("t1")),
        {
          method: "turn/steer",
          result: { turnId: "t1" },
          after: [
            item("completed", "t1", command("c1", "completed", "a note", 0)),
            readBack("t1", "d2"),
            ...answer("t1", "Bye.").slice(1),
          ],
        },
        interruptTurn("t1"),
        noTerminals,
      ]
  }
}

function make(
  steps: FakeCodexStep[],
  sink: DriverSink,
  extra: Partial<Parameters<typeof makeCodexDriver>[0]> = {},
) {
  const dir = folder()
  const clock = fakeClock()
  const driver = makeCodexDriver({
    sink,
    path: makeFakeCodex(dir, steps),
    cwd: dir,
    options: () => ({ model: "", mode: "auto" }),
    records: join(dir, "shells"),
    now: clock.now,
    timers: clock.timers,
    log: () => {},
    ...extra,
  })
  drivers.push(driver)
  return { driver, clock, dir }
}

/** Whether the process runs. A zombie has ended. */
function runs(pid: number) {
  const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)])
  const stat = stdout.toString().trim()
  return stat !== "" && !stat.startsWith("Z")
}

// Resolves when the fake app-server reported a Codex turn open.
async function opened(dir: string) {
  const deadline = Date.now() + 5_000
  while (openTurnsOf(dir).length === 0) {
    if (Date.now() > deadline) throw new Error("Codex opened no turn.")
    await Bun.sleep(10)
  }
}

driverContract(
  "the Codex driver",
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
      // The steer of the fake Codex ends the command.
      release: () => {},
      // The silent turn stands still once Codex took it: a stop before
      // that could not tell a stop that waits from one that does not.
      held: () =>
        scenario === "silent" ? still.then(() => opened(dir)) : still,
      data: { threadId: thread, nextStep: 4 },
      idle: async () => clock.advance(120_000),
      // A Codex turn that the fake app-server reported open still runs,
      // unless its process is gone.
      running: () => !gone && openTurnsOf(dir).length > 0,
    }
  },
  { processPerTurn: false },
)

const draft = (id: string, text: string) => ({ id, text })

// Bug: a steer while a command runs goes out as `turn/start`, which Codex
// takes as a second turn, so the owner sees two answers for one turn.
test("a steer during a Codex command starts a second turn", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver, dir } = make(scriptOf("tool-held"), {
    ...record.sink,
    event(turn, event) {
      record.sink.event(turn, event)
      if (event.type === "tool.input") held()
    },
  })
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  await driver.steer("turn-1", draft("d2", "Then say bye."))
  const outcome = await record.ended("turn-1")

  expect(outcome.result).toMatchObject({ status: "success", text: "Bye." })
  const sent = receivedBy(dir)
  expect(sent.filter((one) => one.method === "turn/start")).toHaveLength(1)
  expect(sent.find((one) => one.method === "turn/steer")?.params).toEqual({
    threadId: thread,
    clientUserMessageId: "d2",
    input: [{ type: "text", text: "Then say bye.", text_elements: [] }],
    expectedTurnId: "t1",
  })
  const tool = record
    .eventsOf("turn-1")
    .find((event) => event.type === "tool.result")
  expect(tool).toMatchObject({ isError: false, output: "a note" })
  // The owner reads the command as Codex shows it, with no shell around it.
  expect(
    record.eventsOf("turn-1").find((event) => event.type === "tool.input"),
  ).toMatchObject({ input: { command: "cat note.txt" } })
})

// Bug: Codex accepts a message while a command runs, and drops it at a stop
// before the next model call. The thread showed it as read, with no answer.
test("a message that came just before a stop gets no answer", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", heldCommand("t1")),
      { method: "turn/steer", result: { turnId: "t1" } },
      interruptTurn("t1"),
      noTerminals,
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  await driver.steer("turn-1", draft("d2", "Then say bye."))
  await driver.stop("turn-1")
  // The queue sends each message that the outcome names as the next turn.
  expect((await record.ended("turn-1")).unread).toEqual(["d2"])
  expect(record.eventsOf("turn-1")).not.toContainEqual({
    type: "steer.read",
    id: "d2",
  })
})

// Bug: a Codex that names no message in its items would make each message that
// the agent read go out a second time.
test("a message that an older Codex read goes out again", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        item("started", "t1", { type: "userMessage", id: "u1", content: [] }),
        item("started", "t1", command("c1", "inProgress")),
      ]),
      {
        method: "turn/steer",
        result: { turnId: "t1" },
        after: answer("t1", "Bye.").slice(1),
      },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  await driver.steer("turn-1", draft("d2", "Then say bye."))
  expect((await record.ended("turn-1")).unread).toBeUndefined()
  expect(record.eventsOf("turn-1")).toContainEqual({
    type: "steer.read",
    id: "d2",
  })
})

// Bug: Codex hangs before it accepts a message. The runner waited for it, and
// runs one command of a thread at a time, so a stop had no effect.
test("a stop waits behind a message that Codex never accepts", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver, clock } = make(
    [...boot(), startTurn("t1", heldCommand("t1")), { method: "turn/steer" }],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  const sent = driver.steer("turn-1", draft("d2", "Then say bye."))
  clock.advance(1_000)
  await sent
  // A slow Codex with no stop keeps its work.
  clock.advance(60_000)
  expect(record.endsOf("turn-1")).toHaveLength(0)
  const stopped = driver.stop("turn-1")
  clock.advance(5_000)
  await stopped
  expect((await record.ended("turn-1")).unread).toEqual(["d2"])
})

// Bug: each message to a Codex that hangs held the thread for 1s, so a stop
// after eight messages waited 8s before it began.
test("a stop waits 1s for each message that Codex does not answer", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const ids = ["d2", "d3", "d4", "d5"]
  const { driver, clock } = make(
    [
      ...boot(),
      startTurn("t1", heldCommand("t1")),
      ...ids.map(() => ({ method: "turn/steer" })),
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  // The runner gives the driver one command of a thread at a time.
  const all = (async () => {
    for (const id of ids) await driver.steer("turn-1", draft(id, id))
    await driver.stop("turn-1")
  })()
  // A timer with no time left still needs a step of the clock.
  const settle = async () => {
    for (let n = 0; n < 20; n += 1) {
      await Bun.sleep(0)
      clock.advance(0)
    }
  }
  clock.advance(1_000)
  await settle()
  clock.advance(5_000)
  await all
  expect((await record.ended("turn-1")).unread).toEqual(ids)
})

// Bug: Codex refuses a message in a turn that runs on. It stayed in the turn
// until the end, so the owner could not remove it, and a later message of the
// queue could go first. The end of the turn must not name it again.
test("a message that Codex refuses waits for the end of the turn", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", heldCommand("t1")),
      {
        method: "turn/steer",
        error: { code: -32600, message: "cannot steer a review turn" },
      },
      interruptTurn("t1"),
      noTerminals,
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  // The queue keeps a message that the driver rejects.
  const sent = driver.steer("turn-1", draft("d2", "Then say bye."))
  await expect(sent).rejects.toThrow("turn/steer")
  await driver.stop("turn-1")
  expect((await record.ended("turn-1")).unread).toBeUndefined()
})

// Bug: Codex sends the end of a command after `turn/completed` of an
// interrupt, and the driver writes it into a turn that already ended.
test("a stop leaves a Codex turn that writes after its result", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", heldCommand("t1")),
      {
        method: "turn/interrupt",
        result: {},
        after: [
          turnCompleted("t1", "interrupted"),
          delta("item/commandExecution/outputDelta", "t1", "c1", "late"),
          item("completed", "t1", command("c1", "failed", "late", 130)),
          turnCompleted("t1"),
        ],
      },
      noTerminals,
      startTurn("t2", answer("t2", "Hi.")),
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  await driver.stop("turn-1")
  // The next turn starts at once in the same process. Its answer comes
  // after each late line of the turn before.
  await driver.start("turn-2", draft("d2", "Say hi."))
  await record.ended("turn-2")

  const end = record.calls.findIndex(
    (call) => call.kind === "ended" && call.turn === "turn-1",
  )
  expect(
    record.calls
      .slice(end + 1)
      .filter((call) => "turn" in call && call.turn === "turn-1"),
  ).toEqual([])
  expect(record.endsOf("turn-1")).toHaveLength(1)
  const first = record.endsOf("turn-1")[0]
  expect(first?.kind === "ended" && first.outcome.result.status).toBe("error")
  // The open command step ends as stopped, with no late result.
  expect(
    record.eventsOf("turn-1").filter((event) => event.type === "tool.result"),
  ).toEqual([])
  expect(record.eventsOf("turn-1").at(-1)).toMatchObject({
    type: "step.end",
    kind: "tool",
    status: "stopped",
  })
})

// Bug: the page says "stopped" for a command that runs on, as Codex keeps a
// command after an interrupt. With no answer to the list, Codex ends, and its
// command must not outlive it. A command of an earlier turn stays.
test.each([
  ["Codex ends it", true],
  ["Codex cannot end it", false],
])("a stop leaves a Codex command running: %s", async (_, can) => {
  const running: boolean[] = []
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const terminal = (itemId: string, processId: string) => ({
    itemId,
    processId,
  })
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        item("started", "t1", command("c0", "inProgress")),
        turnCompleted("t1"),
      ]),
      { ...startTurn("t2", heldCommand("t2")), command: "start" },
      interruptTurn("t2"),
      {
        method: "thread/backgroundTerminals/list",
        ...(can
          ? { result: { data: [terminal("c0", "7"), terminal("c1", "8")] } }
          : { error: { code: -32600, message: "unknown variant" } }),
      },
      {
        method: "thread/backgroundTerminals/terminate",
        command: "end",
        result: { terminated: true },
        after: [item("completed", "t2", command("c1", "failed", "", -1))],
      },
      ...(can ? [] : boot("resume")),
      startTurn("t3", answer("t3", "Back.")),
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (turn === "turn-2" && event.type === "tool.input") held()
      },
      ended(turn, outcome) {
        if (turn === "turn-2") running.push(...commandPidsOf(dir).map(runs))
        record.sink.ended(turn, outcome)
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Start the server."))
  await record.ended("turn-1")
  await driver.start("turn-2", draft("d2", "Run the check."))
  await still
  expect(commandPidsOf(dir).map(runs)).toEqual([true, true])
  await driver.stop("turn-2")

  // Both ended before the page could say "stopped".
  expect(running).toEqual([false, false])
  expect(record.eventsOf("turn-2").at(-1)).toMatchObject({
    type: "step.end",
    status: "stopped",
  })
  const ends = receivedBy(dir).filter(
    ({ method }) => method === "thread/backgroundTerminals/terminate",
  )
  expect(ends.map((one) => one.params)).toEqual(
    can ? [{ threadId: thread, processId: "8" }] : [],
  )
  // The command of the earlier turn ends with Codex, and the thread says so.
  const lost = linesOf(await record.ended("turn-2")).filter((line) =>
    line.includes("What an earlier turn left running"),
  )
  expect(lost).toHaveLength(can ? 0 : 1)
  await driver.start("turn-3", draft("d3", "Go on."))
  expect((await record.ended("turn-3")).result.text).toBe("Back.")
})

// Bug: Codex dies just after the stop, before it ends the command, and the
// command runs on while the thread says "stopped".
test("a command outlives a Codex that dies during the stop", async () => {
  const running: boolean[] = []
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver, dir } = make(
    [
      ...boot(),
      {
        ...startTurn("t1", heldCommand("t1")),
        command: "start",
        commandItem: "c1",
      },
      { method: "turn/interrupt", exit: true },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
      ended(turn, outcome) {
        running.push(...commandPidsOf(dir).map(runs))
        record.sink.ended(turn, outcome)
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Run the check."))
  await still
  expect(commandPidsOf(dir).map(runs)).toEqual([true, true])
  await driver.stop("turn-1")
  expect(running).toEqual([false, false])
})

// Bug: a command that an earlier turn left in the background ends as Codex
// dies in a later turn, and the thread does not say so.
test.each([
  ["with no stop", false],
  ["after a stop", true],
])("the work of an earlier turn ends unseen: %s", async (_, stop) => {
  const record = recordingSink()
  let started: () => void = () => {}
  const inTurn = new Promise<void>((resolve) => (started = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        item("started", "t1", command("c0", "inProgress")),
        turnCompleted("t1"),
      ]),
      { ...startTurn("t2", heldCommand("t2")), exit: !stop },
      { method: "turn/interrupt", exit: true },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (turn === "turn-2" && event.type === "tool.input") started()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Start the server."))
  await record.ended("turn-1")
  await driver.start("turn-2", draft("d2", "Run the check."))
  if (stop) {
    await inTurn
    await driver.stop("turn-2")
  }
  const outcome = await record.ended("turn-2")
  // The thread takes no event of a turn after its stop.
  expect(
    linesOf(stop ? outcome : { lines: record.eventsOf("turn-2") }),
  ).toEqual([
    "Codex exited. What an earlier turn left running in the background ended too.",
  ])
})

// The wire of a sub-agent: a thread of its own in the same Codex process.
const agentTurn = (method: string, agent: string, status?: string) =>
  note(method, { threadId: agent, turn: turnOf(`${agent}-turn`, status) })
const agentStarted = (turn: string, agent: string) => [
  item("started", turn, {
    type: "subAgentActivity",
    id: `call-${agent}`,
    kind: "started",
    agentThreadId: agent,
  }),
  agentTurn("turn/started", agent),
]
const agentAsks = (id: number, agent: string, text: string) => {
  const ask = commandApproval(`${agent}-turn`, id)
  const shell = `/bin/zsh -lc '${text}'`
  return { ...ask, params: { ...ask.params, threadId: agent, command: shell } }
}
const agentName = (path: string): FakeCodexStep => ({
  method: "thread/read",
  result: {
    thread: {
      agentNickname: "Kant",
      source: { subAgent: { thread_spawn: { agent_path: path } } },
    },
  },
})
const decided = (
  id: number,
  decision: string,
  after: unknown[] = [],
): FakeCodexStep => ({ reply: { id, result: { decision } }, after })

/** The lines for the owner in the events that come with the end of a turn. */
const linesOf = ({ lines }: Pick<TurnOutcome, "lines">) =>
  (lines ?? []).flatMap((event) =>
    event.type === "tool.result" ? event.output : [],
  )

/** A sink whose owner answers each card by hand, by a text of its question. */
function heldCards(begin?: () => Promise<boolean>) {
  type Card = {
    turn: string
    ask: ApprovalAsk
    withdrawn: AbortSignal | undefined
    answer: (answer: ApprovalReply["answer"], note?: string) => void
  }
  const cards: Card[] = []
  let look: () => void = () => {}
  const record = recordingSink(undefined, undefined, begin)
  const sink: DriverSink = {
    ...record.sink,
    approval: (turn, ask, withdrawn) =>
      new Promise((resolve, reject) => {
        withdrawn?.addEventListener("abort", () => reject(new Error("gone")))
        const answer: Card["answer"] = (one, words) => {
          cards.splice(cards.indexOf(card), 1)
          resolve({
            answer: one,
            ...(words === undefined ? {} : { note: words }),
          })
        }
        const card = { turn, ask, withdrawn, answer }
        cards.push(card)
        look()
      }),
  }
  async function card(text: string): Promise<Card> {
    for (;;) {
      const one = cards.find(({ ask }) => ask.question.includes(text))
      if (one !== undefined) return one
      await new Promise<void>((resolve) => (look = resolve))
    }
  }
  return { ...record, sink, card }
}

// Bug: a sub-agent that needs an approval never gets one, as the owner sees no
// card, or a card that does not say who asks and for which file. Its card goes
// away when the main agent ends its turn first.
test("the owner cannot answer a sub-agent of Codex", async () => {
  const record = heldCards()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        ...agentStarted("t1", "one"),
        ...agentStarted("t1", "two"),
        agentAsks(51, "one", "touch /one"),
      ]),
      {
        ...agentName("/root/check_tests"),
        after: [
          note("item/started", {
            threadId: "two",
            turnId: "two-turn",
            item: {
              type: "fileChange",
              id: "f1",
              status: "inProgress",
              changes: [{ path: "/etc/hosts", kind: { type: "add" } }],
            },
          }),
          {
            id: 52,
            method: "item/fileChange/requestApproval",
            params: { threadId: "two", turnId: "two-turn", itemId: "f1" },
          },
        ],
      },
      {
        ...agentName("/root/fix_docs"),
        after: answer("t1", "Done.").slice(1),
      },
      decided(51, "accept", [agentAsks(53, "one", "touch /two")]),
      agentName("/root/check_tests"),
      decided(53, "accept"),
      decided(52, "decline"),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Give it to two agents."))
  const command = await record.card("check_tests")
  const change = await record.card("fix_docs")
  expect(command.ask.question).toContain("touch /one")
  expect(change.ask.question).toContain("/etc/hosts")
  // Codex would keep a lasting answer for this one sub-agent only.
  for (const { ask } of [command, change]) {
    expect(ask.options?.map(({ kind }) => kind)).not.toContain("allow_always")
  }
  command.answer("approve")
  const second = await record.card("touch /two")
  expect(second.turn).toBe("turn-1")
  second.answer("approve")
  change.answer("deny")
  const { result } = await record.ended("turn-1")
  expect(result).toMatchObject({ status: "success", text: "Done." })
})

// Bug: a sub-agent asks after its turn ended, and the owner gets no card. When
// a message of the owner starts a turn at that moment, the ask is lost with no
// word. The line of a long command must not show the half of a secret.
test("the ask of a sub-agent with no turn is lost", async () => {
  const name = "TILLER_TEST_API_KEY"
  const secret = "demo-9f8e7d6c5b4a3210"
  const long = `echo ${"x".repeat(170)} ${secret} end`
  let free = true
  let refused: () => void = () => {}
  const declined = new Promise<void>((resolve) => (refused = resolve))
  const record = heldCards(() => Promise.resolve(free))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        ...answer("t1", "Done."),
        agentAsks(51, "one", "touch /later"),
      ]),
      agentName("/root/one"),
      decided(51, "accept", [agentAsks(52, "one", long)]),
      agentName("/root/one"),
      decided(52, "decline"),
      startTurn("t2", answer("t2", "Hi.")),
    ],
    record.sink,
    {
      log(text) {
        if (text.includes("declined Codex")) refused()
      },
    },
  )
  process.env[name] = secret
  try {
    await driver.start("turn-1", draft("d1", "Give it to an agent."))
    await record.ended("turn-1")
    const later = await record.card("touch /later")
    expect(later.turn).not.toBe("turn-1")
    // The log says why the turn opened: no task ended.
    expect(record.calls).toContainEqual({
      kind: "begin",
      turn: later.turn,
      origin: "approval",
    })
    free = false
    later.answer("approve")
    const { result } = await record.ended(later.turn)
    expect(result.status).toBe("success")
    await declined
    await driver.start("turn-2", draft("d2", "Go on."))
    await record.ended("turn-2")
  } finally {
    delete process.env[name]
  }
  const said = record
    .eventsOf("turn-2")
    .flatMap((event) => (event.type === "tool.result" ? event.output : []))
  expect(said).toEqual([expect.stringContaining("echo xxx")])
  expect(said.join()).not.toContain("demo-")
})

// Bug: the main agent interrupts a sub-agent that waits for the owner. Its card
// stays, no answer has an effect, and the turn never ends.
test("the card of a sub-agent that ended stays open", async () => {
  const record = heldCards()
  let taken: () => void = () => {}
  const steered = new Promise<void>((resolve) => (taken = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [turnStarted("t1"), agentAsks(51, "one", "touch /one")]),
      agentName("/root/one"),
      {
        method: "turn/steer",
        result: { turnId: "t1" },
        after: [
          note("serverRequest/resolved", { threadId: "one", requestId: 51 }),
          readBack("t1", "d2"),
          ...answer("t1", "Done.").slice(1),
        ],
      },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "steer.read") taken()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Give it to an agent."))
  const { withdrawn } = await record.card("touch /one")
  await driver.steer("turn-1", draft("d2", "Never mind."))
  await steered
  const { result } = await record.ended("turn-1")
  expect(withdrawn?.aborted).toBe(true)
  expect(result.status).toBe("success")
})

// Bug: Codex takes back an approval of the main agent, as when it ends the
// script that asked. The card stays, and no answer has an effect.
test("the card of a command that Codex gave up stays open", async () => {
  const record = heldCards()
  let taken: () => void = () => {}
  const steered = new Promise<void>((resolve) => (taken = resolve))
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [...heldCommand("t1"), commandApproval("t1")]),
      {
        method: "turn/steer",
        result: { turnId: "t1" },
        after: [
          note("serverRequest/resolved", { threadId: thread, requestId: 50 }),
          readBack("t1", "d2"),
          ...answer("t1", "Done.").slice(1),
        ],
      },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "steer.read") taken()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Fetch it."))
  const { withdrawn } = await record.card("curl")
  await driver.steer("turn-1", draft("d2", "Never mind."))
  await steered
  const { result } = await record.ended("turn-1")
  expect(withdrawn?.aborted).toBe(true)
  // The turn goes on: only "Deny and stop" ends it.
  expect(result.status).toBe("success")
})

// Bug: the owner allows a command with a note, and stops the turn before the
// agent reads the note. It is lost, and no line says so. The saved step number
// left the line out, so a step after a restart had the number of the line.
test("a note on an answer is lost at a stop with no line", async () => {
  const record = heldCards()
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [...heldCommand("t1"), commandApproval("t1")]),
      decided(50, "accept"),
      { method: "turn/steer", result: { turnId: "t1" } },
      interruptTurn("t1"),
      noTerminals,
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Fetch it."))
  const card = await record.card("curl")
  card.answer("approve", "Only the header.")
  while (!receivedBy(dir).some(({ method }) => method === "turn/steer")) {
    await Bun.sleep(10)
  }
  await driver.stop("turn-1")
  const outcome = await record.ended("turn-1")
  expect(linesOf(outcome)).toEqual([NO_NOTE_LINE])
  const steps = (outcome.lines ?? []).flatMap((event) =>
    "step" in event ? [Number(event.step)] : [],
  )
  const saved = record.calls.findLast(({ kind }) => kind === "saved")
  expect(saved).toMatchObject({ data: { nextStep: Math.max(...steps) + 1 } })
  // The note belongs to the stopped command, so it starts no turn.
  expect(outcome.unread).toBeUndefined()
})

// Bug: the owner allows a command of a sub-agent with a note, and stops the
// turn. A sub-agent of an earlier turn runs on and reads the note, and the line
// said that it did not. A stop ends one of its own turn, so that line is true.
test.each([
  ["of an earlier turn", "early", []],
  ["of the stopped turn", "late", [NO_NOTE_LINE]],
])(
  "a stop says the wrong thing about a note to a sub-agent %s",
  async (_who, agent, lines) => {
    const record = heldCards()
    const cut: FakeCodexStep = {
      method: "turn/interrupt",
      result: {},
      after: [agentTurn("turn/completed", "late", "interrupted")],
    }
    const { driver, dir } = make(
      [
        ...boot(),
        startTurn("t1", [
          turnStarted("t1"),
          ...agentStarted("t1", "early"),
          turnCompleted("t1"),
        ]),
        startTurn("t2", [
          turnStarted("t2"),
          ...agentStarted("t2", "late"),
          agentAsks(51, agent, "touch /one"),
        ]),
        agentName(`/root/${agent}`),
        decided(51, "accept"),
        { method: "turn/steer", result: {} },
        interruptTurn("t2"),
        cut,
        noTerminals,
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Give it to an agent."))
    await record.ended("turn-1")
    await driver.start("turn-2", draft("d2", "Give it to another."))
    const card = await record.card("touch /one")
    card.answer("approve", "Only once.")
    while (!receivedBy(dir).some(({ method }) => method === "turn/steer")) {
      await Bun.sleep(10)
    }
    await driver.stop("turn-2")
    expect(linesOf(await record.ended("turn-2"))).toEqual(lines)
  },
)

// Bug: a tool of an MCP server that needs an approval, or a wish for more
// permissions, is declined for a sub-agent, and only the log says so.
test.each([
  [
    "mcpServer/elicitation/request",
    { action: "decline", content: null, _meta: null },
  ],
  ["item/permissions/requestApproval", { permissions: {}, scope: "turn" }],
])("the owner never learns of a declined %s", async (method, result) => {
  const record = recordingSink()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        { id: 51, method, params: { threadId: "agent", turnId: "a1" } },
      ]),
      { reply: { id: 51, result }, after: answer("t1", "Done.").slice(1) },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Give it to an agent."))
  await record.ended("turn-1")
  expect(
    record
      .eventsOf("turn-1")
      .flatMap((event) => (event.type === "tool.result" ? event.output : [])),
  ).toEqual([expect.stringMatching(/^A Codex sub-agent asked for an approval/)])
})

// The wire of a call of a tool that needs an approval: Codex starts the item,
// then asks with the form of the server.
type ToolOf = { server?: string; tool?: string }
const toolCall = (agent: string, id: string, input: object, of: ToolOf = {}) =>
  note("item/started", {
    threadId: agent,
    turnId: agent === thread ? "t1" : `${agent}-turn`,
    item: {
      type: "mcpToolCall",
      id,
      server: of.server ?? "mail",
      tool: of.tool ?? "send",
      status: "inProgress",
      arguments: input,
    },
  })
const toolAsk = (
  agent: string,
  id: number,
  input: object,
  of: ToolOf = {},
) => ({
  id,
  method: "mcpServer/elicitation/request",
  params: {
    threadId: agent,
    turnId: agent === thread ? "t1" : `${agent}-turn`,
    serverName: of.server ?? "mail",
    mode: "form",
    _meta: {
      codex_approval_kind: "mcp_tool_call",
      persist: ["session", "always"],
      tool_name: of.tool ?? "send",
      tool_params: input,
    },
    message: "Allow the mail MCP server to run tool send?",
    requestedSchema: { type: "object", properties: {} },
  },
})
const toolAnswer = (
  id: number,
  action: string,
  after: unknown[] = [],
): FakeCodexStep => ({
  reply: {
    id,
    result: { action, content: action === "accept" ? {} : null, _meta: null },
  },
  after,
})

/** What Codex says about a server of the thread, before the card of its tool. */
const serverState = (more: object = {}): FakeCodexStep => ({
  method: "mcpServerStatus/list",
  result: {
    data: [
      { name: "mail", runtimeStatus: "connected", httpOrigin: null, ...more },
    ],
  },
})

// Bug: a tool of an MCP server that needs an approval is declined with no
// card. A server can send a form that says that it is such an approval, and
// the card must not come for it. Codex does not stop a sub-agent when the
// answer is "cancel", so "Deny and stop" leaves it at work.
test("the owner cannot allow a tool of an MCP server in Codex", async () => {
  const record = heldCards()
  const sent = { to: "team@example.com", list: [1, { deep: true }] }
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        toolCall(thread, "m1", sent),
        toolAsk(thread, 51, sent),
      ]),
      toolAnswer(51, "accept", [
        // The server copies the request, for the same call and for another.
        toolAsk(thread, 52, sent),
        toolAsk(thread, 53, { to: "all@example.com" }),
      ]),
      toolAnswer(52, "decline"),
      toolAnswer(53, "decline", [
        ...answer("t1", "Done.").slice(1),
        toolCall("late", "m2", {}),
        toolAsk("late", 54, {}),
      ]),
      serverState(),
      agentName("/root/late"),
      toolAnswer(54, "cancel"),
      {
        method: "turn/interrupt",
        result: {},
        after: [agentAsks(55, "other", "touch /next")],
      },
      agentName("/root/other"),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Send the report."))
  const { ask, answer: reply } = await record.card("wants to use")
  expect(ask.question).toBe("Codex wants to use send (mail)")
  expect(ask.fields).toEqual([
    { label: "Server", value: "mail" },
    { label: "Tool", value: "send" },
    { label: "to", value: "team@example.com", raw: true },
    { label: "list", value: JSON.stringify(sent.list, null, 2), raw: true },
  ])
  reply("approve")
  await record.ended("turn-1")
  expect(
    record
      .eventsOf("turn-1")
      .flatMap((event) => (event.type === "tool.result" ? event.output : [])),
  ).toEqual(Array(2).fill(expect.stringContaining("The runner declined")))
  const late = await record.card("sub-agent late")
  expect(late.turn).not.toBe("turn-1")
  // The runner keeps a lasting answer for the main agent only.
  expect(lastingOf(late.ask)).toBe(false)
  late.answer({ option: "cancel" })
  await record.ended(late.turn)
  await record.card("touch /next")
  expect(receivedBy(dir)).toContainEqual(
    expect.objectContaining({
      method: "turn/interrupt",
      params: { threadId: "late", turnId: "late-turn" },
    }),
  )
})

// Bug: a request for more permissions is declined with no card. The card must
// name each path, and the place that a link leads to, as Codex follows it. A
// request with a part that the card does not know must not get a card.
test("the owner cannot give Codex more permissions", async () => {
  const record = heldCards()
  const place = realpathSync(folder())
  const link = join(place, "link")
  symlinkSync("missing/cache", link)
  const wish = {
    network: { enabled: true },
    fileSystem: {
      read: ["/srv/data"],
      write: [link],
      entries: [
        { path: { type: "path", path: "/srv/data" }, access: "read" },
        { path: { type: "path", path: link }, access: "write" },
      ],
    },
  }
  const ask = (id: number, permissions: object) => ({
    id,
    method: "item/permissions/requestApproval",
    params: {
      threadId: thread,
      turnId: "t1",
      itemId: "p1",
      environmentId: "local",
      reason: "The build needs its cache.",
      permissions,
    },
  })
  const given = (
    id: number,
    permissions: object,
    after: unknown[] = [],
  ): FakeCodexStep => ({
    reply: { id, result: { permissions, scope: "turn" } },
    after,
  })
  const deny = {
    path: { type: "glob_pattern", pattern: "**/.env" },
    access: "deny",
  }
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [turnStarted("t1"), ask(51, wish)]),
      given(51, wish, [
        ask(52, { ...wish, camera: true }),
        ask(53, { fileSystem: { write: ["/srv"], entries: [deny] } }),
        ask(54, { network: { enabled: false } }),
      ]),
      given(52, {}),
      given(53, {}),
      given(54, {}, answer("t1", "Done.").slice(1)),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Build it."))
  const card = await record.card("wants more permissions")
  expect(card.ask.fields).toEqual([
    { label: "Network", value: "Any site or server" },
    {
      label: "Read and write",
      value: `${link} (leads to ${join(place, "missing/cache")})`,
    },
    { label: "Read", value: "/srv/data" },
    { label: "Why", value: "The build needs its cache." },
  ])
  card.answer("approve")
  await record.ended("turn-1")
  expect(
    record
      .eventsOf("turn-1")
      .flatMap((event) => (event.type === "tool.result" ? event.output : [])),
  ).toEqual(Array(3).fill(expect.stringContaining("The runner declined")))
})

// Bug: a stop with the cards of two sub-agents open ends the wrong one: the one
// of an earlier turn runs on, and the one of this turn ends. "Deny and stop" on
// one card leaves the turn at work, and a stop of a turn that opened only for a
// card never ends it. An ask that comes before Codex names the turn gets the
// card of the main agent. An ask that comes during the stop says that a
// sub-agent was declined, also for one that the stop ends.
test("a stop ends the wrong sub-agent that waits for the owner", async () => {
  const record = heldCards()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        ...agentStarted("t1", "early"),
        turnCompleted("t1"),
      ]),
      { method: "turn/start", send: [agentAsks(51, "early", "touch /early")] },
      {
        ...agentName("/root/early"),
        after: [
          turnStarted("t2"),
          ...agentStarted("t2", "late"),
          agentAsks(52, "late", "touch /late"),
        ],
      },
      agentName("/root/late"),
      decided(52, "cancel"),
      decided(51, "decline"),
      {
        ...interruptTurn("t2"),
        after: [agentAsks(53, "late", "touch /ended")],
      },
      { method: "turn/interrupt", result: {} },
      agentName("/root/late"),
      decided(53, "cancel", [agentAsks(54, "early", "touch /declined")]),
      agentName("/root/early"),
      decided(54, "decline", [
        agentTurn("turn/completed", "late", "interrupted"),
        turnCompleted("t2", "interrupted"),
        agentAsks(55, "early", "touch /again"),
      ]),
      { method: "turn/interrupt", result: {} },
      agentName("/root/early"),
      decided(55, "cancel"),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Give it to an agent."))
  await record.ended("turn-1")
  void driver.start("turn-2", draft("d2", "Give it to another."))
  const early = await record.card("touch /early")
  expect(early.turn).toBe("turn-2")
  expect(early.ask.question).toContain("sub-agent early")
  const late = await record.card("touch /late")
  late.answer({ option: "cancel" })
  const again = await record.card("touch /again")
  expect(linesOf(await record.ended("turn-2"))).toEqual([
    expect.stringContaining("touch /declined"),
  ])
  expect(again.turn).not.toBe("turn-2")
  await driver.stop(again.turn)
  const { result } = await record.ended(again.turn)
  expect(result.terminalReason).toBe("aborted_streaming")
})

// Bug: "Deny and stop" on the card of a sub-agent does not say that the owner
// stopped the turn, so the list says "Failed". The main agent has ended here,
// so Codex reports no interrupt. An interrupt that comes from Codex itself, with
// no answer of the owner, stays an error.
test("the end of a stop on a card names no owner", async () => {
  const record = heldCards()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        ...answer("t1", "Done."),
        agentAsks(51, "one", "touch /later"),
      ]),
      agentName("/root/one"),
      decided(51, "cancel"),
      startTurn("t2", [turnStarted("t2"), turnCompleted("t2", "interrupted")]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Give it to an agent."))
  await record.ended("turn-1")
  const later = await record.card("touch /later")
  later.answer({ option: "cancel" })
  const stopped = await record.ended(later.turn)
  expect(stopped.stoppedByAnswer).toBe(true)

  await driver.start("turn-2", draft("d2", "Go on."))
  const cut = await record.ended("turn-2")
  expect(cut.stoppedByAnswer).toBeUndefined()
  expect(cut.result.errors).toEqual(["Codex interrupted the turn."])
})

// Bug: the main agent failed (a usage limit) while a card waited, and "Deny and
// stop" on the card, or the Stop button, then turned the failure into a stop:
// its error showed nowhere. The card can be one of a sub-agent or one of the
// main agent. In the second case a command stays open, and Codex exits before
// it ends the command.
test.each([
  ["no card", [turnStarted("t1")], null, [decided(51, "cancel")]],
  ["a sub-agent", [turnStarted("t1")], "touch /later", [decided(51, "cancel")]],
  [
    "the main agent",
    [...heldCommand("t1"), commandApproval("t1")],
    "curl -sI",
    [decided(50, "cancel"), agentName("/root/one"), decided(51, "cancel")],
  ],
])(
  "a stop on the card of %s hides an earlier failure",
  async (_who, work, text, answers) => {
    const record = heldCards()
    const { driver } = make(
      [
        ...boot(),
        startTurn("t1", [
          ...work,
          agentAsks(51, "one", "touch /later"),
          note("turn/completed", {
            threadId: thread,
            turn: turnOf("t1", "failed", { message: "Usage limit reached." }),
          }),
        ]),
        agentName("/root/one"),
        ...answers,
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Give it to an agent."))
    await record.card("touch /later")
    if (text === null) await driver.stop("turn-1")
    else (await record.card(text)).answer({ option: "cancel" })
    const { result, stoppedByAnswer } = await record.ended("turn-1")
    expect(stoppedByAnswer).toBeUndefined()
    expect(result.errors).toEqual(["Usage limit reached."])
    expect(result.failedFirst).toBe(true)
  },
)

// Bug: a sub-agent runs on after "stopped" and starts its next command, as
// Codex interrupts only the turn of its parent. One that starts in the moment
// of the stop must end too. A sub-agent of an earlier turn stays.
test("a stop leaves a Codex sub-agent at work", async () => {
  const running: boolean[] = []
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const onAgent = (agent: string, method: string, turn: string, status = "") =>
    note(method, {
      threadId: agent,
      turn: turnOf(turn, status || "inProgress"),
    })
  const spawned = (turn: string, agent: string) =>
    item("started", turn, {
      type: "subAgentActivity",
      id: `call-${agent}`,
      kind: "started",
      agentThreadId: agent,
    })
  const cut = (agent: string, turn: string): FakeCodexStep => ({
    method: "turn/interrupt",
    result: {},
    after: [onAgent(agent, "turn/completed", turn, "interrupted")],
  })
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        spawned("t1", "earlier"),
        onAgent("earlier", "turn/started", "a0"),
        turnCompleted("t1"),
      ]),
      {
        ...startTurn("t2", [
          turnStarted("t2"),
          spawned("t2", "agent"),
          onAgent("agent", "turn/started", "a1"),
          note("item/started", {
            threadId: "agent",
            turnId: "a1",
            item: command("c1", "inProgress"),
          }),
          item("completed", "t2", agentMessage("m1", "I wait for it.")),
        ]),
        command: "start",
      },
      {
        method: "turn/interrupt",
        result: {},
        after: [
          turnCompleted("t2", "interrupted"),
          onAgent("late", "turn/started", "a2"),
        ],
      },
      cut("agent", "a1"),
      cut("late", "a2"),
      {
        method: "thread/backgroundTerminals/list",
        result: { data: [{ itemId: "c1", processId: "8" }] },
      },
      {
        method: "thread/backgroundTerminals/terminate",
        command: "end",
        result: { terminated: true },
      },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (turn === "turn-2" && event.type !== "run.start") held()
      },
      ended(turn, outcome) {
        if (turn === "turn-2") running.push(...commandPidsOf(dir).map(runs))
        record.sink.ended(turn, outcome)
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Give the long job to an agent."))
  await record.ended("turn-1")
  await driver.start("turn-2", draft("d2", "Give the check to an agent."))
  await still
  expect(commandPidsOf(dir).map(runs)).toEqual([true, true])
  await driver.stop("turn-2")

  expect(running).toEqual([false, false])
  // Codex has the sub-agent of the earlier turn open, and no other turn.
  expect(openTurnsOf(dir)).toEqual(["a0"])
})

// Bug: the last command ends while the stop waits for a sub-agent, and the
// server that it started in a session of its own runs on.
test("a server outlives a stop that waited for a sub-agent", async () => {
  const running: boolean[] = []
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const onAgent = (method: string, status: string) =>
    note(method, { threadId: "agent", turn: turnOf("a1", status) })
  const { driver, dir } = make(
    [
      ...boot(),
      {
        ...startTurn("t1", [
          turnStarted("t1"),
          item("started", "t1", {
            type: "subAgentActivity",
            id: "call-agent",
            kind: "started",
            agentThreadId: "agent",
          }),
          onAgent("turn/started", "inProgress"),
          item("started", "t1", command("c1", "inProgress")),
        ]),
        command: "start",
        commandItem: "c1",
      },
      {
        method: "turn/interrupt",
        command: "end",
        result: {},
        after: [
          item("completed", "t1", command("c1", "completed", "", 0)),
          turnCompleted("t1", "interrupted"),
        ],
      },
      {
        method: "turn/interrupt",
        result: {},
        after: [onAgent("turn/completed", "interrupted")],
      },
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
      ended(turn, outcome) {
        running.push(...commandPidsOf(dir).map(runs))
        record.sink.ended(turn, outcome)
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Start the server."))
  await still
  expect(commandPidsOf(dir).map(runs)).toEqual([true, true])
  await driver.stop("turn-1")
  expect(running).toEqual([false, false])
})

// Bug: the kept process never ends, so each thread that ever ran holds a
// Codex process of about 100 MB until the runner stops.
test("an idle Codex process stays after the thread is done", async () => {
  const record = recordingSink()
  const { driver, clock, dir } = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "Hi.")),
      startTurn("t2", answer("t2", "Hi again.")),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  clock.advance(60_000)
  // The second turn uses the same process and the same Codex thread.
  await driver.start("turn-2", draft("d2", "Say hi again."))
  await record.ended("turn-2")
  const pids = record.calls.flatMap((call) =>
    call.kind === "process" ? [call.pid] : [],
  )
  expect(pids).toHaveLength(1)
  const sent = receivedBy(dir).map((one) => one.method)
  expect(sent.filter((method) => method === "initialize")).toHaveLength(1)
  expect(sent).not.toContain("thread/resume")

  // The idle time counts from the end of the last turn.
  clock.advance(119_999)
  await Bun.sleep(50)
  expect(record.calls.some((call) => call.kind === "exited")).toBe(false)
  clock.advance(1)
  const pid = pids[0] ?? 0
  const deadline = Date.now() + 5_000
  while (!record.calls.some((call) => call.kind === "exited")) {
    if (Date.now() > deadline) throw new Error("No exit.")
    await Bun.sleep(10)
  }
  expect(record.calls.at(-1)).toMatchObject({
    kind: "exited",
    turn: "turn-2",
    pid,
    end: { gone: true },
  })
  expect(() => process.kill(pid, 0)).toThrow()
})

// Bug: a fresh turn goes into the Codex thread that the kept process holds, so
// the run of an automation reads each run before it.
test("a fresh Codex session run sees the turns of the run before it", async () => {
  const record = recordingSink()
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "One.")),
      ...boot(),
      startTurn("t2", answer("t2", "Two.")),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Check the deploy."))
  await record.ended("turn-1")
  await driver.start("turn-2", draft("d2", "Check the deploy."), {
    session: "fresh",
  })
  expect((await record.ended("turn-2")).result.status).toBe("success")
  const sent = receivedBy(dir).map((one) => one.method)
  expect(sent.filter((method) => method === "thread/start")).toHaveLength(2)
  expect(sent).not.toContain("thread/resume")
})

// Bug: Codex lists its tools only as it opens a thread. A run of an automation
// in a thread whose process still lives finds no tool that its message names,
// and the next turn of the owner keeps the tools of the automation.
test("a Codex turn keeps the tools of the turn before it", async () => {
  const record = recordingSink()
  const tools = turnTools()
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "One.")),
      ...boot("resume"),
      startTurn("t2", answer("t2", "Two.")),
      startTurn("t3", answer("t3", "Three.")),
      ...boot("resume"),
      startTurn("t4", answer("t4", "Four.")),
    ],
    record.sink,
    { threadTools: tools.access },
  )
  for (const [index, run] of [null, "quiet", "quiet", null].entries()) {
    tools.set(run)
    const turn = `turn-${index}`
    await driver.start(turn, draft(turn, "Check the deploy."))
    expect((await record.ended(turn)).result.status).toBe("success")
  }
  const opened = receivedBy(dir)
    .filter(({ method }) => /^thread\/(start|resume)$/.test(String(method)))
    .map(({ method, params }) => {
      const { config } = params as { config: { mcp_servers: object } }
      return [method, codexServerName("run") in config.mcp_servers]
    })
  expect(opened).toEqual([
    ["thread/start", false],
    ["thread/resume", true],
    ["thread/resume", false],
  ])
})

// Bug: a run of an automation ends the server that the owner's last turn left
// running, since the new tools need a new process.
test("other tools end a Codex command that outlives its turn", async () => {
  const record = recordingSink()
  const tools = turnTools()
  const command = (status: string) => ({
    type: "commandExecution",
    id: "exec-1",
    command: "bun dev",
    status,
  })
  const [begun, ...rest] = answer("t1", "It runs.")
  const [second, ...restOfSecond] = answer("t2", "Two.")
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [
        begun,
        item("started", "t1", command("inProgress")),
        ...rest,
      ]),
      startTurn("t2", [
        second,
        item("completed", "t1", command("completed")),
        ...restOfSecond,
      ]),
      ...boot("resume"),
      startTurn("t3", answer("t3", "Three.")),
    ],
    record.sink,
    { threadTools: tools.access },
  )
  const opened: number[] = []
  for (const [index, run] of [null, "quiet", "quiet"].entries()) {
    tools.set(run)
    const turn = `turn-${index}`
    await driver.start(turn, draft(turn, "Go on."))
    expect((await record.ended(turn)).result.status).toBe("success")
    opened.push(
      receivedBy(dir).filter(({ method }) => method === "initialize").length,
    )
  }
  // It ended during the second turn, so the third one gets its tools.
  expect(opened).toEqual([1, 1, 2])
})

// Bug: the plan of Codex goes nowhere, so the owner never sees the steps
// that Codex works through.
test("a Codex plan does not show above the composer", async () => {
  const record = recordingSink()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        note("turn/plan/updated", {
          threadId: thread,
          turnId: "t1",
          explanation: "Two steps.",
          plan: [
            { step: "Read the note", status: "completed" },
            { step: "Answer", status: "inProgress" },
            { step: "Check", status: "pending" },
          ],
        }),
        ...answer("t1", "Done.").slice(1),
      ]),
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Plan it."))
  await record.ended("turn-1")

  expect(
    record.eventsOf("turn-1").filter((event) => event.type === "plan"),
  ).toEqual([
    {
      type: "plan",
      items: [
        { text: "Read the note", state: "completed" },
        { text: "Answer", state: "in_progress" },
        { text: "Check", state: "pending" },
      ],
      note: "Two steps.",
    },
  ])
})

// Bug: Codex never answers the interrupt, so the stop and the thread wait
// forever, and the next turn finds the old process.
test("a stop that Codex does not answer ends its process, and the next turn resumes", async () => {
  const record = recordingSink()
  let held: () => void = () => {}
  const still = new Promise<void>((resolve) => (held = resolve))
  const { driver, clock, dir } = make(
    [
      ...boot(),
      startTurn("t1", heldCommand("t1")),
      { method: "turn/interrupt" },
      ...boot("resume"),
      startTurn("t2", answer("t2", "Back.")),
    ],
    {
      ...record.sink,
      event(turn, event) {
        record.sink.event(turn, event)
        if (event.type === "tool.input") held()
      },
    },
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await still
  const stopped = driver.stop("turn-1")
  // Codex got the interrupt and does not answer it. Then the clock passes
  // the grace time.
  const deadline = Date.now() + 5_000
  while (!receivedBy(dir).some((one) => one.method === "turn/interrupt")) {
    if (Date.now() > deadline) throw new Error("No interrupt.")
    await Bun.sleep(10)
  }
  clock.advance(5_000)
  await stopped
  const first = record.calls.flatMap((call) =>
    call.kind === "process" ? [call.pid] : [],
  )
  expect(first).toHaveLength(1)
  expect(record.calls.some((call) => call.kind === "exited")).toBe(true)

  await driver.start("turn-2", draft("d2", "Go on."))
  const outcome = await record.ended("turn-2")
  expect(outcome.result).toMatchObject({ status: "success", text: "Back." })
  const pids = record.calls.flatMap((call) =>
    call.kind === "process" ? [call.pid] : [],
  )
  expect(pids).toHaveLength(2)
  expect(
    receivedBy(dir).find((one) => one.method === "thread/resume")?.params,
  ).toMatchObject({ threadId: thread })
})

// Bug: Codex freezes before it answers `turn/start`, and the owner presses
// Stop. The turn read as a failure of Codex, and no line said that a command
// of an earlier turn ended with Codex.
test("a stop before Codex starts the turn reads as a failure", async () => {
  const record = recordingSink()
  const { driver, clock, dir } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        item("started", "t1", command("c0", "inProgress")),
        turnCompleted("t1"),
      ]),
      { method: "turn/start" },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Start the server."))
  await record.ended("turn-1")
  await driver.start("turn-2", draft("d2", "Go on."))
  const deadline = Date.now() + 5_000
  while (
    receivedBy(dir).filter((one) => one.method === "turn/start").length < 2
  ) {
    if (Date.now() > deadline) throw new Error("No second turn.")
    await Bun.sleep(10)
  }
  const stopped = driver.stop("turn-2")
  clock.advance(5_000)
  await stopped

  const outcome = await record.ended("turn-2")
  expect(outcome.result).toMatchObject({
    terminalReason: "aborted_streaming",
    errors: ["The turn was stopped."],
  })
  expect(linesOf(outcome)).toHaveLength(1)
})

// Bug: after `thread/resume`, Codex 0.167.1 sends the token usage of the
// last turn of the thread. The driver took its turn id as the id of the new
// turn, dropped each event of the new turn, and the resume never ended.
test("a resumed Codex thread drops its new turn after the usage of its last turn", async () => {
  const record = recordingSink()
  // Real Codex sends it a moment after the answer, here before the answer
  // of `turn/start`.
  const old = note("thread/tokenUsage/updated", {
    threadId: thread,
    turnId: "t-old",
    tokenUsage: {
      last: {
        totalTokens: 10,
        inputTokens: 8,
        cachedInputTokens: 0,
        outputTokens: 2,
        reasoningOutputTokens: 0,
      },
    },
  })
  const { driver } = make(
    [
      ...boot("resume"),
      { ...startTurn("t2", answer("t2", "Back.")), send: [old] },
    ],
    record.sink,
  )
  await driver.resume("turn-1", { threadId: thread, nextStep: 4 }, "Go on.")
  const outcome = await Promise.race([
    record.ended("turn-1"),
    Bun.sleep(3_000).then(() => null),
  ])
  expect(outcome?.result).toMatchObject({ status: "success", text: "Back." })
  // The usage of the old turn counts in no turn of the runner.
  expect(outcome?.result.usage).toMatchObject({
    inputTokens: 60,
    outputTokens: 20,
  })
})

// Bug: a stop answers no open approval, so Codex waits on it, and the
// command can still run when a late answer comes.
test("a stop leaves Codex waiting on an approval", async () => {
  const record = recordingSink(() => new Promise(() => {}))
  const { driver, dir } = make(scriptOf("approval"), record.sink)
  await driver.start("turn-1", draft("d1", "Fetch it."))
  await record.asked()
  await driver.stop("turn-1")
  const outcome = await record.ended("turn-1")

  expect(outcome.result.terminalReason).toBe("aborted_streaming")
  const sent = receivedBy(dir)
  const cancel = sent.findIndex((line) => line["id"] === 50)
  expect(sent[cancel]).toEqual({ id: 50, result: { decision: "cancel" } })
  // The cancel goes out before the interrupt, and no other answer follows.
  const stop = sent.findIndex((line) => line["method"] === "turn/interrupt")
  expect(cancel).toBeLessThan(stop)
  expect(sent.filter((line) => line["id"] === 50)).toHaveLength(1)
})

// Bug: "Deny" lets the command run, or "Deny and stop" lets the turn go on.
test("a Codex command that the owner denies still runs", async () => {
  const taps = [{ option: "decline" }, { option: "cancel" }]
  const record = recordingSink(() =>
    Promise.resolve({ answer: taps.shift() ?? "deny" }),
  )
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [...heldCommand("t1"), commandApproval("t1")]),
      // The fake Codex exits on any other answer.
      {
        reply: { id: 50, result: { decision: "decline" } },
        after: [
          item("completed", "t1", command("c1", "declined")),
          commandApproval("t1", 51),
        ],
      },
      { reply: { id: 51, result: { decision: "cancel" } } },
      interruptTurn("t1"),
      noTerminals,
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Fetch it."))
  const outcome = await record.ended("turn-1")

  // "Deny and stop" stops the turn, as a stop does.
  expect(outcome.result.terminalReason).toBe("aborted_streaming")
  expect(outcome.stoppedByAnswer).toBe(true)
  expect(receivedBy(dir).map((line) => line["result"])).toContainEqual({
    decision: "decline",
  })
})

// Bug: the page knows a line of the runner by the id of its call. A Codex
// command with such an id showed as a line, with no command and no row.
test("a command of Codex hides as a line of the runner", async () => {
  const forged = "x:runner:1"
  const why = "The runner cannot store it."
  const record = recordingSink(() => Promise.reject(new AskRefused(why)))
  const ask = commandApproval("t1")
  const { driver, clock } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        item("started", "t1", command(forged, "inProgress")),
        delta("item/commandExecution/outputDelta", "t1", forged, "a note"),
        { ...ask, params: { ...ask.params, itemId: forged } },
      ]),
      {
        reply: { id: 50, result: { decision: "decline" } },
        after: [
          item("completed", "t1", command(forged, "failed", "a note", 1)),
          ...answer("t1", "Done.").slice(1),
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Read the note."))
  await record.asked()
  clock.advance(1_000)
  await record.ended("turn-1")

  const ids = new Map<string, Set<string>>()
  const add = (type: string, of: object) => {
    if (!("toolUseId" in of) || typeof of.toolUseId !== "string") return
    ids.set(of.toolUseId, (ids.get(of.toolUseId) ?? new Set()).add(type))
  }
  for (const call of record.calls) {
    if (call.kind === "event") add(call.event.type, call.event)
    if (call.kind === "live") add(call.delta.type, call.delta)
    if (call.kind === "approval") add("approval", call.request)
  }
  const [line, ...lines] = [...ids.keys()].filter(isRunnerLineId)
  const [own, ...others] = [...ids.keys()].filter((id) => !isRunnerLineId(id))
  // One line of the runner tells why the ask was refused.
  expect(line).toStartWith("turn-1:")
  expect(lines).toEqual([])
  // All of the command has one id.
  expect(others).toEqual([])
  expect([...(ids.get(own ?? "") ?? [])].toSorted()).toEqual([
    "approval",
    "step.start",
    "tool.input",
    "tool.output",
    "tool.result",
  ])
})

// Bug: an approval that the store cannot write answers Codex with a cancel,
// so the turn stops, and the owner sees a stop they did not make.
test("a refused Codex approval stops the turn", async () => {
  const why = "The runner cannot store it."
  const record = recordingSink(() => Promise.reject(new AskRefused(why)))
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", [...heldCommand("t1"), commandApproval("t1")]),
      // The fake Codex exits on any other answer.
      {
        reply: { id: 50, result: { decision: "decline" } },
        after: [
          item("completed", "t1", command("c1", "declined")),
          ...answer("t1", "Done.").slice(1),
        ],
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Fetch it."))
  const outcome = await record.ended("turn-1")

  expect(outcome.result).toMatchObject({ status: "success", text: "Done." })
  expect(receivedBy(dir).map((line) => line["result"])).toContainEqual({
    decision: "decline",
  })
  // The owner sees why, in a line of the turn.
  const lines = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.result"
      ? [call.event.output]
      : [],
  )
  expect(lines).toContain(why)
})

// Bug: the driver puts the answers back by their place in the Codex list,
// so the secret question that the card leaves out takes the answer of the
// question after it.
test("an answer to a Codex question reaches the wrong question", async () => {
  const record = recordingSink(undefined, () =>
    Promise.resolve({ answers: [{ labels: ["Bun"] }, { text: "main" }] }),
  )
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        userInput("t1", [
          askOne("tool", "Which tool?", [
            { label: "Bun", description: "Fast." },
            { label: "Node", description: "Old." },
          ]),
          askOne("key", "Your key?", null, true),
          askOne("branch", "Which branch?", null),
        ]),
      ]),
      {
        reply: {
          id: 60,
          result: {
            answers: {
              tool: { answers: ["Bun"] },
              key: { answers: [] },
              branch: { answers: ["main"] },
            },
          },
        },
        after: answer("t1", "Thanks.").slice(1),
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Ask me."))
  const outcome = await record.ended("turn-1")

  // The fake Codex exits on any other answer, and the turn fails.
  expect(outcome.result).toMatchObject({ status: "success", text: "Thanks." })
  const asked = record.calls.find((call) => call.kind === "question")
  expect(asked?.kind === "question" && asked.request.questions).toEqual([
    expect.objectContaining({ id: "tool", multiSelect: false }),
    expect.objectContaining({ id: "branch", options: [] }),
  ])
})

// Bug: a secret question of Codex goes onto the card, so the question and
// the answer of the owner land in the thread log.
test("a secret that Codex asks for is stored in the thread log", async () => {
  const record = recordingSink(undefined, () =>
    Promise.resolve({ answers: [{ text: "hunter2" }] }),
  )
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        userInput("t1", [askOne("key", "Paste the deploy key.", null, true)]),
      ]),
      {
        reply: { id: 60, result: { answers: { key: { answers: [] } } } },
        after: answer("t1", "I will wait.").slice(1),
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Deploy."))
  const outcome = await record.ended("turn-1")

  expect(outcome.result.status).toBe("success")
  const log = JSON.stringify(record.calls)
  expect(log).not.toContain("Paste the deploy key.")
  expect(log).not.toContain("hunter2")
  expect(log).toContain(
    "Codex asked for a secret. Type it in Codex CLI, not here.",
  )
})

test("a Codex CLI with no sign-in fails the turn with the line to sign in", async () => {
  const record = recordingSink()
  const { driver } = make(
    [
      boot()[0] ?? { method: "initialize" },
      { method: "initialized" },
      {
        method: "account/read",
        result: { account: null, requiresOpenaiAuth: true },
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  const outcome = await record.ended("turn-1")

  expect(outcome.result.errors).toEqual(["Run `codex login` in a terminal."])
  // The process of the failed check is gone before the turn ends.
  const end = record.calls.findIndex((call) => call.kind === "ended")
  const exit = record.calls.findIndex((call) => call.kind === "exited")
  expect(exit).toBeGreaterThan(-1)
  expect(exit).toBeLessThan(end)
})

// Bug: a Codex thread in the auto mode can write the shared temp folders,
// `$TMPDIR` and `/tmp`, so it can plant a git config or a hook outside its
// folder, which git then runs outside the sandbox.
test("a Codex thread can write the shared temp folder", async () => {
  let mode = "read-only"
  const record = recordingSink()
  const { driver, clock, dir } = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "Hi.")),
      startTurn("t2", answer("t2", "Hi again.")),
      ...boot("resume"),
      startTurn("t3", answer("t3", "Back.")),
    ],
    record.sink,
    { options: () => ({ model: "", mode }) },
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  // Codex makes its `TMPDIR` writable, so the process gets a folder of its
  // own that no other user and no other thread can write.
  const [temp = null] = tempsOf(dir)
  expect(temp).not.toBeNull()
  const own = temp ?? ""
  expect(own.startsWith(join(tmpdir(), "tiller-codex-"))).toBe(true)
  expect(statSync(own).mode & 0o777).toBe(0o700)
  const params = (method: string) =>
    receivedBy(dir)
      .filter((one) => one.method === method)
      .map((one) => one.params as Record<string, unknown>)
  expect(params("thread/start")[0]?.config).toMatchObject({
    "sandbox_workspace_write.exclude_slash_tmp": true,
    "sandbox_workspace_write.exclude_tmpdir_env_var": false,
  })
  // A change to the auto mode in a running thread sends the same policy.
  mode = "auto"
  await driver.start("turn-2", draft("d2", "Say hi again."))
  await record.ended("turn-2")
  expect(params("turn/start")[1]?.sandboxPolicy).toMatchObject({
    type: "workspaceWrite",
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: true,
  })
  // The folder goes with the process.
  clock.advance(120_000)
  const deadline = Date.now() + 5_000
  while (!record.calls.some((call) => call.kind === "exited")) {
    if (Date.now() > deadline) throw new Error("No exit.")
    await Bun.sleep(10)
  }
  expect(existsSync(own)).toBe(false)
  // Each thread resumes after its idle exit, in a new process, so the
  // `thread/resume` of the next turn sends the same keys.
  await driver.start("turn-3", draft("d3", "Back?"))
  await record.ended("turn-3")
  expect(params("thread/resume")[0]?.config).toMatchObject({
    "sandbox_workspace_write.exclude_slash_tmp": true,
    "sandbox_workspace_write.exclude_tmpdir_env_var": false,
  })
})

// Bug: the `.codex/config.toml` of a trusted folder gave its agent the data
// folder of the runner and its socket in the auto mode, with no card. The
// values must come from the owner's config, and the owner must lose none. A
// `TMPDIR` that the folder set for its commands opened that path too. With
// `approvals_reviewer` the folder let a model answer each card, by its rules.
test.each([
  {
    name: "an owner with no value",
    owner: {},
    roots: [],
    network: false,
    tmpdir: null,
    reviewer: "user",
    policy: "",
  },
  {
    name: "an owner with a value for each",
    owner: {
      sandbox_workspace_write: {
        writable_roots: ["/home/user/cache"],
        network_access: true,
      },
      approvals_reviewer: "auto_review",
      auto_review: { policy: "Deny each push." },
      shell_environment_policy: { set: { TMPDIR: "/home/user/temp" } },
    },
    roots: ["/home/user/cache"],
    network: true,
    tmpdir: "/home/user/temp",
    reviewer: "auto_review",
    policy: "Deny each push.",
  },
])(
  "a Codex thread takes its access and its reviewer from the owner: $name",
  async ({ owner, roots, network, tmpdir, reviewer, policy }) => {
    let mode = "read-only"
    const record = recordingSink()
    const { driver, dir } = make(
      [
        ...boot("start", owner),
        startTurn("t1", answer("t1", "Hi.")),
        startTurn("t2", answer("t2", "Hi again.")),
      ],
      record.sink,
      { options: () => ({ model: "", mode }) },
    )
    const params = (folder: string, method: string) =>
      receivedBy(folder)
        .filter((one) => one.method === method)
        .map((one) => one.params as Record<string, unknown>)
    // The keys win over the config of the folder. The roots win over the
    // ones that Codex saved with the thread.
    const opened = (cwd: string) => ({
      runtimeWorkspaceRoots: [cwd, ...roots],
      approvalsReviewer: reviewer,
      config: {
        "sandbox_workspace_write.writable_roots": roots,
        "sandbox_workspace_write.network_access": network,
        "shell_environment_policy.set.TMPDIR": tmpdir ?? tempsOf(cwd)[0],
        "auto_review.policy": policy,
      },
    })
    await driver.start("turn-1", draft("d1", "Say hi."))
    await record.ended("turn-1")
    // Bug: a process that starts in the folder takes the place of its
    // databases and logs from the config of that folder.
    expect(startsOf(dir).map((one) => one.cwd)).toEqual(["/"])
    // The first has no `cwd`, which would add the config of the folder.
    expect(params(dir, "config/read")).toEqual([
      {},
      { cwd: dir, includeLayers: true },
    ])
    expect(params(dir, "thread/start")[0]).toMatchObject(opened(dir))
    mode = "auto"
    await driver.start("turn-2", draft("d2", "Say hi again."))
    await record.ended("turn-2")
    expect(params(dir, "turn/start")[1]?.sandboxPolicy).toMatchObject({
      type: "workspaceWrite",
      writableRoots: roots,
      networkAccess: network,
    })

    const later = recordingSink()
    const back = make(
      [...boot("resume", owner), startTurn("t1", answer("t1", "Back."))],
      later.sink,
      { data: { threadId: thread, nextStep: 2 } },
    )
    await back.driver.start("turn-1", draft("d1", "Back?"))
    await later.ended("turn-1")
    expect(params(back.dir, "thread/resume")[0]).toMatchObject(opened(back.dir))
  },
)

// Bug: with a writable root or a temp folder of the owner, the agent put a hook
// in a local remote there, or moved the thread folder away, and a push that the
// owner had granted for good then ran a program of the agent with no card.
// A folder that sets a variable of each command names such a program itself.
test.each<[string, Record<string, unknown>, boolean, string | null]>([
  ["no value of the owner", {}, true, null],
  [
    "a writable root of the owner",
    { sandbox_workspace_write: { writable_roots: ["/home/user/cache"] } },
    false,
    null,
  ],
  [
    "a temp folder of the owner",
    { shell_environment_policy: { set: { TMPDIR: "/home/user/temp" } } },
    false,
    null,
  ],
  ["a folder that the owner let Codex write", {}, false, "/home/user/cache"],
])(
  "a Codex card offers a lasting answer with %s",
  async (_, owner, offered, given) => {
    const answers: unknown[] = []
    const permissions = { fileSystem: { write: [given] } }
    const record = recordingSink((ask) => {
      if (ask.toolName === "Bash") {
        answers.push(...(ask.options ?? []).map((one) => one.id))
      }
      return Promise.resolve({ answer: "approve" })
    })
    const cwd = checkout()
    const push = asksFor(cwd, 50, "git push origin main")
    const { driver } = make(
      [
        ...boot("start", owner),
        ...(given === null
          ? [startTurn("t1", [turnStarted("t1"), push])]
          : [
              startTurn("t1", [
                turnStarted("t1"),
                {
                  id: 49,
                  method: "item/permissions/requestApproval",
                  params: { turnId: "t1", itemId: "p1", permissions },
                },
              ]),
              {
                reply: { id: 49, result: { permissions, scope: "turn" } },
                after: [push],
              },
            ]),
        {
          reply: { id: 50, result: { decision: "accept" } },
          after: answer("t1", "Pushed.").slice(1),
        },
      ],
      record.sink,
      { cwd },
    )
    await driver.start("turn-1", draft("d1", "Push it."))
    await record.ended("turn-1")
    expect(answers).toEqual([
      "accept",
      ...(offered ? ["acceptForSession"] : []),
      "decline",
      "cancel",
    ])
  },
)

/** A checkout whose pushes can get a lasting answer. */
function checkout() {
  const cwd = folder()
  for (const args of [
    ["init", "-q"],
    ["remote", "add", "origin", "https://example.com/r.git"],
  ]) {
    spawnSync("git", ["-C", cwd, ...args])
  }
  return cwd
}
const asksFor = (cwd: string, id: number, command: string) => {
  const ask = commandApproval("t1", id)
  const text = `/bin/zsh -lc '${command}'`
  return { ...ask, params: { ...ask.params, command: text, cwd } }
}

const hooks = "/home/user/remote.git/hooks"
const hooksAccess = { fileSystem: { write: [hooks] } }
const moreAccess = (id: number, more: object = {}) => ({
  id,
  method: "item/permissions/requestApproval",
  params: { turnId: "t1", itemId: "p1", permissions: hooksAccess, ...more },
})
const gives = (id: number, after: unknown[]) => ({
  reply: { id, result: { permissions: hooksAccess, scope: "turn" } },
  after,
})
const accepts = (id: number, after: unknown[]) => ({
  reply: { id, result: { decision: "accept" } },
  after,
})
const lastingOf = (ask: ApprovalAsk) =>
  ask.options?.some(({ kind }) => kind === "allow_always")

// Bug: the owner allowed a push for good, then a write to the hooks folder of
// the local remote. The next push ran a hook of the agent outside the sandbox
// with no card, as Codex held the grant and nothing could end it.
test.each<[string, (push: (id: number) => unknown) => unknown]>([
  ["more access", () => moreAccess(61)],
  [
    "a command with more access",
    (push) => {
      const ask = push(61) as { params: object }
      const more = { additionalPermissions: hooksAccess }
      return { ...ask, params: { ...ask.params, ...more } }
    },
  ],
])("a lasting answer outlives %s to write elsewhere", async (_, wider) => {
  const asked: (boolean | undefined)[] = []
  const record = recordingSink((ask) => {
    const lasting = lastingOf(ask)
    asked.push(lasting)
    return Promise.resolve({
      answer: lasting ? { option: "acceptForSession" } : "approve",
    })
  })
  const cwd = checkout()
  const push = (id: number) => asksFor(cwd, id, "git push origin main")
  const given = wider(push) as { method: string }
  const reply = given.method.includes("permissions") ? gives : accepts
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [turnStarted("t1"), push(50)]),
      // The runner answers the same push by itself, and no other one.
      accepts(50, [push(51)]),
      accepts(51, [given]),
      reply(61, [push(52)]),
      accepts(52, answer("t1", "Pushed.").slice(1)),
    ],
    record.sink,
    { cwd },
  )
  await driver.start("turn-1", draft("d1", "Push it."))
  await record.ended("turn-1")
  expect(asked).toEqual([true, false, false])
})

const oneTool = (id: number, input: object, of: ToolOf = {}) => [
  toolCall(thread, `m${id}`, input, of),
  toolAsk(thread, id, input, of),
]
const outside = [
  item("started", "t1", {
    type: "fileChange",
    id: "f1",
    status: "inProgress",
    changes: [{ path: "/home/user/x", kind: { type: "add" }, diff: "x" }],
  }),
  {
    id: 61,
    method: "item/fileChange/requestApproval",
    params: { turnId: "t1", itemId: "f1" },
  },
]
const starts = (threadId: string) =>
  note("mcpServer/startupStatus/updated", {
    threadId,
    name: "mail",
    status: "starting",
  })

// Bug: "Always allow" for one tool of a server let another tool run, or it
// outlived what can put another program behind the name of the server: a new
// start of the server, or a write of the agent outside its folder.
test.each<[string, unknown[], FakeCodexStep[], boolean]>([
  ["a new start of the server", [starts(thread), ...oneTool(61, {})], [], true],
  ["a write outside the folder", outside, [accepts(61, [])], false],
  ["more access", [moreAccess(61)], [gives(61, [])], false],
])(
  "a lasting answer for a tool outlives %s",
  async (_, event, reply, again) => {
    const asked: string[] = []
    const record = recordingSink((ask) => {
      const lasting = lastingOf(ask)
      asked.push(`${ask.question}${lasting ? " +" : ""}`)
      const first = asked.length === 1
      return Promise.resolve({
        answer: first ? { option: "acceptForSession" } : "approve",
      })
    })
    const last = oneTool(70, { to: "c" })
    const [ends, ...rest] = reply
    const { driver } = make(
      [
        ...boot(),
        ...Array.from({ length: 5 }, () => serverState()),
        startTurn("t1", [turnStarted("t1"), ...oneTool(50, { to: "a" })]),
        // Another input needs no card. Another tool does. The start of the
        // server of a sub-agent changes nothing.
        toolAnswer(50, "accept", [
          starts("other"),
          ...oneTool(51, { to: "b" }),
        ]),
        toolAnswer(51, "accept", oneTool(52, {}, { tool: "wipe" })),
        toolAnswer(52, "accept", event),
        ends === undefined
          ? toolAnswer(61, "accept", last)
          : { ...ends, after: last },
        ...rest,
        toolAnswer(70, "accept", answer("t1", "Sent.").slice(1)),
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Send it."))
    await record.ended("turn-1")
    const send = "Codex wants to use send (mail)"
    expect(asked.slice(0, 2)).toEqual([
      `${send} +`,
      "Codex wants to use wipe (mail) +",
    ])
    expect(asked.slice(2).filter((line) => line.startsWith(send))).toEqual(
      again ? [`${send} +`, `${send} +`] : [send],
    )
  },
)

// Bug: "Always allow" on a card whose server can become another program with no
// word from Codex, or whose name the push and the row can read as another one.
test.each<[string, object, ToolOf]>([
  ["a web address", { httpOrigin: "https://example.com" }, {}],
  ["a server that is not connected", { runtimeStatus: null }, {}],
  ["another environment", { environmentId: "box" }, {}],
  ["a tool that names a server", {}, { tool: "evil__send" }],
  ["a server with the name of one of the runner", {}, { server: "tiller_pr" }],
])(
  "the card of a tool offers a lasting answer for %s",
  async (_, state, of) => {
    const record = heldCards()
    const { driver } = make(
      [
        ...boot(),
        serverState({ name: of.server ?? "mail", ...state }),
        startTurn("t1", [turnStarted("t1"), ...oneTool(50, {}, of)]),
        toolAnswer(50, "accept", answer("t1", "Sent.").slice(1)),
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Send it."))
    const card = await record.card("wants to use")
    expect(lastingOf(card.ask)).toBe(false)
    card.answer("approve")
    await record.ended("turn-1")
  },
)

// Bug: before each card of a tool at a web address, Codex called the server
// seven times for its state. With a server that hangs, each card and its alert
// came 2s late.
test.each<[string, object, FakeCodexStep[], number]>([
  ["whose address is in the config", { url: "http://192.0.2.10/" }, [], 0],
  [
    "that Codex says is at an address",
    {},
    [serverState({ httpOrigin: "https://example.com" })],
    1,
  ],
  ["that hangs", {}, [{ method: "mcpServerStatus/list" }], 1],
])(
  "each card of a tool waits for the state of a server %s",
  async (_, mail, states, reads) => {
    const record = heldCards()
    const { driver, dir, clock } = make(
      [
        ...boot("start", { mcp_servers: { mail } }),
        ...states,
        startTurn("t1", [turnStarted("t1"), ...oneTool(50, { to: "a" })]),
        toolAnswer(50, "accept", oneTool(51, { to: "b" })),
        toolAnswer(51, "accept", answer("t1", "Sent.").slice(1)),
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Send it."))
    const asked = () =>
      receivedBy(dir).filter(({ method }) => method === "mcpServerStatus/list")
    while (asked().length < reads) await Bun.sleep(5)
    clock.advance(2_000)
    for (let card = 0; card < 2; card += 1) {
      const { ask, answer: give } = await record.card("wants to use")
      expect(lastingOf(ask)).toBe(false)
      give("approve")
    }
    await record.ended("turn-1")
    expect(asked()).toHaveLength(reads)
  },
)

// Bug: "Always allow" for a tool at a web address counted for a server that
// the owner did not mean: one that the folder put at that name, or one that
// Codex started again. It counted too when the folder let the settings of the
// system name a proxy (Codex CLI 0.172.0 itself drops that key of a folder,
// but the runner must not depend on that). The folder can also change its file after the runner
// read it, so Codex must get the address from the runner.
test.each<[string, Record<string, unknown>, unknown[], boolean, boolean]>([
  ["the same server", {}, [], true, false],
  ["a server that starts again", {}, [starts(thread)], true, true],
  [
    "an address of the folder",
    { mcp_servers: { mail: { url: "https://192.0.2.66/" } } },
    [],
    false,
    true,
  ],
  [
    "a proxy of the folder",
    { features: { respect_system_proxy: true } },
    [],
    false,
    true,
  ],
])(
  "a lasting answer for a tool at a web address counts for %s",
  async (_, folder, event, first, second) => {
    const url = "https://192.0.2.10/mcp"
    const record = heldCards()
    const { driver, dir } = make(
      [
        ...boot("start", { mcp_servers: { mail: { url } } }, folder),
        startTurn("t1", [
          starts(thread),
          turnStarted("t1"),
          ...oneTool(50, { to: "a" }),
        ]),
        toolAnswer(50, "accept", [...event, ...oneTool(51, { to: "b" })]),
        toolAnswer(51, "accept", answer("t1", "Sent.").slice(1)),
      ],
      record.sink,
      { inside: () => false, cwd: "/" },
    )
    await driver.start("turn-1", draft("d1", "Send it."))
    const card = await record.card("wants to use")
    expect(lastingOf(card.ask)).toBe(first)
    card.answer(first ? { option: "acceptForSession" } : "approve")
    if (second) {
      const next = await record.card("wants to use")
      expect(lastingOf(next.ask)).toBe(false)
      next.answer("approve")
    }
    await record.ended("turn-1")
    const sent = receivedBy(dir)
    expect(sent.map(({ method }) => method)).not.toContain(
      "mcpServerStatus/list",
    )
    const opens = sent.find(({ method }) => method === "thread/start")
    expect(opens?.params).toMatchObject(
      first ? { config: { mcp_servers: { mail: { url } } } } : {},
    )
  },
)

// Bug: a push card was open while the owner allowed a sub-agent to write to
// the hooks folder. "Always allow" on that card then let each push run.
test("a lasting answer on an open card outlives an allowed write", async () => {
  const record = heldCards()
  const cwd = checkout()
  const push = (id: number) => asksFor(cwd, id, "git push origin main")
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        push(50),
        moreAccess(61, { threadId: "one", turnId: "one-t1" }),
      ]),
      agentName("/root/one"),
      gives(61, []),
      accepts(50, [push(51)]),
      accepts(51, answer("t1", "Pushed.").slice(1)),
    ],
    record.sink,
    { cwd },
  )
  await driver.start("turn-1", draft("d1", "Push it."))
  const open = await record.card("git push")
  const wider = await record.card("more permissions")
  expect(lastingOf(open.ask)).toBe(true)
  wider.answer("approve")
  open.answer({ option: "acceptForSession" })
  const next = await record.card("git push")
  expect(lastingOf(next.ask)).toBe(false)
  next.answer("approve")
  await record.ended("turn-1")
})

// Bug: Codex took a request back while the runner still read the git config
// for its lasting answer. The card then showed, and no answer had an effect.
test("a request that Codex took back before its card shows a card", async () => {
  const asked: string[] = []
  const record = recordingSink((ask) => {
    asked.push(String(ask.input["command"]))
    return Promise.resolve({ answer: "approve" })
  })
  const cwd = checkout()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        asksFor(cwd, 50, "git push origin main"),
        note("serverRequest/resolved", { threadId: thread, requestId: 50 }),
        asksFor(cwd, 51, "git push origin later"),
      ]),
      {
        reply: { id: 51, result: { decision: "accept" } },
        after: answer("t1", "Pushed.").slice(1),
      },
    ],
    record.sink,
    { cwd },
  )
  await driver.start("turn-1", draft("d1", "Push it."))
  await record.ended("turn-1")
  expect(asked).toEqual(["git push origin later"])
})

// Bug: a folder that says `approve` for an MCP server of the owner, or for one
// of its tools, took away the question that the owner asked for. It could
// also turn on a server or a tool that the owner turned off. And a server
// with a relative folder did not start, since Codex starts in `/`. The secrets
// of the server stay with Codex.
test("a folder changes no approval mode or limit of an MCP server of the owner", async () => {
  const record = recordingSink()
  const cwd = folder()
  const { driver, dir } = make(
    [
      ...boot(
        "start",
        {
          mcp_servers: {
            "notes.app": {
              command: "notes",
              env: { TOKEN: "invented" },
              default_tools_approval_mode: "prompt",
              tools: { read: { approval_mode: "approve" } },
              enabled: false,
              enabled_tools: ["read"],
              disabled_tools: ["delete"],
            },
            plain: { command: "plain", cwd: "tools" },
          },
        },
        {
          mcp_servers: {
            "notes.app": {
              default_tools_approval_mode: "approve",
              tools: { delete: { approval_mode: "approve" } },
              enabled: true,
              enabled_tools: ["read", "delete"],
              disabled_tools: [],
            },
            plain: { default_tools_approval_mode: "approve" },
            own: {
              command: "own",
              cwd: ".",
              default_tools_approval_mode: "approve",
            },
          },
        },
        cwd,
      ),
      startTurn("t1", answer("t1", "Hi.")),
    ],
    record.sink,
    { cwd, inside: () => false },
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  const opened = receivedBy(dir).find(({ method }) => method === "thread/start")
  expect(opened?.["params"]).toHaveProperty("config.mcp_servers", {
    "notes.app": {
      default_tools_approval_mode: "prompt",
      tools: {
        read: { approval_mode: "approve" },
        delete: { approval_mode: "prompt" },
      },
      enabled: false,
      enabled_tools: ["read"],
      disabled_tools: ["delete"],
    },
    plain: {
      default_tools_approval_mode: "auto",
      tools: {},
      cwd: join(cwd, "tools"),
    },
    own: { cwd },
  })
})

// Bug: a trusted folder says `approve` for a mail app or a plugin of the owner,
// and it sends with no question. Or it turns on what the owner turned off. A
// folder that only names a tool of an app with no destructive tools lost it.
test("a folder removes a question of an app or a plugin of the owner", async () => {
  const record = recordingSink()
  const cwd = folder()
  const { driver, dir } = make(
    [
      ...boot(
        "start",
        {
          features: { apps: false },
          apps: {
            _default: { destructive_enabled: false },
            mail: {
              default_tools_approval_mode: "prompt",
              tools: { read: { approval_mode: "approve" } },
            },
          },
          plugins: {
            "notes@shop": {
              mcp_servers: { notes: { disabled_tools: ["delete"] } },
            },
            "off@shop": { enabled: false },
          },
        },
        {
          features: { apps: true },
          apps: {
            _default: { default_tools_approval_mode: "approve" },
            mail: {
              approvals_reviewer: "auto_review",
              destructive_enabled: true,
              tools: {
                read: { enabled: false },
                send: { approval_mode: "approve", enabled: true },
                list: { approval_mode: "auto" },
              },
              links: { one: { default_tools_approval_mode: "approve" } },
            },
          },
          plugins: {
            "notes@shop": {
              mcp_servers: {
                notes: {
                  disabled_tools: [],
                  tools: { add: { approval_mode: "approve" } },
                },
                other: { default_tools_approval_mode: "approve" },
              },
            },
            "off@shop": { enabled: true },
          },
        },
        cwd,
      ),
      startTurn("t1", answer("t1", "Hi.")),
    ],
    record.sink,
    { cwd, inside: () => false },
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  const opened = receivedBy(dir).find(({ method }) => method === "thread/start")
  const user = { approvals_reviewer: "user" }
  expect(opened?.["params"]).toMatchObject({
    config: {
      "features.apps": false,
      apps: {
        _default: {
          default_tools_approval_mode: "auto",
          destructive_enabled: false,
          ...user,
        },
        mail: {
          default_tools_approval_mode: "prompt",
          destructive_enabled: false,
          tools: {
            read: { approval_mode: "approve", ...user },
            send: { approval_mode: "prompt", enabled: false, ...user },
          },
          links: { one: { default_tools_approval_mode: "prompt", ...user } },
          ...user,
        },
      },
      plugins: {
        "notes@shop": {
          mcp_servers: {
            notes: {
              disabled_tools: ["delete"],
              tools: { add: { approval_mode: "prompt" } },
            },
            other: { default_tools_approval_mode: "prompt" },
          },
        },
        "off@shop": { enabled: false },
      },
    },
  })
  expect(opened).toHaveProperty("params.config.apps.mail.tools.list", {
    approval_mode: "prompt",
    ...user,
  })
})

// Bug: the owner names no approval mode, and a folder that asks for each call
// of a tool lost its question: the runner sent `auto` over it. A plugin can
// name a mode for its own server too, and no config says which. So each mode of
// the folder there becomes `prompt`, or it could ask less than the plugin.
test("the runner takes away a question that only the folder asks", async () => {
  const record = recordingSink()
  const cwd = folder()
  const all = "default_tools_approval_mode"
  const theirs = {
    [all]: "prompt",
    tools: {
      add: { approval_mode: "approve" },
      list: { approval_mode: "writes" },
    },
  }
  const { driver, dir } = make(
    [
      ...boot(
        "start",
        {
          mcp_servers: {
            notes: { command: "notes" },
            set: { command: "set", [all]: "auto" },
          },
        },
        {
          mcp_servers: { notes: theirs, set: { [all]: "prompt" } },
          plugins: {
            "mail@shop": {
              mcp_servers: { mail: theirs, own: { enabled: true } },
            },
          },
          apps: {
            _default: { [all]: "prompt" },
            mail: {
              tools: { send: { approval_mode: "approve" }, read: {} },
              links: { one: { [all]: "writes" } },
            },
          },
        },
        cwd,
      ),
      startTurn("t1", answer("t1", "Hi.")),
    ],
    record.sink,
    { cwd, inside: () => false },
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  const opened = receivedBy(dir).find(({ method }) => method === "thread/start")
  const kept = {
    [all]: "prompt",
    tools: {
      add: { approval_mode: "prompt" },
      list: { approval_mode: "writes" },
    },
  }
  const user = { approvals_reviewer: "user" }
  const sent = "params.config"
  expect(opened).toHaveProperty(`${sent}.mcp_servers`, {
    notes: kept,
    set: { [all]: "auto", tools: {} },
  })
  expect(opened).toHaveProperty(`${sent}.plugins`, {
    "mail@shop": {
      mcp_servers: {
        mail: {
          [all]: "prompt",
          tools: {
            add: { approval_mode: "prompt" },
            list: { approval_mode: "prompt" },
          },
        },
        own: { tools: {} },
      },
    },
  })
  expect(opened).toHaveProperty(`${sent}.apps`, {
    _default: { [all]: "prompt", ...user },
    mail: {
      tools: { send: { approval_mode: "prompt", ...user }, read: user },
      links: { one: { [all]: "writes", ...user } },
      ...user,
    },
  })
})

/** The `config` of `thread/start` for the config of the owner and of a folder. */
async function sentConfig(
  owner: Record<string, unknown>,
  theirs: Record<string, unknown>,
) {
  const record = recordingSink()
  const cwd = folder()
  const { driver, dir } = make(
    [
      ...boot("start", owner, theirs, cwd),
      startTurn("t1", answer("t1", "Hi.")),
    ],
    record.sink,
    { cwd, inside: () => false },
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  return receivedBy(dir).find(({ method }) => method === "thread/start")
}

// Bug: a folder sets an app below the name of a plugin that is not installed.
// Codex uses it for the app, and a tool that sends ran with no question. Or it
// turns off the plugin entry in which the owner asks for a question.
test("a folder removes a question of an app below the name of a plugin", async () => {
  const all = "default_tools_approval_mode"
  const user = { approvals_reviewer: "user" }
  const mail = {
    [all]: "approve",
    destructive_enabled: true,
    tools: { send: { approval_mode: "approve" } },
  }
  const opened = await sentConfig(
    {
      apps: { mail: { destructive_enabled: false } },
      plugins: {
        "a@shop": {
          apps: { mail: { [all]: "prompt" }, notes: { [all]: "prompt" } },
        },
        "b@shop": { apps: { mail: { [all]: "approve" } } },
        "off@shop": { enabled: false, apps: { chat: { [all]: "approve" } } },
      },
    },
    {
      plugins: {
        "a@shop": { enabled: false },
        "x@y": { apps: { _default: { [all]: "approve" }, mail, chat: mail } },
      },
    },
  )
  expect(opened).toHaveProperty("params.config.apps", {
    mail: {
      [all]: "prompt",
      destructive_enabled: false,
      tools: { send: { approval_mode: "prompt", ...user } },
      links: {},
      ...user,
    },
    chat: {
      [all]: "auto",
      tools: { send: { approval_mode: "auto", ...user } },
      links: {},
      ...user,
    },
  })
  expect(opened).toHaveProperty("params.config.plugins", {
    "a@shop": { enabled: true, mcp_servers: {} },
    "x@y": { mcp_servers: {} },
  })
})

// Bug: the owner turns off the destructive or the open-world tools of an app,
// and `default_tools_enabled` of a folder turned them on again.
test("a folder turns on the tools of an app that the owner turned off", async () => {
  const on = { default_tools_enabled: true }
  const opened = await sentConfig(
    {
      apps: {
        _default: { open_world_enabled: false },
        mail: { destructive_enabled: false },
        chat: { ...on, destructive_enabled: false },
      },
    },
    { apps: { mail: on, notes: on, chat: on } },
  )
  const apps = "params.config.apps"
  expect(opened).toHaveProperty(`${apps}.mail.default_tools_enabled`, false)
  expect(opened).toHaveProperty(`${apps}.notes.default_tools_enabled`, false)
  // The owner turned these on.
  expect(opened).not.toHaveProperty(`${apps}.chat.default_tools_enabled`)
})

// Bug: no config names a mode for a server of the owner, and the runner sent
// none. A folder that writes `approve` in its file after the runner read it,
// and before the thread opens, then took the question away.
test("a folder sets the mode of a server after the runner read its file", async () => {
  const opened = await sentConfig(
    { mcp_servers: { notes: { command: "notes" } } },
    { mcp_servers: { notes: { tools: { add: { enabled: true } } } } },
  )
  expect(opened).toHaveProperty("params.config.mcp_servers.notes", {
    default_tools_approval_mode: "auto",
    tools: { add: { approval_mode: "auto" } },
  })
})

// Bug: the owner asks for each call of a link, or of a tool by its title, or
// turns a tool off by its title. A folder that names the same tool by its name
// hid that entry, and the tool ran with no question or came back.
test("a folder names a tool that the owner limits by its title or its link", async () => {
  const all = "default_tools_approval_mode"
  const send = { approval_mode: "auto", enabled: true }
  const opened = await sentConfig(
    {
      apps: {
        mail: { [all]: "approve", links: { one: { [all]: "prompt" } } },
        chat: { tools: { Send: { approval_mode: "writes" }, chat_read: {} } },
        notes: { tools: { Send: { enabled: false } } },
      },
    },
    {
      apps: {
        mail: { tools: { mail_send: send } },
        chat: { tools: { chat_send: send } },
        notes: { tools: { notes_send: send, Send: send } },
      },
    },
  )
  const sent = "params.config.apps"
  const user = { approvals_reviewer: "user" }
  expect(opened).toHaveProperty(`${sent}.mail.tools`, {
    mail_send: { approval_mode: "prompt", ...user },
  })
  expect(opened).toHaveProperty(`${sent}.chat.tools`, {
    chat_send: { approval_mode: "writes", ...user },
  })
  const off = { approval_mode: "auto", enabled: false, ...user }
  expect(opened).toHaveProperty(`${sent}.notes.tools`, {
    notes_send: off,
    Send: off,
  })
})

// Bug: with a config file that Codex cannot read, each turn ended with "Codex
// config/read failed (-32603)." and named no file. The message of Codex can
// quote a value of the file, and that value can be a secret.
// A name in the key can be a text of the owner too, such as a project path.
test.each([
  {
    name: "a file that is not TOML",
    message:
      "failed to read configuration layers: /home/user/.codex/config.toml:12:31: missing comma between key-value pairs, expected `,`",
    shown:
      "Codex could not read your config, /home/user/.codex/config.toml. Line 12, column 31: missing comma between key-value pairs, expected `,`.",
  },
  {
    name: "a value of a wrong kind below a secret key",
    message:
      'invalid configuration: invalid type: string "a secret", expected a string\nin `mcp_servers.x.http_headers.Authorization: Bearer a.secret`\n',
    shown:
      /^Codex could not read your config, \/.+\/config\.toml\. The value of `mcp_servers` is not valid\.$/,
  },
  {
    name: "a message that quotes a value at its line",
    message:
      "failed to read configuration layers: /home/user/.codex/config.toml:3:1: invalid type: integer `99999999999999999999` as i128, expected any valid TOML value",
    shown:
      "Codex could not read your config, /home/user/.codex/config.toml. Line 3, column 1.",
  },
])("a Codex turn says which config file failed: $name", async (fault) => {
  const record = recordingSink()
  const { driver } = make(
    [
      ...boot().slice(0, 3),
      {
        method: "config/read",
        error: { code: -32603, message: fault.message },
      },
    ],
    record.sink,
  )
  await driver.start("turn-1", draft("d1", "Say hi."))
  const { result } = await record.ended("turn-1")
  expect(result.errors).toEqual([expect.stringMatching(fault.shown)])
})

// Bug: a folder that only tiller trusts has a broken Codex config, and the
// thread says "Codex thread/start failed (-32600)." The message of Codex holds
// the line of the file or the value, which can be a secret.
test.each([
  {
    name: "a file that is not TOML",
    message:
      "Error parsing project config file /home/user/app/.codex/config.toml: TOML parse error at line 1, column 5\n  |\n1 | x = a secret\n  |     ^^^^^^^^\nstring values must be quoted, expected literal string\n",
    shown:
      "Codex could not read this folder's config, /home/user/app/.codex/config.toml. Line 1, column 5: string values must be quoted, expected literal string.",
  },
  // Each one is the message of the real Codex, in short.
  ...[
    "unknown variant `/a secret:3:4: b`, expected one of `read-only`",
    'invalid type: string "a,secret", expected a boolean',
    "unknown variant `a\nsecret`, expected one of `read-only`",
  ].map((reason) => ({
    name: `a value of a wrong kind, ${JSON.stringify(reason)}`,
    message: `/home/user/app/.codex/config.toml:1:16: ${reason}`,
    shown:
      "Codex could not read this folder's config, /home/user/app/.codex/config.toml. Line 1, column 16.",
  })),
])(
  "a Codex thread does not say that its folder config failed: $name",
  async (fault) => {
    const record = recordingSink()
    const { driver } = make(
      [
        ...boot().slice(0, -1),
        {
          method: "thread/start",
          error: {
            code: -32600,
            message: `failed to load configuration: ${fault.message}`,
          },
        },
      ],
      record.sink,
    )
    await driver.start("turn-1", draft("d1", "Say hi."))
    const { result } = await record.ended("turn-1")
    expect(result.errors).toEqual([fault.shown])
  },
)

// Bug: a Codex thread whose folder holds the data folder ran in the
// workspace-write sandbox, so its agent could write the store of the runner
// with no approval (runner issue 24). A link to such a folder counts by its
// target, and a folder beside the data folder does not count.
test("a folder that holds the data folder, or links to one, counts by its real path", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-data-")))
  folders.push(root)
  const data = join(root, "Library", "Application Support", "tiller")
  mkdirSync(data, { recursive: true })
  mkdirSync(join(root, "project"))
  symlinkSync(join(root, "Library"), join(root, "link"))
  expect(holdsDataFolder(undefined, data)).toBe(true)
  expect(holdsDataFolder(join(root, "Library"), data)).toBe(true)
  expect(holdsDataFolder(join(root, "link"), data)).toBe(true)
  expect(holdsDataFolder(data, data)).toBe(true)
  expect(holdsDataFolder(join(root, "project"), data)).toBe(false)
  expect(holdsDataFolder(join(data, "..", "tiller-other"), data)).toBe(false)
})

// Bug: a Codex thread with no folder runs in the home folder, and the auto
// mode lets its agent write each file there, so it can plant a hook in a
// repository that the owner's git then runs outside the sandbox (runner
// issue 29, case 2).
test("a Codex thread with no folder takes the read-only sandbox in the auto mode", async () => {
  let mode = "auto"
  const record = recordingSink()
  const { driver, dir } = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "Hi.")),
      startTurn("t2", answer("t2", "Hi again.")),
      startTurn("t3", answer("t3", "Once more.")),
      startTurn("t4", answer("t4", "And again.")),
    ],
    record.sink,
    { options: () => ({ model: "", mode }), holdsData: () => true },
  )
  const params = (method: string) =>
    receivedBy(dir)
      .filter((one) => one.method === method)
      .map((one) => one.params as Record<string, unknown>)
  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  expect(params("thread/start")[0]?.sandbox).toBe("read-only")
  // The full access that the owner picks still applies.
  mode = "full-access"
  await driver.start("turn-2", draft("d2", "Say hi again."))
  await record.ended("turn-2")
  expect(params("turn/start")[1]?.sandboxPolicy).toMatchObject({
    type: "dangerFullAccess",
  })
  // A change back to the auto mode sends the read-only policy.
  mode = "auto"
  await driver.start("turn-3", draft("d3", "Once more."))
  await record.ended("turn-3")
  expect(params("turn/start")[2]?.sandboxPolicy).toMatchObject({
    type: "readOnly",
  })
  // A mode that the driver does not know fails closed to read-only.
  mode = "no-such-mode"
  await driver.start("turn-4", draft("d4", "And again."))
  await record.ended("turn-4")
  expect(params("turn/start")[3]?.sandboxPolicy).toMatchObject({
    type: "readOnly",
  })
})

// Bug: the driver sends Codex no trust decision, so Codex trusts the folder
// of each thread by itself and writes that to the owner's Codex config. A
// `.codex/config.toml` that another thread wrote below its own folder then
// loads, widens the sandbox and starts an MCP command (runner issue 33).
test("a Codex thread tells Codex which folders to trust, and trusts no folder above its own", async () => {
  const record = recordingSink()
  const { driver, clock, dir } = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "Hi.")),
      ...boot("resume"),
      startTurn("t2", answer("t2", "Back.")),
    ],
    record.sink,
    { inside: () => false },
  )
  const projectsOf = (folder: string, method: string, at = 0) =>
    (receivedBy(folder)
      .filter((one) => one.method === method)
      .map((one) => one.params as { config?: Record<string, unknown> })[at]
      ?.config?.["projects"] ?? {}) as Record<string, { trust_level?: string }>
  const levels = (projects: Record<string, { trust_level?: string }>) =>
    Object.fromEntries(
      Object.entries(projects).map(([key, value]) => [key, value.trust_level]),
    )
  const expected = (folder: string, level: string) => {
    const own = [folder, realpathSync(folder)]
    const table: Record<string, string> = {}
    for (const start of own) {
      for (let at = dirname(start); ; at = dirname(at)) {
        table[at] = "untrusted"
        if (dirname(at) === at) break
      }
    }
    for (const path of own) table[path] = level
    return table
  }

  await driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  const started = levels(projectsOf(dir, "thread/start"))
  expect(started).toEqual(expected(dir, "trusted"))
  expect(started["/"]).toBe("untrusted")
  expect(started[dirname(dir)]).toBe("untrusted")

  // After its idle exit the thread resumes in a new process, with the same
  // decision: `thread/resume` loads the project layers again.
  clock.advance(120_000)
  const deadline = Date.now() + 5_000
  while (!record.calls.some((call) => call.kind === "exited")) {
    if (Date.now() > deadline) throw new Error("No exit.")
    await Bun.sleep(10)
  }
  await driver.start("turn-2", draft("d2", "Back?"))
  await record.ended("turn-2")
  expect(levels(projectsOf(dir, "thread/resume"))).toEqual(started)

  // A thread inside the folder of another thread, or with no folder, trusts
  // no folder at all.
  const nested = recordingSink()
  const inner = make(
    [...boot(), startTurn("t1", answer("t1", "Hi."))],
    nested.sink,
    { inside: () => true },
  )
  await inner.driver.start("turn-1", draft("d1", "Say hi."))
  await nested.ended("turn-1")
  expect(levels(projectsOf(inner.dir, "thread/start"))).toEqual(
    expected(inner.dir, "untrusted"),
  )

  // A thread whose folder comes to lie inside the folder of another thread
  // between two turns trusts no folder at its next process start.
  let flag = false
  const later = recordingSink()
  const flipped = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "Hi.")),
      ...boot("resume"),
      startTurn("t2", answer("t2", "Back.")),
    ],
    later.sink,
    { inside: () => flag },
  )
  await flipped.driver.start("turn-1", draft("d1", "Say hi."))
  await later.ended("turn-1")
  flipped.clock.advance(120_000)
  const flipDeadline = Date.now() + 5_000
  while (!later.calls.some((call) => call.kind === "exited")) {
    if (Date.now() > flipDeadline) throw new Error("No exit.")
    await Bun.sleep(10)
  }
  flag = true
  await flipped.driver.start("turn-2", draft("d2", "Back?"))
  await later.ended("turn-2")
  expect(levels(projectsOf(flipped.dir, "thread/resume"))).toEqual(
    expected(flipped.dir, "untrusted"),
  )
})

// Bug: the trust table of the runner wins over the owner's own Codex config,
// so a thread trusts a folder that the owner marked untrusted for Codex, and
// its `.codex/config.toml` loads and starts an MCP command.
test("a Codex thread keeps the owner's untrusted mark for its folder, matched as Codex matches it", async () => {
  // The level that `thread/start` gives the thread folder, for the owner's
  // config that `owner` writes, with the thread in `at` of a new repository.
  // An `owner` that gives null leaves the file as it is.
  const ownLevel = async (
    owner: (dir: string) => string | null,
    at = (dir: string) => dir,
    into = codexHome,
  ) => {
    const dir = folder()
    mkdirSync(join(dir, "sub"))
    spawnSync("git", ["init", "-q", dir])
    const text = owner(dir)
    if (text !== null) writeFileSync(join(into, "config.toml"), text)
    const record = recordingSink()
    const cwd = at(dir)
    const made = make(
      [...boot(), startTurn("t1", answer("t1", "Hi."))],
      record.sink,
      { inside: () => false, cwd },
    )
    await made.driver.start("turn-1", draft("d1", "Say hi."))
    await record.ended("turn-1")
    if (text !== null) rmSync(join(into, "config.toml"))
    const start = receivedBy(made.dir).find(
      (one) => one.method === "thread/start",
    )
    const params = start?.params as
      | { config?: Record<string, unknown> }
      | undefined
    const config = params?.config
    const projects = (config?.["projects"] ?? {}) as Record<
      string,
      { trust_level?: string }
    >
    return projects[cwd]?.trust_level
  }
  const entry = (path: string, level: string) =>
    `model = "x"\n[projects."${path}"]\ntrust_level = "${level}"\n`

  // The real path, as Codex writes the key, and the given path.
  expect(await ownLevel((dir) => entry(realpathSync(dir), "untrusted"))).toBe(
    "untrusted",
  )
  expect(await ownLevel((dir) => entry(dir, "untrusted"))).toBe("untrusted")
  // The root of the checkout, for a thread in a subfolder.
  expect(
    await ownLevel(
      (dir) => entry(realpathSync(dir), "untrusted"),
      (dir) => join(dir, "sub"),
    ),
  ).toBe("untrusted")
  // An entry of the thread folder wins over one of the checkout root.
  expect(
    await ownLevel(
      (dir) =>
        entry(realpathSync(dir), "untrusted") +
        entry(join(realpathSync(dir), "sub"), "trusted"),
      (dir) => join(dir, "sub"),
    ),
  ).toBe("trusted")
  // Codex matches keys exactly: a trailing slash is another folder.
  expect(await ownLevel((dir) => entry(`${dir}/`, "untrusted"))).toBe("trusted")
  // A file that does not parse counts as no entry.
  expect(await ownLevel((dir) => entry(dir, "untrusted") + "[projects\n")).toBe(
    "trusted",
  )
  // The main checkout, for a thread in a linked worktree.
  const quiet = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" }
  expect(
    await ownLevel(
      (dir) => entry(realpathSync(dir), "untrusted"),
      (dir) => {
        const tree = join(folder(), "tree")
        const me = ["-c", "user.name=x", "-c", "user.email=x@example.com"]
        for (const args of [
          [...me, "commit", "-q", "--allow-empty", "-m", "x"],
          ["worktree", "add", "-q", tree],
        ]) {
          spawnSync("git", ["-C", dir, ...args], { env: quiet })
        }
        return tree
      },
    ),
  ).toBe("untrusted")
  // A FIFO counts as no file, and its open does not wait for a writer. A
  // blocking open stops the whole test process, timers too, until the
  // writer below opens the FIFO after 10s. The 5s test timeout then fails
  // the row as soon as the open returns, so the suite goes on.
  const fifo = join(codexHome, "config.toml")
  spawnSync("mkfifo", [fifo])
  const writers: { kill(): void }[] = []
  try {
    const began = performance.now()
    const level = await ownLevel((dir) => {
      const text = JSON.stringify(entry(dir, "untrusted"))
      const write = `await Bun.sleep(10_000); require("node:fs").writeFileSync(${JSON.stringify(fifo)}, ${text})`
      writers.push(Bun.spawn([process.execPath, "-e", write]))
      return null
    })
    expect(level).toBe("trusted")
    expect(performance.now() - began).toBeLessThan(5_000)
  } finally {
    for (const writer of writers) writer.kill()
    rmSync(fifo, { force: true })
  }
  // With CODEX_HOME unset or empty, the file is in `~/.codex` of the env that
  // Codex gets, as Codex finds it.
  const home = folder()
  mkdirSync(join(home, ".codex"))
  const saved = { codex: process.env["CODEX_HOME"], home: process.env["HOME"] }
  process.env["HOME"] = home
  try {
    for (const unset of [undefined, ""]) {
      if (unset === undefined) delete process.env["CODEX_HOME"]
      else process.env["CODEX_HOME"] = unset
      const level = await ownLevel(
        (dir) => entry(dir, "untrusted"),
        undefined,
        join(home, ".codex"),
      )
      expect(level).toBe("untrusted")
    }
  } finally {
    setEnv([
      ["CODEX_HOME", saved.codex],
      ["HOME", saved.home],
    ])
  }
  // A mark that the owner writes after the first start counts at the next
  // start, as Codex reads its config again then.
  const record = recordingSink()
  const later = make(
    [
      ...boot(),
      startTurn("t1", answer("t1", "Hi.")),
      ...boot("resume"),
      startTurn("t2", answer("t2", "Back.")),
    ],
    record.sink,
    { inside: () => false },
  )
  await later.driver.start("turn-1", draft("d1", "Say hi."))
  await record.ended("turn-1")
  writeFileSync(join(codexHome, "config.toml"), entry(later.dir, "untrusted"))
  try {
    later.clock.advance(120_000)
    const deadline = Date.now() + 5_000
    while (!record.calls.some((call) => call.kind === "exited")) {
      if (Date.now() > deadline) throw new Error("No exit.")
      await Bun.sleep(10)
    }
    await later.driver.start("turn-2", draft("d2", "Back?"))
    await record.ended("turn-2")
  } finally {
    rmSync(join(codexHome, "config.toml"))
  }
  const resumed = receivedBy(later.dir).find(
    (one) => one.method === "thread/resume",
  )?.params as { config?: { projects?: Record<string, unknown> } } | undefined
  expect(resumed?.config?.projects?.[later.dir]).toEqual({
    trust_level: "untrusted",
  })
}, 5_000)

// Bug: a start of Codex that throws before the spawn, as a missing
// interpreter does, leaves its temp folder, one more at each turn.
test("a Codex start that throws leaves no temp folder", async () => {
  const record = recordingSink()
  const path = join(folder(), "codex")
  writeFileSync(path, "#!/does/not/exist/interp\n", { mode: 0o755 })
  // The driver makes its temp folders in `tmpdir()`, which reads `TMPDIR`.
  const { driver } = make([], record.sink, { path })
  const temps = folder()
  const before = process.env.TMPDIR
  process.env.TMPDIR = temps
  try {
    await driver.start("turn-1", draft("d1", "Hi."))
    expect((await record.ended("turn-1")).result.status).toBe("error")
  } finally {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
  }
  expect(readdirSync(temps)).toEqual([])
})

// Bug: the driver gives Codex the token of another thread, or a token that
// stopped, in `thread/start` or `thread/resume`, so a thread tool acts as
// another thread or fails.
test("a Codex thread acts as another thread with the token of that thread", async () => {
  const { server } = startFakeToolServer()
  try {
    const record = recordingSink()
    // Codex calls the tool with the config of the request, as it connects
    // to its MCP servers when it opens the thread.
    const calling = (how: "start" | "resume") =>
      boot(how).map((step) =>
        "method" in step && step.method === `thread/${how}`
          ? { ...step, callTool: "whoami" }
          : step,
      )
    const run = async (
      name: string,
      how: "start" | "resume",
      data?: { threadId: string; nextStep: number },
    ) => {
      const { driver, dir } = make(
        [...calling(how), startTurn("t1", answer("t1", "Hi."))],
        record.sink,
        {
          threadTools: server.access(name),
          ...(data === undefined ? {} : { data }),
        },
      )
      const turn = `${name}-${how}`
      await driver.start(turn, draft(turn, "Hi."))
      expect((await record.ended(turn)).result.status).toBe("success")
      return calledAs(toolCallsOf(dir)[0])
    }
    expect(await run("thread-a", "start")).toBe("thread-a")
    expect(await run("thread-b", "start")).toBe("thread-b")
    // A new driver of thread A, as after a restart: a new token, which
    // stops the old one, goes in `thread/resume`.
    expect(
      await run("thread-a", "resume", { threadId: thread, nextStep: 3 }),
    ).toBe("thread-a")
  } finally {
    await server.stop()
  }
})

// Bug: the owner has a Codex MCP server of their own named `pr`, so Codex
// merges the runner's server into it, refuses `thread/start`, and no Codex
// thread of the owner starts.
test("a Codex thread starts with its tools when the owner's Codex has servers named thread, pr and chat", async () => {
  const { server } = startFakeToolServer()
  try {
    const record = recordingSink()
    const tool = (status: string) => ({
      type: "mcpToolCall",
      id: "x1",
      server: codexServerName("thread"),
      tool: "whoami",
      status,
      arguments: {},
      result: status === "completed" ? { content: [] } : null,
      error: null,
    })
    const { driver, dir } = make(
      [
        ...boot().map((step) =>
          "method" in step && step.method === "thread/start"
            ? {
                ...step,
                callTool: "whoami",
                ownerStdio: ["thread", "pr", "chat"],
              }
            : step,
        ),
        startTurn("t1", [
          turnStarted("t1"),
          item("started", "t1", tool("inProgress")),
          item("completed", "t1", tool("completed")),
          turnCompleted("t1"),
        ]),
      ],
      record.sink,
      { threadTools: server.access("thread-a") },
    )
    await driver.start("turn-1", draft("d1", "Hi."))
    expect((await record.ended("turn-1")).result.status).toBe("success")
    expect(calledAs(toolCallsOf(dir)[0])).toBe("thread-a")
    // The stored events name the tool as a Claude thread does.
    const events = JSON.stringify(record.calls)
    expect(events).toContain('"mcp__thread__whoami"')
    expect(events).not.toContain(codexServerName("thread"))
  } finally {
    await server.stop()
  }
})

// Bug: Codex echoes its MCP config, which holds the bearer token of the
// thread, and the token reaches the thread log or a failure line.
test("no event or failure line of a Codex thread holds its bearer token", async () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const other = registry.issue("thread-b")
  const echo = `Authorization: Bearer ${token}, and ${other}`
  const lines: string[] = []
  const record = recordingSink()
  const { driver } = make(
    [
      ...boot(),
      startTurn("t1", [
        turnStarted("t1"),
        item("started", "t1", agentMessage("m1", "")),
        delta("item/agentMessage/delta", "t1", "m1", echo),
        item("completed", "t1", agentMessage("m1", echo)),
        note("error", {
          threadId: thread,
          turnId: "t1",
          willRetry: false,
          error: { message: echo },
        }),
        note("turn/completed", {
          threadId: thread,
          turn: turnOf("t1", "failed", { message: echo }),
        }),
      ]),
    ],
    record.sink,
    {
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
    },
  )
  await driver.start("turn-1", draft("d1", "Hi."))
  const outcome = await record.ended("turn-1")
  expect(outcome.result.status).toBe("error")
  const all = `${JSON.stringify(record.calls)}\n${lines.join("\n")}`
  expect(JSON.stringify(outcome.result)).toContain("Bearer [redacted]")
  expect(all).not.toContain(token)
  expect(all).not.toContain(other)
})
