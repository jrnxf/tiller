// The latest event of a summary (thread protocol issue 10): the runner folds
// it from the log, and the app words it with the words of the step lines.
import { expect, test } from "bun:test"

import {
  summaryFactsOf,
  threadSummarySchema,
  toolArgument,
  type ApprovalEvent,
  type ApprovalUpdateEvent,
  type Entry,
  type JsonObject,
} from "../protocol"
import { latestLineOf as lineAt, type LatestLineInput } from "./latest-line"
import { initialThreadLog, type ThreadLog } from "./thread-log"
import { callVerb, threadStatus, threadTurns } from "./thread-turns"
import { bandLabelOf, latestEventOf } from "./threads/band"
import { gapSummary } from "./threads/summaries.fixtures"
import { toolNameOf } from "./tool-verbs"
import { callArgument } from "./turns"

import type { StreamStep } from "./run-stream"

/** The line with no limit in the summary, so the time changes nothing. */
const latestLineOf = (summary: LatestLineInput) => lineAt(summary, 0)

function call(toolName: string, input: JsonObject): Entry[] {
  return [
    {
      seq: 1,
      at: 1_000,
      turn: "turn-1",
      event: { type: "tool.input", step: 1, toolName, toolUseId: "t1", input },
    },
  ]
}

// Bug: the row named the first plain value of the input, and the tool in place
// of the verb: "Bash bun test" in the list, "Run bun test" in the thread.
test("a row and the step line of its thread name one call in two ways", () => {
  const calls: [string, JsonObject, string][] = [
    [
      "Bash",
      { description: "Run the tests", command: "cd app && bun test" },
      "Run bun test",
    ],
    ["Bash", { command: "ls src" }, "List ls src"],
    ["Read", { limit: 40, file_path: "src/login.ts" }, "Read src/login.ts"],
    ["Write", { content: "a", file_path: "src/a.ts" }, "Edit src/a.ts"],
    ["Grep", { path: "src", pattern: "login" }, "Search login"],
    [
      "Agent",
      { description: "Find the form", subagent_type: "Explore" },
      "Agent Explore Find the form",
    ],
    // Bug: a tool of the runner showed its name in code, "automations.remind".
    ["pr.open", { title: "Fix the login test" }, "Open PR Fix the login test"],
    [
      "mcp__weather__get_forecast",
      { city: "Oslo" },
      "Weather: get forecast Oslo",
    ],
  ]
  for (const [toolName, input, line] of calls) {
    const { latestEvent } = summaryFactsOf(call(toolName, input))
    expect(latestLineOf({ latestEvent })).toBe(line)
    // The run view of a thread holds the name of the definition.
    const step = {
      kind: "tool",
      toolName: toolNameOf(toolName),
      input,
    } as StreamStep
    expect(`${callVerb(step, null)} ${callArgument(step)}`).toBe(line)
  }

  // The acceptance check of the issue: a Bash call as `claude` writes it.
  const input = { command: "bun test login", description: "Run the tests" }
  const { latestEvent } = summaryFactsOf(call("Bash", input))
  expect(latestEvent).toEqual({
    kind: "tool",
    tool: "Bash",
    arg: toolArgument(input),
    does: "run",
  })
})

// Bug: the row picked the verb from the first line of the command, cut at 160
// characters, and the thread from the whole command: "Run" and "Edit".
test("a long command has another verb in its row than in its thread", () => {
  const pattern = `login${"|session".repeat(30)}`
  const folder = "/home/user/app"
  const start: Entry = {
    seq: 0,
    at: 0,
    event: {
      type: "thread.start",
      runner: "r",
      place: { repository: "example/app", folder },
      provider: "claude",
      model: "m",
      permissionMode: "default",
    },
  }
  const commands: [string, string][] = [
    [
      `python3 -c "\nfrom pathlib import Path\nPath('src/a.ts').write_text('a')\n"`,
      "Edit",
    ],
    // A script that writes outside the folder of the thread is a run.
    [`python3 -c "\nopen('/tmp/a.ts', 'w').write('a')\n"`, "Run"],
    [`grep -rE "${pattern}" src && bun test`, "Run"],
    [`cd ${folder} &&\nbun test login`, "Run"],
  ]
  for (const [command, verb] of commands) {
    const { latestEvent } = summaryFactsOf([
      start,
      ...call("Bash", { command }),
    ])
    const step = {
      kind: "tool",
      toolName: "Bash",
      input: { command },
    } as unknown as StreamStep
    expect(callVerb(step, folder)).toBe(verb)
    expect(latestLineOf({ latestEvent }).split(" ")[0]).toBe(verb)
  }
  const [, , , [split = ""] = []] = commands
  expect(latestLineOf(summaryFactsOf(call("Bash", { command: split })))).toBe(
    "Run bun test login",
  )
})

