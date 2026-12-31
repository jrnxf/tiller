// The live output of a Claude command, on the driver with a fake query() of
// the SDK (./fake-query.ts). The first test asks the real Claude Code, with no
// model call.
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { recordingSink } from "../contract"
import { makeClaudeDriver, taskOutput } from "./driver"
import { fakeQuery, load, type Play } from "./fake-query"

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"

// Two commands at once: one of a subagent, and one of the agent. The recording
// holds one after the other.
const recorded = load("sandbox-builtins")
const taskStarted = recorded.find(
  (m) =>
    m.type === "system" &&
    m.subtype === "task_started" &&
    m.task_type === "local_bash",
)
if (taskStarted === undefined) throw new Error("No command in the recording.")
const childCall = "toolu_fixture_09"
const ownCall = "toolu_fixture_10"
const childAsks =
  recorded.findIndex((m) => JSON.stringify(m).includes(`"id":"${childCall}"`)) +
  1
const agentEnds =
  recorded.findIndex((m) =>
    JSON.stringify(m).includes('"tool_use_id":"toolu_fixture_07","type"'),
  ) + 1
const ownStarts = recorded.indexOf(taskStarted) + 1
const task = (over: Record<string, unknown>) =>
  ({ ...taskStarted, ...over }) as SDKMessage
const before = [
  ...recorded.slice(0, childAsks),
  task({ task_id: "child", tool_use_id: childCall, owned_by_subagent: true }),
  ...recorded.slice(agentEnds, ownStarts - 1),
  task({ task_id: "own" }),
  task({ task_id: "background", is_backgrounded: true }),
]
const play: Play = {
  messages: [
    ...before,
    ...recorded.slice(childAsks, agentEnds),
    ...recorded.slice(ownStarts),
  ],
  holdAt: before.length,
}

/** Lets each answer that is ready reach the driver. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

/** A turn that stands still at `held`: while its two commands run. */
async function running(taskOutput: Play["taskOutput"], held = play) {
  const record = recordingSink()
  const fake = fakeQuery([
    { ...held, ...(taskOutput === undefined ? {} : { taskOutput }) },
  ])
  const waiting = new Map<number, () => void>()
  let ids = 0
  const driver = makeClaudeDriver({
    sink: record.sink,
    cwd: join(tmpdir(), "tiller-live-lines-no-such-folder"),
    projectSettings: () => true,
    dataFolder: join(tmpdir(), "tiller-live-lines-no-such-data"),
    options: () => ({}),
    query: fake.query,
    exitGraceMs: 20,
    readBackGraceMs: 50,
    timers: {
      set(run) {
        waiting.set(++ids, run)
        return ids
      },
      clear: (id) => void waiting.delete(id as number),
    },
  })
  await driver.start("turn-1", { id: "d1", text: "Run the commands." })
  if (held.holdAt !== undefined) await fake.held()
  await settle()
  return {
    driver,
    fake,
    record,
    timers: () => waiting.size,
    /** Runs each timer that waits, one time. */
    async pass() {
      const due = [...waiting.values()]
      waiting.clear()
      for (const run of due) run()
      await settle()
    },
    /** What the page shows under each call. */
    shown() {
      const rows: Record<string, string> = {}
      for (const call of record.calls) {
        if (call.kind !== "live" || call.delta.type !== "tool.output") continue
        const { toolUseId, text, cut, replace } = call.delta
        rows[toolUseId] = (cut || replace ? "" : (rows[toolUseId] ?? "")) + text
      }
      return rows
    },
  }
}

// Bug: an update of the SDK removes `getTaskOutput`, which is not in its public
// types, and the rows of the Claude commands lose their lines with no error.
test("Claude Code still answers a question for the output of a command", async () => {
  const home = mkdtempSync(join(tmpdir(), "tiller-live-lines-"))
  const input = Promise.withResolvers<void>()
  const query = sdkQuery({
    // No message comes, so no model runs.
    // oxlint-disable-next-line require-yield -- The input only stays open.
    prompt: (async function* () {
      await input.promise
    })(),
    options: {
      cwd: home,
      settingSources: [],
      env: { PATH: process.env["PATH"], HOME: home },
    },
  })
  try {
    // Claude Code knows the question, and it has no such task.
    await expect(taskOutput(query, "no-such-task")).rejects.toThrow(
      "no shell or Monitor task with that task_id",
    )
  } finally {
    input.resolve()
    query.close()
    rmSync(home, { recursive: true, force: true })
  }
}, 30_000)

// Bug: the output of one command shows in the row of another one, or a slow
// Claude Code gets more questions than it answers.
test("each command shows its own lines, with one question at a time", async () => {
  const asked: string[] = []
  let open = 0
  let most = 0
  let round = 0
  const turn = await running(async (id) => {
    asked.push(id)
    most = Math.max(most, ++open)
    await Promise.resolve()
    open -= 1
    // The output leaves Claude Code as its command ends.
    const output = round === 2 ? "" : `${id} ${round}\n`
    return { task_id: id, output, total_bytes: 9, truncated: false }
  })
  for (round = 1; round <= 2; round += 1) await turn.pass()
  expect(turn.shown()).toEqual({
    [childCall]: "child 1\n",
    [ownCall]: "own 1\n",
  })
  expect(most).toBe(1)
  expect(asked).not.toContain("background")

  const questions = asked.length
  turn.fake.release()
  await turn.record.ended("turn-1")
  await turn.pass()
  expect(asked).toHaveLength(questions)
  expect(turn.timers()).toBe(0)
})