// The runner classifies each command at each load, and a pattern takes time in
// the square of the length: 64 KB of "open(" took 350ms before the bound.
// So this 1 MB would take more than a minute, and a loaded machine stays far
// under the limit.
test("a long command folds at once", () => {
  const command = `python3 -c "${"open(".repeat(200_000)}`
  const start = performance.now()
  summaryFactsOf(call("Bash", { command }))
  expect(performance.now() - start).toBeLessThan(2_000)
})

// Bug: the row said "Asks to run Bash bun run deploy" after the approval,
// while the command ran and until the text of the reply ended.
test("a row still asks for a call that has its answer", () => {
  const ask = (seq: number, id: string, command: string): Entry => ({
    seq,
    at: seq * 1_000,
    turn: "turn-1",
    event: {
      type: "approval",
      id,
      toolName: "Bash",
      toolUseId: id,
      input: { command },
    },
  })
  const answer = (
    seq: number,
    id: string,
    state: ApprovalUpdateEvent["state"] = "approved",
  ): Entry => ({
    seq,
    at: seq * 1_000,
    turn: "turn-1",
    event: { type: "approval.update", id, state, note: null },
  })
  const line = (...entries: Entry[]) => latestLineOf(summaryFactsOf(entries))
  const deploy = ask(1, "a", "bun run deploy")
  const push = ask(2, "b", "git push")
  expect(line(deploy)).toBe("Asks to run bun run deploy")
  expect(line(deploy, answer(3, "a"))).toBe("Run bun run deploy")
  // Two cards: the row asks for the one that still waits.
  expect(line(deploy, push, answer(3, "b"))).toBe("Asks to run bun run deploy")
  expect(line(deploy, push, answer(3, "a"))).toBe("Asks to run git push")

  // Bug: a denied call read as one that runs: "Delete rm -rf build".
  const remove = ask(1, "a", "rm -rf build")
  expect(line(remove, answer(2, "a"))).toBe("Delete rm -rf build")
  expect(line(remove, answer(2, "a", "denied"))).toBe(
    "Denied: delete rm -rf build",
  )
  expect(line(remove, answer(2, "a", "cancelled"))).toBe(
    "Closed before you answered: delete rm -rf build",
  )
  expect(line(deploy, push, answer(3, "b", "denied"))).toBe(
    "Asks to run bun run deploy",
  )
  // The thread names an answer by the words of the agent, so the row does too.
  const described = ask(1, "a", "rm -rf build")
  Object.assign((described.event as ApprovalEvent).input, {
    description: "Remove the old build",
  })
  expect(line(described, answer(2, "a", "denied"))).toBe(
    "Denied: remove the old build",
  )

  // Bug: the line of the answer kept the backticks of the words.
  Object.assign((described.event as ApprovalEvent).input, {
    description: "Remove `build`",
  })
  expect(line(described, answer(2, "a", "denied"))).toBe("Denied: remove build")
})

// Bug: Claude asked a question and then wanted a command. The owner denied the
// command, and the row said "Denied" while the question still waited.
test("the answer of a card hides a question that still waits", () => {
  const question: Entry = {
    seq: 1,
    at: 1_000,
    event: {
      type: "question",
      id: "q",
      step: 1,
      toolUseId: "t1",
      questions: [
        {
          question: "Which port?",
          header: "Port",
          options: [],
          multiSelect: false,
        },
      ],
      state: "pending",
    },
  }
  const asked: Entry = {
    seq: 2,
    at: 2_000,
    event: {
      type: "approval",
      id: "a",
      step: 2,
      toolName: "Bash",
      toolUseId: "t2",
      input: { command: "git push" },
      reason: null,
    },
  }
  const update = (type: string, id: string, state: string): Entry =>
    ({ seq: 3, at: 3_000, event: { type, id, state } }) as Entry
  const line = (...entries: Entry[]) => latestLineOf(summaryFactsOf(entries))
  const denied = update("approval.update", "a", "denied")
  const answered = update("question.update", "q", "answered")

  expect(line(question, asked, denied)).toBe(line(question))
  // A question with its answer waits no more.
  expect(line(question, answered, asked, denied)).toBe("Denied: run git push")
  // The other way around, the row goes to the command that still waits.
  expect(line(asked, question, answered)).toBe("Asks to run git push")
})

// Bug: a card of Codex with no command in its call named another value of the
// call in the row: the text that Codex wants to type, which can be a password,
// and the folder in place of the host.
test("a row shows the input of a running command, or a folder as a command", () => {
  const lines = (input: ApprovalEvent["input"]) => {
    const ask: Entry = {
      seq: 1,
      at: 1_000,
      turn: "turn-1",
      event: {
        type: "approval",
        id: "a",
        toolName: "Bash",
        toolUseId: "t1",
        input,
        // The question ends with no "?", so the row names the call.
        question: "Codex asks.",
      },
    }
    return [null, "denied", "approved"].map((state) => {
      const answer = {
        seq: 2,
        at: 2_000,
        turn: "turn-1",
        event: { type: "approval.update", id: "a", state, note: null },
      } as Entry
      const { latestEvent } = summaryFactsOf(
        state === null ? [ask] : [ask, answer],
      )
      expect(JSON.stringify(latestEvent)).not.toMatch(/hunter2|home/)
      return latestLineOf({ latestEvent })
    })
  }
  const cwd = "/home/user/app"
  expect(lines({ stdin: "hunter2\n", cwd })).toEqual([
    "Asks to send input to a running command",
    "Denied: send input to a running command",
    "Send input to a running command",
  ])
  expect(lines({ cwd, host: "example.com" })).toEqual([
    "Asks for network access to example.com",
    "Denied: network access to example.com",
    "Network access to example.com",
  ])
  expect(lines({ cwd })).toEqual([
    "Asks to run a command",
    "Denied: run a command",
    "Run a command",
  ])
})

// Bug: the agent made two calls at once. The first one waited on its card, and
// the row named the second one, "Read git log", so nobody saw what waits.
test("a second call hides the card that waits", () => {
  const ask: Entry = {
    seq: 1,
    at: 1_000,
    turn: "turn-1",
    event: {
      type: "approval",
      id: "a",
      toolName: "Bash",
      toolUseId: "t1",
      input: { command: "git push" },
    },
  }
  const [other] = call("Bash", { command: "git log" })
  if (other === undefined) throw new Error("No call.")
  const answer: Entry = {
    seq: 3,
    at: 3_000,
    turn: "turn-1",
    event: { type: "approval.update", id: "a", state: "approved", note: null },
  }
  const line = (...entries: Entry[]) => latestLineOf(summaryFactsOf(entries))
  expect(line(ask, other)).toBe("Asks to run git push")
  expect(line(ask, other, answer)).toBe("Run git push")
  // The turn goes on, and so does the row.
  expect(line(ask, other, answer, other)).toBe("Read git log")
})

// Bug: the runner put the whole first line on the summary, so one message
// made each summary of the list larger than its batch.
test("a long first line makes the summary larger than its batch", () => {
  // A pair of surrogates sits on the cut.
  const text = `${"a".repeat(158)}😀${"b".repeat(100_000)}\nsecond line`
  const { latestEvent } = summaryFactsOf([
    { seq: 1, at: 1_000, event: { type: "user.message", text } },
  ])
  expect(latestEvent).toEqual({ kind: "message", text: `${"a".repeat(158)}…` })
  expect(
    threadSummarySchema.safeParse(gapSummary({ latestEvent })).success,
  ).toBe(true)
})

// Bug: a newer runner sent a kind that this app does not know, and the row
// showed nothing in place of its title.
test("an unknown kind of latest event blanks the row", () => {
  const summary = threadSummarySchema.parse(
    gapSummary({
      title: "Fix the login test",
      latestEvent: { kind: "poll", options: ["a", "b"] },
    }),
  )
  // A copy of the summary keeps the kind (rule 7).
  expect(summary.latestEvent).toEqual({ kind: "poll", options: ["a", "b"] })
  expect(latestEventOf(summary, 0)).toEqual({
    text: "Fix the login test",
    isTitle: true,
  })
})

// Bug: the latest event of a done turn was its result, so the row read
// "Done 1h · Done" and lost the last reply of the agent.
test("a done turn shows the start of the last reply of the agent", () => {
  const turn = "turn-1"
  const end = (status: "success" | "error", subtype: string): Entry[] => [
    { seq: 1, at: 1_000, event: { type: "user.message", text: "Fix it" } },
    {
      seq: 2,
      at: 2_000,
      turn,
      event: { type: "step.end", step: 1, kind: "text", text: "Fixed.\nMore" },
    },
    {
      seq: 3,
      at: 3_000,
      turn,
      event: {
        type: "tool.input",
        step: 2,
        toolName: "Bash",
        toolUseId: "t1",
        input: { command: "bun test" },
      },
    },
    { seq: 4, at: 4_000, turn, event: { type: "result", status, subtype } },
  ]
  const line = (entries: Entry[]) => latestLineOf(summaryFactsOf(entries))
  expect(line(end("success", "success"))).toBe("Fixed.")
  // A turn that did not end well keeps the line of its end.
  expect(line(end("error", "error_during_execution"))).toBe("Failed")
})