// Bug: from 8 KiB on, each answer has lost its start. A row of dots then stood
// still, and a progress bar took the lines above it away. Half of a character
// at the end of an answer showed the start of a secret in front of it.
test("the lines grow past the 8 KiB of an answer", async () => {
  let printed = Buffer.from("one\ntwo\n")
  const turn = await running(async (id) => ({
    task_id: id,
    output: printed.subarray(-8192).toString(),
    total_bytes: printed.length,
    truncated: printed.length > 8192,
  }))
  const print = async (part: string | Uint8Array) => {
    printed = Buffer.concat([printed, Buffer.from(part)])
    await turn.pass()
    return turn.shown()[ownCall]
  }
  for (let at = 0; at < 5; at++) await print(".".repeat(3000))
  expect(turn.shown()[ownCall]).toBe(`one\ntwo\n${".".repeat(15_000)}`)
  for (let at = 0; at < 5; at++) await print(`\r${"é".repeat(1500)}`)
  expect(turn.shown()[ownCall]).toBe(`one\ntwo\n${"é".repeat(1500)}`)
  // More than an answer holds, so what is between is not known.
  expect(await print(`${"x".repeat(9000)}\nend `)).toBe("end ")
  const [first, second] = Buffer.from("é")
  expect(await print(Uint8Array.of(first ?? 0))).toBe("end ")
  expect(await print(Uint8Array.of(second ?? 0))).toBe("end é")
  turn.fake.release()
  await turn.record.ended("turn-1")
})

// Bug: Claude Code names a second task for a call while the question for the
// first one has no answer. No command got a question after that.
test("a second task of a call does not block the other commands", async () => {
  const second = task({ task_id: "again", tool_use_id: childCall })
  const turn = await running(
    (id) =>
      id === "child"
        ? new Promise(() => {})
        : Promise.resolve({ output: `${id}\n`, truncated: false }),
    {
      messages: [
        ...before,
        second,
        ...play.messages.slice(before.length),
      ] as SDKMessage[],
      holdAt: before.length + 1,
    },
  )
  await turn.pass()
  expect(turn.shown()).toEqual({ [childCall]: "again\n", [ownCall]: "own\n" })
  turn.fake.release()
  await turn.record.ended("turn-1")
})

// Bug: the row of the page names a command that waits. Claude Code can begin
// the call of a subagent before the message with its input comes.
test("each call tells its begin once, after its input", async () => {
  const hook = (toolUseID: string, at: number) => ({
    at,
    toolName: "Bash",
    toolUseID,
    permissionMode: "default",
  })
  const turn = await running(undefined, {
    messages: recorded,
    hooks: [hook(childCall, childAsks - 1), hook(ownCall, ownStarts)],
  })
  await turn.record.ended("turn-1")
  const told = turn.record
    .eventsOf("turn-1")
    .filter((e) => e.type === "tool.input" || e.type === "tool.start")
    .filter((e) => e.toolUseId === childCall || e.toolUseId === ownCall)
    .map((e) => [e.type, e.toolUseId])
  expect(told).toEqual([
    ["tool.input", childCall],
    ["tool.start", childCall],
    ["tool.input", ownCall],
    ["tool.start", ownCall],
  ])
})

// Bug: the questions go on after the command, for as long as its turn does.
test("a command that ended gets no more questions", async () => {
  let asked = 0
  const result = recorded.findIndex(
    (m, i) => i >= ownStarts && m.type === "user",
  )
  const turn = await running(
    async () => {
      asked += 1
      return { output: "line\n", truncated: false }
    },
    { messages: recorded, holdAt: result + 1 },
  )
  expect(asked).toBe(1)
  await turn.pass()
  expect(asked).toBe(1)
  expect(turn.timers()).toBe(0)
  turn.fake.release()
  await turn.record.ended("turn-1")
})

// Bug: a question that has no answer keeps the turn open after a Stop, or the
// runner asks for a command that is gone.
test("a stop ends the questions, also one with no answer", async () => {
  for (const answer of [
    () => new Promise(() => {}),
    async (id: string) => ({ output: `${id}\n`, truncated: false }),
  ]) {
    let asked = 0
    const turn = await running((id) => {
      asked += 1
      return answer(id)
    })
    const questions = asked
    expect(questions).toBeGreaterThan(0)
    await turn.driver.stop("turn-1")
    await turn.record.ended("turn-1")
    await turn.pass()
    expect(asked).toBe(questions)
    expect(turn.timers()).toBe(0)
  }
})

// Bug: a Claude Code with no such question breaks the turn, or its command gets
// an empty block.
test("a command with no answer keeps its plain row", async () => {
  for (const answer of [
    undefined,
    () => Promise.reject(new Error("Unsupported control request")),
    () => new Promise(() => {}),
    async () => null,
  ]) {
    const turn = await running(answer)
    await turn.pass()
    expect(turn.shown()).toEqual({})
    turn.fake.release()
    const outcome = await turn.record.ended("turn-1")
    expect(outcome.result.status).toBe("success")
    await turn.pass()
    expect(turn.timers()).toBe(0)
  }
})