// Bug: the row said "Failed" for a turn that the owner stopped, while its
// thread said "You stopped this turn.", and the full list said "Done" with a
// green check beside it.
test("a turn that the owner stopped reads as failed or as done", () => {
  const turn = "turn-1"
  const end: Entry = {
    seq: 2,
    at: 2_000,
    turn,
    event: {
      type: "result",
      status: "error",
      subtype: "error_during_execution",
    },
  }
  const stop: Entry = {
    seq: 1,
    at: 1_000,
    turn,
    event: { type: "run.cancel", from: "running", step: null, cause: "stop" },
  }
  const shown = (state: "idle" | "failed", ...entries: Entry[]) => {
    const { latestEvent, lastResult } = summaryFactsOf(entries)
    const row = gapSummary({ state, latestEvent, lastResult })
    return [bandLabelOf(row, 3_000).word, latestEventOf(row, 3_000).text]
  }
  expect(shown("idle", stop, end)).toEqual([
    "Stopped",
    "You stopped this turn.",
  ])
  expect(shown("failed", end)).toEqual(["Failed", "Failed"])
})

// Bug: a restart of the runner cut a turn while its card waited, and the list
// and the header of the thread said "Done", in the list with a green check.
test("a turn that a restart cut while a card waited reads as done", () => {
  const cut: Entry = {
    seq: 1,
    at: 1_000,
    turn: "turn-1",
    event: {
      type: "result",
      status: "error",
      subtype: "runner_restart_approval",
      terminalReason: "runner_restart",
    },
  }
  const { lastResult } = summaryFactsOf([cut])
  const row = gapSummary({ state: "idle", lastResult })
  expect(bandLabelOf(row, 3_000).word).toBe("Cut")
  const log = { ...initialThreadLog(), entries: [cut] as ThreadLog["entries"] }
  const turns = threadTurns({ log, now: 3_000 })
  expect(threadStatus(log, turns)).toEqual({ kind: "cut" })
})

// Bug: the owner sent a message with Send now while a turn worked or waited on
// a card. The end of the cut turn comes into the log after the message, so the
// row said "Failed" until the next turn wrote something.
test("the end of a cut turn replaces the message that cut it", () => {
  const at = (seq: number, turn: string, event: Entry["event"]): Entry => ({
    seq,
    at: seq * 1_000,
    turn,
    event,
  })
  const card = at(2, "turn-1", {
    type: "approval",
    id: "card-1",
    toolName: "Bash",
    toolUseId: "t1",
    input: { command: "bun run deploy" },
  })
  const cut = at(3, "turn-1", {
    type: "run.cancel",
    from: "running",
    step: null,
    cause: "send_now",
  })
  const message = at(4, "turn-2", {
    type: "user.message",
    text: "Check the port",
  })
  const end = at(6, "turn-1", {
    type: "result",
    status: "error",
    subtype: "error_during_execution",
  })
  const line = (...entries: Entry[]) => latestLineOf(summaryFactsOf(entries))
  const works = at(1, "turn-1", { type: "user.message", text: "Deploy" })
  expect(line(works, cut, message, end)).toBe("Check the port")
  const waits = [works, card, cut, message]
  const answered = at(5, "turn-1", {
    type: "approval.update",
    id: "card-1",
    state: "cancelled",
    note: null,
  })
  expect(line(...waits, answered)).toBe("Check the port")
  expect(line(...waits, answered, end)).toBe("Check the port")
})

// Bug: a turn cut with no result left its text, so the next turn that
// ended well with no text showed the reply of the turn before.
test("a done turn shows the reply of another turn", () => {
  const text = (seq: number, turn: string, said: string): Entry => ({
    seq,
    at: seq * 1_000,
    turn,
    event: { type: "step.end", step: 1, kind: "text", text: said },
  })
  const { latestEvent } = summaryFactsOf([
    { seq: 1, at: 1_000, event: { type: "user.message", text: "a" } },
    text(2, "turn-a", "Half done."),
    {
      seq: 3,
      at: 3_000,
      turn: "turn-a",
      event: { type: "run.cancel", from: "running", step: 1 },
    },
    { seq: 4, at: 4_000, event: { type: "user.message", text: "b" } },
    {
      seq: 5,
      at: 5_000,
      turn: "turn-b",
      event: { type: "result", status: "success", subtype: "success" },
    },
  ])
  expect(latestLineOf({ latestEvent })).toBe("Done")
})

/** The latest line of a thread whose last entry is one text step. */
function replyLine(text: string): string {
  const { latestEvent } = summaryFactsOf([
    {
      seq: 1,
      at: 1_000,
      turn: "turn-1",
      event: { type: "step.end", step: 1, kind: "text", text },
    },
  ])
  return latestLineOf({ latestEvent })
}

// Bug: a done row showed the raw markdown of the first line of the reply.
test("the latest line shows the markdown marks of a reply", () => {
  expect(replyLine("Fixed `login.ts` in **two** places")).toBe(
    "Fixed login.ts in two places",
  )
  expect(replyLine("## See [the PR](https://example.com/pr/1) ~~now~~")).toBe(
    "See the PR now",
  )
  expect(replyLine("***Both*** marks")).toBe("Both marks")
  // Brackets in the text of a link, and parentheses in its url.
  expect(replyLine("Read [a [b] c](https://example.com/(y)) first")).toBe(
    "Read a [b] c first",
  )
})

// Bug: every pair of underscores went, so "__init__.py changed" read
// "init.py changed" and "2 ** 3 = 8" lost its stars.
test("the latest line drops the marks of a name and of math", () => {
  expect(replyLine("__init__.py changed")).toBe("__init__.py changed")
  expect(replyLine("Updated __init__ and the tests")).toBe(
    "Updated __init__ and the tests",
  )
  expect(replyLine("Renamed `__main__` to `**kwargs`")).toBe(
    "Renamed __main__ to **kwargs",
  )
  expect(replyLine("2 ** 3 = 8")).toBe("2 ** 3 = 8")
  expect(replyLine("Ran snake_case_name")).toBe("Ran snake_case_name")
})

// Bug: the runner cut the first line before the app dropped its marks, so a
// cut link stayed as raw markdown.
test("a long link stays raw after the cut", () => {
  const url = `https://example.com/${"x".repeat(200)}`
  expect(replyLine(`See [the PR](${url}) now`)).toBe("See the PR now")
})

// Bug: a reply that opened with a code fence showed "ts", or nothing.
test("a done turn whose reply opens with code shows the language", () => {
  const { latestEvent } = summaryFactsOf([
    { seq: 1, at: 1_000, event: { type: "user.message", text: "Fix it" } },
    {
      seq: 2,
      at: 2_000,
      turn: "turn-1",
      event: {
        type: "step.end",
        step: 1,
        kind: "text",
        text: "```ts\nconst a = 1\n```",
      },
    },
    {
      seq: 3,
      at: 3_000,
      turn: "turn-1",
      event: { type: "result", status: "success", subtype: "success" },
    },
  ])
  expect(latestLineOf({ latestEvent })).toBe("Done")
})

// Bug: a message, a question or a reply that opened with a code fence showed
// "```ts" or "ts", not its words.
test("a text that opens with code shows the fence", () => {
  const code = "```ts\nconst a = 1\n```\n"
  expect(replyLine(`${code}That fixed it.`)).toBe("That fixed it.")
  expect(replyLine("~~~\n```\nstill code\n~~~\n\nAfter")).toBe("After")
  expect(replyLine("```npm i``` fails")).toBe("npm i fails")
  const { latestEvent: message } = summaryFactsOf([
    {
      seq: 1,
      at: 1_000,
      event: { type: "user.message", text: `${code}Why does this fail?` },
    },
  ])
  expect(latestLineOf({ latestEvent: message })).toBe("Why does this fail?")
  const { latestEvent: question } = summaryFactsOf([
    {
      seq: 1,
      at: 1_000,
      turn: "turn-1",
      event: {
        type: "question",
        id: "question-1",
        step: 1,
        toolUseId: "tool-1",
        questions: [
          {
            question: `${code}Keep this line?`,
            header: "Line",
            options: [],
            multiSelect: false,
          },
        ],
        state: "pending",
      },
    },
  ])
  expect(latestLineOf({ latestEvent: question })).toBe("Keep this line?")
})

// Bug: the marks of one long line took seconds to drop, on each entry and at
// each load of the runner (64 KB of "~~a " took 1.8s).
test("a long line of marks folds at once", () => {
  const start = performance.now()
  for (const mark of [" __a", "**a ", "***a ", "~~a "]) {
    replyLine(mark.repeat(16_000))
  }
  expect(performance.now() - start).toBeLessThan(2_000)
})
