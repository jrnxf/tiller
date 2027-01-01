// Each test name is the bug that it guards, as docs/testing.md asks. The
// names come from the thread view issue (thread screens, issue 01).
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  isStored,
  runnerLineId,
  summaryFactsOf,
  type Entry,
  type SessionState,
} from "../protocol"
import { createEventMapper } from "../server"
import { initialThreadLog, reduceThreadLog, type ThreadLog } from "./thread-log"
import {
  createThreadTurnsCache,
  summaryStatus,
  threadStatus,
  answersRowAbove,
  runningTurnOf,
  threadTurns,
  threadTitle,
} from "./thread-turns"

import type { SDKMessage as SdkMessage } from "@anthropic-ai/claude-agent-sdk"

type Body = { type: string } & Record<string, unknown>

/** One entry frame as the runner sends it: seq, loggedAt and turnId. */
type Line = { turn: string | null; at: number; body: Body }

const s = 1000

function entry(body: Body, seq: number, at: number, turn: string | null): Body {
  return {
    ...body,
    seq,
    loggedAt: at,
    ...(turn === null ? {} : { turnId: turn }),
  }
}

function play(lines: Line[]): ThreadLog {
  return lines.reduce(
    (log, { turn, at, body }, index) =>
      reduceThreadLog(log, {
        type: "frame",
        frame: {
          type: "event",
          cursor: `log:${index + 1}`,
          event: entry(body, index + 1, at, turn),
        },
      }),
    initialThreadLog(),
  )
}

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

function message(text: string, extra: Record<string, unknown> = {}): Body {
  return { type: "user.message", text, ...extra }
}

function runStart(resumed = false): Body {
  return {
    type: "run.start",
    model: "claude-sonnet-5-5",
    tools: [],
    sessionId: "session-1",
    resumed,
  }
}

function result(status: "success" | "error" | "deferred"): Body {
  return {
    type: "result",
    status,
    subtype: status === "error" ? "error_during_execution" : "success",
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: tokens,
    text: null,
    structuredOutput: null,
    errors: [],
  }
}

/** A Bash call: its start, its input and, with `end`, its result. */
function bash(
  turn: string,
  step: number,
  command: string,
  from: number,
  end?: number,
): Line[] {
  const toolUseId = `tool-${step}`
  const lines: Line[] = [
    {
      turn,
      at: from,
      body: {
        type: "step.start",
        step,
        kind: "tool",
        toolName: "Bash",
        toolUseId,
      },
    },
    {
      turn,
      at: from,
      body: {
        type: "tool.input",
        step,
        toolUseId,
        toolName: "Bash",
        input: { command },
      },
    },
  ]
  if (end === undefined) return lines
  return [
    ...lines,
    {
      turn,
      at: end,
      body: {
        type: "tool.result",
        step,
        toolUseId,
        output: "ok",
        isError: false,
      },
    },
    {
      turn,
      at: end,
      body: {
        type: "step.end",
        step,
        kind: "tool",
        status: "done",
        durationMs: end - from,
      },
    },
  ]
}

/** A text step, whole. */
function say(turn: string, step: number, text: string, at: number): Line[] {
  return [
    { turn, at, body: { type: "step.start", step, kind: "text" } },
    {
      turn,
      at: at + s,
      body: {
        type: "step.end",
        step,
        kind: "text",
        status: "done",
        durationMs: s,
        text,
      },
    },
  ]
}

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16)

describe("threadTurns", () => {
  test("the fold counts the time the turn waited for the owner", () => {
    // The call waits 60s for an approval of the owner: from 10s to 70s.
    const log = play([
      { turn: "a", at: 0, body: message("Deploy it") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun run deploy", 5 * s, 75 * s),
      {
        turn: "a",
        at: 10 * s,
        body: {
          type: "approval",
          id: "ap-1",
          step: 1,
          toolName: "Bash",
          state: "pending",
        },
      },
      {
        turn: "a",
        at: 70 * s,
        body: {
          type: "approval.update",
          id: "ap-1",
          state: "approved",
          note: null,
        },
      },
      ...say("a", 2, "Deployed.", 76 * s),
      { turn: "a", at: 80 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 90 * s, clock })
    expect(turn?.fold).toEqual({
      workMs: 20 * s,
      steps: 1,
      children: 0,
      live: false,
    })
    // The row of the call leaves the wait out too: 70s less 60s.
    expect(turn?.steps[0]?.ms).toBe(10 * s)
  })

  // Bugs: a restart cut a turn while a background subagent worked, and the
  // turn ended at the last step of the main agent: "Worked for 1s" after 8s.
  // Then it ended at the restart: a runner that was off for a night gave
  // "Worked for 10h".
  test("the time of a cut turn counts its subagent and not the time the runner was off", () => {
    const night = 10 * 3600 * s
    const log = play([
      { turn: "a", at: 0, body: message("Count the orders") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "ls orders", 0, 1 * s),
      {
        turn: "a",
        at: 1 * s,
        body: { type: "background.agents", count: 1, ids: ["tool-1"] },
      },
      ...say("a", 2, "The subagent works.", 1 * s),
      ...bash("a", 3, "wc -l orders", 8 * s).map((line) => ({
        ...line,
        body: { ...line.body, parentToolUseId: "tool-1" },
      })),
      // The runner writes these at its next start.
      { turn: "a", at: night, body: { type: "steer.drop", id: "s1" } },
      {
        turn: "a",
        at: night,
        body: { ...result("error"), terminalReason: "runner_restart" },
      },
    ])
    const [turn] = threadTurns({ log, now: night + 90 * s, clock })
    expect(turn?.fold?.workMs).toBe(8 * s)
    expect(turn?.endedAt).toBe(8 * s)
  })

  // Bug: a normal restart during a silent command of 5m gave "Worked for 1s".
  test("the time of a cut turn goes on to the time of a normal stop", () => {
    const night = 10 * 3600 * s
    const log = play([
      { turn: "a", at: 0, body: message("Build it") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "make", 1 * s),
      {
        turn: "a",
        at: night,
        body: {
          ...result("error"),
          terminalReason: "runner_restart",
          stoppedAt: 300 * s,
        },
      },
    ])
    const [turn] = threadTurns({ log, now: night + 90 * s, clock })
    expect(turn?.fold?.workMs).toBe(300 * s)
    expect(turn?.endedAt).toBe(300 * s)
  })

  test("a running turn shows a live fold, its text in view and the call that runs", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Run the tests") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "I will run the tests.", 1 * s),
      ...bash("a", 2, "bun test split-timer", 4 * s),
    ])
    const [turn] = threadTurns({ log, now: 12 * s, clock })
    expect(turn?.running).toBe(true)
    // The fold line is in place from the start, so the end moves nothing.
    expect(turn?.fold).toMatchObject({ live: true, steps: 1 })
    expect(turn?.notes).toEqual([{ step: 1, text: "I will run the tests." }])
    expect(turn?.answer).toBeNull()
    // Bug: the live row showed the time of the turn, so each step said 12s.
    expect(turn?.liveStep).toMatchObject({
      verb: "Run",
      argument: "bun test split-timer",
      ms: 8 * s,
    })
  })

  test("a turn of text alone says Working from the send, and has no fold once its text comes", () => {
    // Bugs: a reply to "hi" showed "Worked for 3s" with nothing under it,
    // and a turn showed no live mark at all until its first step.
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("hi") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "Hi! What can I help you with?", 2 * s),
    ]
    const [starts] = threadTurns({
      log: play(lines.slice(0, 2)),
      now: s,
      clock,
    })
    expect(starts?.running).toBe(true)
    expect(starts?.fold).toMatchObject({ live: true, steps: 0 })
    // The text step starts before its first word comes: the line stays.
    const opens = play([...lines.slice(0, 2), ...lines.slice(2, 3)])
    expect(
      threadTurns({ log: opens, now: 2 * s, clock })[0]?.fold,
    ).toMatchObject({ live: true })
    const [runs] = threadTurns({ log: play(lines), now: 3 * s, clock })
    expect(runs?.running).toBe(true)
    expect(runs?.fold).toBeNull()
    const ended = play([
      ...lines,
      { turn: "a", at: 3 * s, body: result("success") },
    ])
    const [done] = threadTurns({ log: ended, now: 4 * s, clock })
    expect(done?.running).toBe(false)
    expect(done?.answer?.lead).toBe("Hi! What can I help you with?")
    expect(done?.fold).toBeNull()
  })

  test("a running turn streams its reply with no live row", () => {
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("Which is least loved?") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 1 * s,
        body: { type: "step.start", step: 1, kind: "text" },
      },
    ]
    const log = reduceThreadLog(play(lines), {
      type: "frame",
      frame: {
        type: "delta",
        kind: "text",
        step: 1,
        text: "It depends.\n\nOn the",
      },
    })
    const [streaming] = threadTurns({ log, now: 5 * s, clock })
    expect(streaming?.answer).toEqual({
      lead: "It depends.",
      body: "On the",
      streaming: true,
    })
    // The text shows the work, so it takes the place of the row.
    expect(streaming?.liveStep).toBeNull()
    expect(streaming?.liveText).toBe(true)
    expect(streaming?.steps).toEqual([])

    // A call after the text keeps the text in view, above the call.
    const [called] = threadTurns({
      log: play([
        ...lines,
        {
          turn: "a",
          at: 3 * s,
          body: {
            type: "step.end",
            step: 1,
            kind: "text",
            status: "done",
            durationMs: 2 * s,
            text: "It depends.\n\nOn the measure.",
          },
        },
        ...bash("a", 2, "bun test", 4 * s),
      ]),
      now: 6 * s,
      clock,
    })
    expect(called?.answer).toBeNull()
    expect(called?.notes).toEqual([
      { step: 1, text: "It depends.\n\nOn the measure." },
    ])
    expect(called?.liveStep?.verb).toBe("Run")
  })

  test("a steer in an open fold stands above the step that ran before it", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Fix the parser") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "I run the tests.", s),
      ...bash("a", 2, "bun run test", 3 * s, 4 * s),
      {
        turn: "a",
        at: 5 * s,
        body: { type: "steer", id: "st-1", text: "Also check the lexer" },
      },
      { turn: "a", at: 6 * s, body: { type: "steer.read", id: "st-1" } },
      ...bash("a", 3, "cat lexer.ts", 7 * s, 8 * s),
      ...say("a", 4, "Done.", 9 * s),
      { turn: "a", at: 11 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 12 * s, clock })
    // The closed view places it after text 1, the open fold after call 2.
    expect(turn?.steers).toMatchObject([{ after: 1, afterStep: 2 }])
  })

  test("a clear sent into a turn stands between its message and the next one", () => {
    const steer = (id: string, text: string, at: number): Line[] => [
      { turn: "a", at, body: { type: "steer", id, text } },
    ]
    const log = play([
      { turn: "a", at: 0, body: message("Fix the parser") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "Fixed.", s),
      ...steer("st-1", "/clear", 2 * s),
      ...steer("st-2", "What did we do?", 3 * s),
      { turn: "a", at: 4 * s, body: { type: "steer.read", id: "st-1" } },
      { turn: "a", at: 5 * s, body: { type: "context.clear" } },
      { turn: "a", at: 6 * s, body: { type: "steer.read", id: "st-2" } },
      ...say("a", 2, "I do not know.", 7 * s),
      { turn: "a", at: 9 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 10 * s, clock })
    const [clear] = turn?.clears ?? []
    expect(clear).toMatchObject({ at: 5 * s, after: 1, afterStep: 1 })
    const [first, second] = turn?.steers.map((steer) => steer.place) ?? []
    expect(first).toBeLessThan(clear?.place ?? 0)
    expect(second).toBeGreaterThan(clear?.place ?? 0)
  })

  test("the live row shows the command that runs, not the one that waits", () => {
    // Bug: Claude Code runs the commands of one message in turn, and the row
    // named the last one, which had not started, with the time of its wait.
    const starts = (step: number, at: number): Line => ({
      turn: "a",
      at,
      body: { type: "tool.start", step, toolUseId: `tool-${step}` },
    })
    const [open, ends] = [
      bash("a", 1, "bun run build", 2 * s),
      bash("a", 1, "bun run build", 2 * s, 20 * s).slice(2),
    ]
    const both: Line[] = [
      { turn: "a", at: 0, body: message("Build and test it.") },
      { turn: "a", at: 0, body: runStart() },
      ...open,
      ...bash("a", 2, "bun test", 2 * s),
      starts(1, 2 * s),
    ]
    const row = (lines: Line[], now: number) =>
      threadTurns({ log: play(lines), now, clock })[0]?.liveStep
    expect(row(both, 12 * s)).toMatchObject({
      argument: "bun run build",
      ms: 10 * s,
    })
    expect(row([...both, ...ends, starts(2, 20 * s)], 25 * s)).toMatchObject({
      argument: "bun test",
      ms: 5 * s,
    })
    // Two that run at once: the newest.
    expect(row([...both, starts(2, 3 * s)], 12 * s)).toMatchObject({
      argument: "bun test",
    })
  })

  // The owner's bug: "Denied" stood over the text that came before the card.
  test("an answered card stands after the text that came before it", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Deploy it") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "I start with the deploy.", s),
      ...bash("a", 2, "bun run deploy", 2 * s, 5 * s).slice(0, 2),
      {
        turn: "a",
        at: 2 * s,
        body: {
          type: "approval",
          id: "approval-1",
          step: 2,
          toolUseId: "tool-2",
          toolName: "Bash",
          input: { command: "bun run deploy" },
          question: "Run the deploy?",
          reason: null,
          fields: [],
          body: null,
          calls: 1,
        },
      },
      {
        turn: null,
        at: 4 * s,
        body: { type: "approval.update", id: "approval-1", state: "denied" },
      },
      ...say("a", 3, "I leave the deploy for later.", 6 * s),
      { turn: "a", at: 9 * s, body: result("success") },
    ])
    expect(threadTurns({ log, now: 10 * s, clock })[0]?.answers).toMatchObject([
      { row: { kind: "denied" }, after: 1, afterStep: 2 },
    ])
  })

  test("the live row says Thinking only while a thinking step streams", () => {
    // The owner's bug: "Thinking" showed from Send and in each gap, then
    // went away when a word or a call came, so it showed only to go away.
    const start: Line[] = [
      { turn: "a", at: 0, body: message("Which is least loved?") },
      { turn: "a", at: 0, body: runStart() },
    ]
    // No step yet: no row.
    const [fresh] = threadTurns({ log: play(start), now: 1 * s, clock })
    expect(fresh?.liveStep).toBeNull()
    expect(fresh?.liveText).toBe(false)
    // A thinking step streams: Thinking.
    const thinks: Line[] = [
      ...start,
      {
        turn: "a",
        at: 1 * s,
        body: { type: "step.start", step: 1, kind: "thinking" },
      },
    ]
    const [thinking] = threadTurns({ log: play(thinks), now: 2 * s, clock })
    expect(thinking?.liveStep?.verb).toBe("Thinking")
    // The thought ends and a text opens with no word yet: no row, and the
    // text has not taken its place yet.
    const opened: Line[] = [
      ...thinks,
      {
        turn: "a",
        at: 3 * s,
        body: {
          type: "step.end",
          step: 1,
          kind: "thinking",
          status: "done",
          durationMs: 2 * s,
        },
      },
      {
        turn: "a",
        at: 3 * s,
        body: { type: "step.start", step: 2, kind: "text" },
      },
    ]
    const [empty] = threadTurns({ log: play(opened), now: 3 * s, clock })
    expect(empty?.liveStep).toBeNull()
    expect(empty?.liveText).toBe(false)
    // After the text ends, no Thinking fills the gap.
    const ended = play([
      ...opened,
      {
        turn: "a",
        at: 4 * s,
        body: {
          type: "step.end",
          step: 2,
          kind: "text",
          status: "done",
          durationMs: 1 * s,
          text: "Let me look.",
        },
      },
    ])
    const [gap] = threadTurns({ log: ended, now: 9 * s, clock })
    expect(gap?.liveStep).toBeNull()
    expect(gap?.liveText).toBe(false)
  })

  test("a call shows no word until its input comes, never a bare verb", () => {
    // A real Claude call opens its step before its input, and the model
    // writes the input for 444ms to 6.9s. The verb and the argument come
    // from the input, so the row said a bare "Run" in that time.
    const [open, input] = bash("a", 1, "bun test", 1 * s)
    if (open === undefined || input === undefined) throw new Error("no call")
    const start: Line[] = [
      { turn: "a", at: 0, body: message("Run the tests") },
      { turn: "a", at: 0, body: runStart() },
      open,
    ]
    const [bare] = threadTurns({ log: play(start), now: 3 * s, clock })
    expect(bare?.liveStep).toBeNull()
    expect(bare?.liveText).toBe(false)
    // The row counts the reveal of the call from here, so a call that ends
    // soon after its input still shows.
    expect(bare?.liveOpening).toBe("step:1")
    const [full] = threadTurns({
      log: play([...start, { ...input, at: 1 * s + 250 }]),
      now: 1 * s + 300,
      clock,
    })
    expect(full?.liveStep?.key).toBe("step:1")
    expect(full?.liveStep?.argument).toContain("bun test")
  })

  test("a call that runs keeps the row while a newer call writes its input", () => {
    // Two calls in parallel: the newest call took the row with no input, so
    // "Thinking" took the place of the call that ran, for 1.1s.
    const [first, second] = [
      bash("a", 1, "bun test long", 0),
      bash("a", 2, "bun lint", 2 * s),
    ]
    const [open] = second
    if (open === undefined) throw new Error("no call")
    const [turn] = threadTurns({
      log: play([
        { turn: "a", at: 0, body: message("Run the checks") },
        { turn: "a", at: 0, body: runStart() },
        ...first,
        open,
      ]),
      now: 2 * s + 500,
      clock,
    })
    expect(turn?.liveStep?.key).toBe("step:1")
    expect(turn?.liveStep?.argument).toContain("bun test long")
    expect(turn?.liveOpening).toBe("step:2")
  })

  test("a waiting question shows once: no live row repeats the card", () => {
    // The shape of a real Claude turn (runner, Haiku): a text step, the
    // AskUserQuestion call, then the question event that opens the card.
    const ask = "Which color do you like for the README heading?"
    const questions = [
      {
        question: ask,
        header: "Heading color",
        options: [
          { label: "Red", description: "Use red for the README heading." },
          { label: "Blue", description: "Use blue for the README heading." },
        ],
        multiSelect: false,
      },
    ]
    const call = { step: 2, toolName: "AskUserQuestion", toolUseId: "tool-2" }
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("Ask me the heading color") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "I'll ask you which color you prefer.", 1 * s),
      {
        turn: "a",
        at: 3 * s,
        body: { type: "step.start", kind: "tool", ...call },
      },
      {
        turn: "a",
        at: 3 * s,
        body: { type: "tool.input", ...call, input: { questions } },
      },
      {
        turn: "a",
        at: 3 * s,
        body: {
          type: "question",
          id: "question-1",
          step: 2,
          toolUseId: "tool-2",
          questions,
          state: "pending",
        },
      },
    ]
    const [waiting] = threadTurns({ log: play(lines), now: 20 * s, clock })
    expect(waiting?.running).toBe(true)
    expect(waiting?.waiting).toBe(true)
    expect(waiting?.liveStep).toBeNull()
    // The text before the call reads as the answer, as the card mock draws it.
    expect(waiting?.answer?.lead).toBe("I'll ask you which color you prefer.")
    expect(waiting?.steps.map((step) => step.argument)).not.toContain(ask)

    // An agent that writes the question as text before the call: the card
    // shows it, so the text stays in the fold.
    const said = play(
      lines.map((line) =>
        line.body.type === "step.end" && line.body.kind === "text"
          ? {
              ...line,
              body: { ...line.body, text: `One question: **${ask}**` },
            }
          : line,
      ),
    )
    const [repeated] = threadTurns({ log: said, now: 20 * s, clock })
    expect(repeated?.answer).toBeNull()
    expect(repeated?.fold).toMatchObject({ steps: 1 })

    // A long text that ends with the question is more than the question:
    // it shows. A question under 12 characters hides no text.
    const withText = (text: string, ask: string) =>
      play(
        lines.map((line) => {
          if (line.body.type === "step.end" && line.body.kind === "text") {
            return { ...line, body: { ...line.body, text } }
          }
          if (
            line.body.type === "question" ||
            line.body.type === "tool.input"
          ) {
            const asked = questions.map((q) => ({ ...q, question: ask }))
            return line.body.type === "question"
              ? { ...line, body: { ...line.body, questions: asked } }
              : { ...line, body: { ...line.body, input: { questions: asked } } }
          }
          return line
        }),
      )
    const preamble = `I read the README and the theme file. Both use a gray heading today, and the brand guide names two colors. ${ask}`
    const [long] = threadTurns({
      log: withText(preamble, ask),
      now: 20 * s,
      clock,
    })
    expect(long?.answer?.lead).toBe(preamble)
    const [short] = threadTurns({
      log: withText("I'll ask you which color you prefer.", "A"),
      now: 20 * s,
      clock,
    })
    expect(short?.answer?.lead).toBe("I'll ask you which color you prefer.")

    // Answered, the call runs on: the live row does not name the question.
    const answered = play([
      ...lines,
      {
        turn: null,
        at: 9 * s,
        body: {
          type: "question.update",
          id: "question-1",
          state: "answered",
          answers: [{ labels: ["Red"] }],
        },
      },
    ])
    const [running] = threadTurns({ log: answered, now: 10 * s, clock })
    expect(running?.waiting).toBe(false)
    expect(running?.liveStep?.argument ?? "").not.toBe(ask)
    expect(running?.steps.map((step) => step.argument)).not.toContain(ask)
  })

  test("the answer lead is the first paragraph of a step, not of the answer", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Fix the timer") },
      { turn: "a", at: 0, body: runStart() },
      ...say(
        "a",
        1,
        "I will read the timer first.\n\nThen I will fix it.",
        1 * s,
      ),
      ...bash("a", 2, "bun test", 3 * s, 5 * s),
      ...say(
        "a",
        3,
        "The timer is fixed.\n\nIt now stops at zero.\nThe test passes.",
        6 * s,
      ),
      { turn: "a", at: 8 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 9 * s, clock })
    expect(turn?.answer).toEqual({
      lead: "The timer is fixed.",
      body: "It now stops at zero.\nThe test passes.",
      streaming: false,
    })
    // The fold holds the calls. The text before the answer stays in view.
    expect(turn?.steps.map((step) => step.verb)).toEqual(["Run"])
    expect(turn?.notes.map((note) => note.text)).toEqual([
      "I will read the timer first.\n\nThen I will fix it.",
    ])
  })

  test("a resumed turn splits into two turns", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Open a PR") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "git push", 1 * s, 2 * s),
      { turn: "a", at: 3 * s, body: result("deferred") },
      { turn: "a", at: 30 * s, body: runStart(true) },
      ...say("a", 2, "The PR is open.", 31 * s),
      { turn: "a", at: 33 * s, body: result("success") },
    ])
    const turns = threadTurns({ log, now: 40 * s, clock })
    expect(turns).toHaveLength(1)
    expect(turns[0]?.messages.map((m) => m.text)).toEqual(["Open a PR"])
    expect(turns[0]?.answer?.lead).toBe("The PR is open.")
  })

  test("send now puts the next message in the old turn", () => {
    // "Send now" cuts turn a: the runner writes the message of turn b, then
    // the end of turn a.
    const log = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun test", 1 * s),
      {
        turn: "a",
        at: 5 * s,
        body: { type: "run.cancel", from: "running", step: 1 },
      },
      { turn: "b", at: 5 * s, body: message("Stop, fix the test first") },
      { turn: "a", at: 6 * s, body: result("error") },
      { turn: "b", at: 6 * s, body: runStart() },
      ...say("b", 2, "The test is fixed.", 7 * s),
      { turn: "b", at: 9 * s, body: result("success") },
    ])
    const turns = threadTurns({ log, now: 10 * s, clock })
    expect(turns.map((t) => t.id)).toEqual(["a", "b"])
    expect(turns.map((t) => t.messages.map((m) => m.text))).toEqual([
      ["Refactor the timer"],
      ["Stop, fix the test first"],
    ])
    expect(turns.map((t) => t.running)).toEqual([false, false])
    expect(turns[0]?.answer).toBeNull()
    expect(turns[1]?.answer?.lead).toBe("The test is fixed.")
  })

  test("send now shows you stopped this turn", () => {
    const interrupted = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 5 * s,
        body: { type: "run.cancel", from: "running", step: null },
      },
      { turn: "b", at: 5 * s, body: message("Fix the test first") },
      { turn: "a", at: 6 * s, body: result("error") },
    ])
    expect(
      threadTurns({ log: interrupted, now: 7 * s, clock })[0]?.lines,
    ).toEqual([])
    // A plain stop, or a stop that a queued draft follows, shows the line.
    const stopped = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 5 * s,
        body: { type: "run.cancel", from: "running", step: null },
      },
      {
        turn: "b",
        at: 5 * s,
        body: message("Then the docs", { queuedId: "q-1" }),
      },
    ])
    expect(threadTurns({ log: stopped, now: 7 * s, clock })[0]?.lines).toEqual([
      { kind: "stopped", text: "You stopped this turn.", at: 5 * s },
    ])
  })

  test("the cause of a cancel decides the stop line", () => {
    const cancel = (cause: string) => ({
      turn: "a",
      at: 5 * s,
      body: { type: "run.cancel", from: "running", step: null, cause },
    })
    // The runner stopped the turn, then refused or failed to start the
    // message, so no `user.message` follows the stop.
    const refused = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      cancel("send_now"),
      { turn: "a", at: 6 * s, body: result("error") },
    ])
    expect(threadTurns({ log: refused, now: 7 * s, clock })[0]?.lines).toEqual(
      [],
    )
    // A stop shows the line, also when a new message starts right after it.
    const stopped = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      cancel("stop"),
      { turn: "b", at: 5 * s, body: message("Fix the test first") },
      { turn: "a", at: 6 * s, body: result("error") },
    ])
    expect(threadTurns({ log: stopped, now: 7 * s, clock })[0]?.lines).toEqual([
      { kind: "stopped", text: "You stopped this turn.", at: 5 * s },
    ])
    // A cause that this reader does not know keeps the rule of the next entry.
    const newer = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      cancel("timeout"),
      { turn: "a", at: 6 * s, body: result("error") },
    ])
    expect(threadTurns({ log: newer, now: 7 * s, clock })[0]?.lines).toEqual([
      { kind: "stopped", text: "You stopped this turn.", at: 5 * s },
    ])
  })

  test("a closed card leaves the line that its answer names", () => {
    const answered = (state: string) =>
      play([
        { turn: "a", at: 0, body: message("Open the pull request") },
        { turn: "a", at: 0, body: runStart() },
        {
          turn: "a",
          at: 1 * s,
          body: {
            type: "approval",
            id: "approval-1",
            step: 1,
            toolName: "pr.open",
            question: "Open a pull request?",
            effect: "",
            fields: [],
            state: "pending",
          },
        },
        // The update of an answer can come with no turn.
        {
          turn: null,
          at: 2 * s,
          body: { type: "approval.update", id: "approval-1", state },
        },
      ])
    const line = (state: string) =>
      threadTurns({ log: answered(state), now: 3 * s, clock })[0]?.answers.map(
        ({ row }) => row,
      )
    expect(line("approved")).toEqual([
      { kind: "approved", text: "Approved: open a pull request", at: 2 * s },
    ])
    expect(line("not_used")).toMatchObject([
      {
        kind: "approved",
        text: "Approved: open a pull request",
        detail: { foot: "The agent did not use it" },
      },
    ])
    expect(line("denied")).toMatchObject([
      { kind: "denied", text: "Denied: open a pull request" },
    ])
    expect(line("cancelled")).toMatchObject([
      {
        kind: "unanswered",
        text: "Closed before you answered: open a pull request",
      },
    ])
  })

  // Bug: the runner denies a request with no card, and the owner sees nothing.
  test("a request that the runner denied by itself leaves a line", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Test it") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "approval.refused",
          title: "Run tests",
          reason: "The agent sent no details",
        },
      },
    ])
    expect(threadTurns({ log, now: 3 * s, clock })[0]?.answers).toMatchObject([
      {
        row: {
          kind: "denied",
          text: "Denied: Run tests · The agent sent no details",
          at: 1 * s,
        },
      },
    ])
  })

  // Bug: a line of the runner, such as "Codex takes no note with an answer.",
  // was a step named "Codex" in the closed fold, two clicks away.
  test("a line that the runner wrote stands in view, and is no step", () => {
    const toolUseId = runnerLineId("a", "stop", 1)
    const text =
      "What an earlier turn left running in the background ended too."
    const line: Body[] = [
      {
        type: "step.start",
        step: 2,
        kind: "tool",
        toolName: "Codex",
        toolUseId,
      },
      { type: "tool.input", step: 2, toolName: "Codex", toolUseId, input: {} },
      { type: "tool.result", step: 2, toolUseId, isError: true, output: text },
      {
        type: "step.end",
        step: 2,
        kind: "tool",
        status: "error",
        durationMs: 0,
      },
    ]
    const log = play([
      { turn: "a", at: 0, body: message("Test it") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "All is well.", 1 * s),
      ...line.map((body) => ({ turn: "a", at: 2 * s, body })),
    ])
    const [turn] = threadTurns({ log, now: 3 * s, clock })
    expect(turn?.answers).toMatchObject([
      { after: 1, row: { kind: "runnerLine", text, at: 2 * s } },
    ])
    expect(turn?.steps).toEqual([])
    expect(turn?.answer?.lead).toBe("All is well.")
  })

  // A trust rule: the line names an option only when the approval offers it
  // and its kind fits the state, so a stray or forged id reads as a plain
  // answer, never as a lasting grant.
  test("an answer names only a lasting option that the approval offers", () => {
    const answered = (state: string, option: string | null) =>
      play([
        { turn: "a", at: 0, body: message("Run the migration") },
        { turn: "a", at: 0, body: runStart() },
        {
          turn: "a",
          at: 1 * s,
          body: {
            type: "approval",
            id: "approval-1",
            step: 1,
            toolName: "Bash",
            question: "Run bun run migrate?",
            effect: "",
            fields: [],
            state: "pending",
            options: [
              { id: "once", label: "Allow", kind: "allow_once" },
              {
                id: "session",
                label: "Allow for this session",
                kind: "allow_always",
              },
              { id: "never", label: "Reject always", kind: "reject_always" },
            ],
          },
        },
        {
          turn: null,
          at: 2 * s,
          body: { type: "approval.update", id: "approval-1", state, option },
        },
      ])
    const text = (state: string, option: string | null) =>
      threadTurns({ log: answered(state, option), now: 3 * s, clock })[0]
        ?.answers[0]?.row
    const cases: [string, string | null, string][] = [
      [
        "approved",
        "session",
        "Approved with “Allow for this session”: run bun run migrate",
      ],
      ["denied", "never", "Denied with “Reject always”: run bun run migrate"],
      // A once-option reads as a plain answer.
      ["approved", "once", "Approved: run bun run migrate"],
      // A kind that does not fit the state.
      ["denied", "session", "Denied: run bun run migrate"],
      ["approved", "never", "Approved: run bun run migrate"],
      // An id that the approval does not offer, and no id.
      ["approved", "gone", "Approved: run bun run migrate"],
      ["approved", null, "Approved: run bun run migrate"],
    ]
    for (const [state, option, expected] of cases) {
      expect({ state, option, text: text(state, option) }).toMatchObject({
        text: { text: expected },
      })
    }
  })

  // Bug: the call of a sub-agent of Codex has no step in the thread, so its
  // answer said only the name of the tool: "Approved: bash".
  test("the answer to a sub-agent names no call", () => {
    const text = (
      toolName: string,
      input: Record<string, unknown>,
      state = "approved",
    ) => {
      const [turn] = threadTurns({
        log: play([
          { turn: "a", at: 0, body: message("Give it to an agent") },
          { turn: "a", at: 0, body: runStart() },
          {
            turn: "a",
            at: 1 * s,
            body: {
              type: "approval",
              id: "approval-1",
              step: null,
              toolName,
              toolUseId: "item-1",
              input,
              question: "Codex sub-agent check_tests wants to go on",
              effect: "",
              fields: [],
              state: "pending",
            },
          },
          {
            turn: null,
            at: 2 * s,
            body: { type: "approval.update", id: "approval-1", state },
          },
        ]),
        now: 3 * s,
        clock,
      })
      return turn?.answers[0]?.row
    }
    const push = { command: "git push origin main", cwd: "/home/user/app" }
    const cases: [string, Record<string, unknown>, string][] = [
      ["Bash", push, "run git push origin main"],
      ["Edit", { file_path: "/etc/hosts", changes: [] }, "edit /etc/hosts"],
      [
        "MultiEdit",
        { changes: [{ path: "a.ts" }, { path: "b.ts" }] },
        "edit a.ts and 1 more",
      ],
      ["mcp__mail__send", { to: "a@example.com" }, "Mail: send a@example.com"],
      [
        "request_permissions",
        { network: { enabled: true } },
        "more permissions",
      ],
      // The folder is no command.
      [
        "Bash",
        { cwd: "/home/user/app", host: "example.com" },
        "network access to example.com",
      ],
    ]
    for (const [tool, input, words] of cases) {
      expect(text(tool, input)).toMatchObject({ text: `Approved: ${words}` })
    }
    expect(text("Bash", push, "denied")).toMatchObject({
      text: "Denied: run git push origin main",
    })
  })

  test("an approval opens the call that it answered", () => {
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("Write the notes") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun run notes", 1 * s),
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "approval",
          id: "approval-1",
          step: 1,
          toolName: "Bash",
          toolUseId: "tool-1",
          question: "Run bun run notes?",
          effect: "",
          fields: [],
          state: "pending",
        },
      },
      {
        turn: null,
        at: 2 * s,
        body: { type: "approval.update", id: "approval-1", state: "approved" },
      },
    ]
    // While the approval waits, the card shows the call: no live row, a
    // fold that keeps the call, and the text before the call shows.
    const pending = lines.slice(0, -1)
    const [waits] = threadTurns({ log: play(pending), now: 2 * s, clock })
    expect(waits?.waiting).toBe(true)
    expect(waits?.liveStep).toBeNull()
    // Bug: the fold said "Worked for 13s" while the card waited, then
    // "Working 12s" after the answer. The turn runs, so the fold stays live.
    expect(waits?.fold).toMatchObject({ steps: 1, live: true })
    expect(waits?.steps.map((step) => step.argument)).toContain("bun run notes")
    const said = play([
      ...pending.slice(0, 2),
      ...say("a", 0, "I'll write the notes.", 0),
      ...pending.slice(2),
    ])
    const [told] = threadTurns({ log: said, now: 2 * s, clock })
    expect(told?.answer?.lead).toBe("I'll write the notes.")
    expect(told?.fold).toMatchObject({ steps: 1 })
    const runs = threadTurns({ log: play(lines), now: 3 * s, clock })[0]
    expect(runs?.waiting).toBe(false)
    expect(runs?.fold).toMatchObject({ live: true })
    expect(runs?.liveStep?.argument).toContain("bun run notes")
    expect(runs?.answers).toMatchObject([
      {
        row: {
          kind: "approved",
          text: "Approved: run bun run notes",
          detail: { kind: "call", step: { status: "running" } },
        },
      },
    ])
    const ended = play([
      ...lines,
      ...bash("a", 1, "bun run notes", 1 * s, 4 * s).slice(2),
      ...say("a", 2, "Done.", 5 * s),
    ])
    expect(
      threadTurns({ log: ended, now: 7 * s, clock })[0]?.answers,
    ).toMatchObject([
      { row: { detail: { kind: "call", step: { status: "done" } } } },
    ])
  })

  test("a stop line ends the turn by the log alone, and a cancelled merge does not", () => {
    const merge = {
      turn: "a",
      at: 2 * s,
      body: { type: "pr.merge.cancelled", number: 214 },
    }
    const ran = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      merge,
      { turn: "a", at: 6 * s, body: result("success") },
    ])
    expect(threadTurns({ log: ran, now: 7 * s, clock })[0]?.lineEnds).toBe(
      false,
    )
    const stopped = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      merge,
      {
        turn: "a",
        at: 5 * s,
        body: {
          type: "run.cancel",
          from: "running",
          step: null,
          cause: "stop",
        },
      },
      { turn: "a", at: 6 * s, body: result("error") },
    ])
    expect(threadTurns({ log: stopped, now: 7 * s, clock })[0]?.lineEnds).toBe(
      true,
    )
  })

  // Bug: a thread that the runner could not restart showed the open call of
  // its cut turn as running until the restart.failed entry, 8h later.
  test("a restart.failed entry after a cut turn leaves the time of its open call", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Run the tests") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun test", 4 * s),
      { turn: "a", at: 5 * s, body: result("error") },
      { turn: null, at: 8 * 3600 * s, body: { type: "restart.failed" } },
    ])
    const [turn] = threadTurns({ log, now: 9 * 3600 * s, clock })
    expect(turn?.steps.map((step) => step.ms)).toEqual([s])
    expect(turn?.lines).toHaveLength(1)
  })

  const reminder = (dueAt: number): Body => ({
    type: "reminder",
    text: "Check the deploy",
    dueAt,
    automation: "11111111-1111-4111-8111-111111111111",
    name: "Deploy",
  })

  test("a reminder line 8h after a turn makes the turn count 8h", () => {
    const due = 8 * 3600 * s
    const log = play([
      { turn: "a", at: 0, body: message("Run the tests") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun test", 4 * s),
      { turn: "a", at: 5 * s, body: result("error") },
      { turn: null, at: due, body: reminder(due) },
    ])
    const turns = threadTurns({ log, now: 9 * 3600 * s, clock })
    expect(turns).toHaveLength(1)
    expect(turns[0]?.steps.map((step) => step.ms)).toEqual([s])
    expect(turns[0]?.workMs).toBe(5 * s)
    expect(turns[0]?.reminders).toEqual([
      { seq: 6, text: "Check the deploy", dueAt: due, shownAt: null },
    ])
  })

  // The state is `running` while the first message starts its turn: the
  // lines before it are no turn that works.
  test("a reminder line in a thread with no turn does not show", () => {
    const late = 37 * 60 * s
    const log = play([
      { turn: null, at: late, body: reminder(0) },
      { turn: null, at: late, body: reminder(late) },
    ])
    const running = {
      ...log,
      state: { state: "running", queued: [] },
    } as unknown as ThreadLog
    const turns = threadTurns({ log: running, now: 9 * 3600 * s, clock })
    expect(turns).toHaveLength(1)
    expect(turns[0]?.running).toBe(false)
    expect(turns[0]?.reminders.map((line) => line.shownAt)).toEqual([
      late,
      null,
    ])
  })

  test("the limit line names the window and the reset time in seconds", () => {
    // 2026-12-20 18:00 UTC, in Unix seconds as the event holds it.
    const resetsAt = Date.UTC(2026, 11, 20, 18, 0) / 1000
    const log = play([
      { turn: "a", at: 0, body: message("Go on") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "rate_limit.sample",
          window: "five_hour",
          utilization: 1,
          resetsAt,
          status: "rejected",
        },
      },
      { turn: "a", at: 2 * s, body: result("error") },
    ])
    const [turn] = threadTurns({ log, now: 3 * s, clock })
    expect(turn?.lines).toEqual([
      {
        kind: "limit",
        at: 2 * s,
        text: "You hit the 5h limit. It resets 18:00.",
      },
    ])
  })

  // Bug: a turn of Codex used the last of the 5h window and finished its work.
  // The header, the Board and the phone said "Limit" until the reset.
  test("a turn that succeeds after a full window has no limit in its summary or its thread", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Go on") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "rate_limit.sample",
          window: "five_hour",
          utilization: 1,
          resetsAt: 3600,
          status: "rejected",
        },
      },
      { turn: "a", at: 2 * s, body: result("success") },
    ])
    const turns = threadTurns({ log, now: 3 * s, clock })
    expect(turns[0]?.lines).toEqual([])
    expect(threadStatus(log, turns)).toEqual({ kind: "done" })
    const facts = summaryFactsOf(
      log.entries.map(
        ({ event, seq, turn }) => ({ event, seq, at: 0, turn }) as Entry,
      ),
    )
    expect(facts.lastResult?.status).toBe("success")
    expect(facts.limit).toBeNull()
  })

  // Bug: at 16:44 the turn still said "It resets 16:00.", and the Retry
  // of its cut line stayed under that false line.
  test("the limit line goes at the reset time, and the cut line ends the turn", () => {
    const resetsAt = Date.UTC(2026, 11, 20, 16, 0) / 1000
    const log = play([
      { turn: "a", at: 0, body: message("Go on") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "rate_limit.sample",
          window: "five_hour",
          utilization: 1,
          resetsAt,
          status: "rejected",
        },
      },
      {
        turn: "a",
        at: 2 * s,
        body: {
          ...result("error"),
          subtype: "runner_restart_no_session",
          terminalReason: "runner_restart",
        },
      },
    ])
    const at = (now: number) => {
      const turns = threadTurns({ log, now, clock })
      const [turn] = turns
      const pill = threadStatus(log, turns).kind
      return [turn?.lines, turn?.cut?.action, turn?.lineEnds, pill]
    }
    expect(at(resetsAt * 1000 - 1)).toEqual([
      [
        {
          at: 1 * s,
          kind: "limit",
          text: "You hit the 5h limit. It resets 16:00.",
        },
      ],
      "retry",
      true,
      "limit",
    ])
    expect(at(resetsAt * 1000)).toEqual([[], "retry", false, "failed"])
  })

  // Issue 07: the table of spec 5.9. The name is the one of the issue. A
  // turn that waits shows no button (question 7.2): its action is the
  // focus of the composer. Only "Retry" is a button.
  test("a turn that waits after a restart shows a button", () => {
    const cut = (subtype: string): Body => ({
      ...result("error"),
      subtype,
      terminalReason: "runner_restart",
    })
    const cases: [string, string | null, "focus" | "retry" | null][] = [
      [
        "runner_restart_resume",
        "The runner restarted. The agent continues from where it stopped.",
        null,
      ],
      ["runner_restart_cancel", null, null],
      [
        "runner_restart_approval",
        "The runner restarted while this turn waited for you.",
        "focus",
      ],
      [
        "runner_restart_limit",
        "The runner restarted 3 times in this turn, so it waits for you.",
        "focus",
      ],
      [
        "runner_restart_setting",
        "The runner restarted. 'Resume a cut turn' is off.",
        "focus",
      ],
      [
        "runner_restart_no_session",
        "The runner restarted and could not continue this turn.",
        "retry",
      ],
    ]
    for (const [subtype, text, action] of cases) {
      const log = play([
        { turn: "a", at: 0, body: message("Fix it") },
        { turn: "a", at: 0, body: runStart() },
        ...say("a", 1, "Half an answer.", 1 * s),
        { turn: "a", at: 5 * s, body: cut(subtype) },
      ])
      const [turn] = threadTurns({ log, now: 9 * s, clock })
      expect([
        subtype,
        turn?.cut?.text ?? null,
        turn?.cut?.action ?? null,
      ]).toEqual([subtype, text, action])
      // The line takes the place of the answer: the text stays a step.
      if (text !== null) expect(turn?.answer).toBeNull()
    }

    // `runner_restart_cancel` after a stop: the stop line, no cut line.
    const stopped = threadTurns({
      log: play([
        { turn: "a", at: 0, body: message("Fix it") },
        { turn: "a", at: 0, body: runStart() },
        {
          turn: "a",
          at: 2 * s,
          body: { type: "run.cancel", from: "running", step: null },
        },
        { turn: "a", at: 5 * s, body: cut("runner_restart_cancel") },
      ]),
      now: 9 * s,
      clock,
    })
    expect(stopped[0]?.cut).toBeNull()
    expect(stopped[0]?.lines.map((l) => l.kind)).toEqual(["stopped"])

    // After a "Send now": the next turn shows, and turn a has no line.
    const sendNow = threadTurns({
      log: play([
        { turn: "a", at: 0, body: message("Fix it") },
        { turn: "a", at: 0, body: runStart() },
        {
          turn: "a",
          at: 2 * s,
          body: { type: "run.cancel", from: "running", step: null },
        },
        { turn: "b", at: 2 * s, body: message("Fix the other one") },
        { turn: "a", at: 5 * s, body: cut("runner_restart_cancel") },
      ]),
      now: 9 * s,
      clock,
    })
    expect(sendNow.map((t) => [t.cut, t.lines])).toEqual([
      [null, []],
      [null, []],
    ])

    // A wait with a queue: the next message of the owner runs after it.
    const queued = play([
      { turn: "a", at: 0, body: message("Fix it") },
      { turn: "a", at: 0, body: runStart() },
      { turn: "a", at: 5 * s, body: cut("runner_restart_approval") },
    ])
    const two = { text: "", id: "q", draftId: "d" }
    const waits = threadTurns({
      log: {
        ...queued,
        state: {
          state: "idle",
          can: {
            send: { whileBusy: "queue", interrupt: true },
            cancel: false,
            approvals: true,
            attachments: false,
          },
          options: [],
          queued: [two, { ...two, id: "q2" }],
        },
      },
      now: 9 * s,
      clock,
    })
    expect(waits[0]?.cut?.queue).toBe(
      "Your next message runs after the 2 queued messages.",
    )

    // A resumed turn shows below the line, with no message of the owner,
    // and an older cut turn takes no action.
    const resumed = threadTurns({
      log: play([
        { turn: "a", at: 0, body: message("Fix it") },
        { turn: "a", at: 0, body: runStart() },
        { turn: "a", at: 5 * s, body: cut("runner_restart_approval") },
        { turn: "b", at: 6 * s, body: runStart(true) },
        { turn: "b", at: 6 * s, body: runStart() },
        ...say("b", 2, "Done.", 7 * s),
        { turn: "b", at: 9 * s, body: result("success") },
      ]),
      now: 10 * s,
      clock,
    })
    expect(
      resumed.map((t) => [t.messages.length, t.cut?.action ?? null]),
    ).toEqual([
      [1, null],
      [0, null],
    ])
    expect(resumed[1]?.answer?.lead).toBe("Done.")
  })

  test("a failed turn shows what failed, and only the last one offers a retry", () => {
    const failed = (extra: Record<string, unknown>): Body => ({
      ...result("error"),
      subtype: "driver_failed",
      ...extra,
    })
    const state = (log: ThreadLog, name: "idle" | "failed"): ThreadLog => ({
      ...log,
      state: {
        state: name,
        can: {
          send: { whileBusy: "queue", interrupt: true },
          cancel: false,
          approvals: true,
          attachments: false,
        },
        options: [],
        queued: [],
      },
    })
    const turn = (end: Body, before: Line[] = []) =>
      threadTurns({
        log: state(
          play([
            { turn: "a", at: 0, body: message("Fix it") },
            { turn: "a", at: 0, body: runStart() },
            ...before,
            { turn: "a", at: 5 * s, body: end },
          ]),
          "failed",
        ),
        now: 9 * s,
        clock,
      })[0]?.failed ?? null

    // The words of the runner, the first line only: no stack.
    expect(
      turn(
        failed({
          errors: [
            "Steer d2 got no answer from Claude Code.\n    at read (driver.ts:7)",
          ],
        }),
      ),
    ).toEqual({
      text: "Steer d2 got no answer from Claude Code.",
      retry: true,
      unapproved: false,
    })
    // An API error of Claude Code comes as the text of the result.
    expect(
      turn(
        failed({
          subtype: "success",
          text: "API Error: 529 Overloaded",
          errors: [],
        }),
      )?.text,
    ).toBe("API Error: 529 Overloaded")
    // With no words, the line still says that the turn failed.
    expect(turn(result("error"))?.text).toBe("The turn failed.")

    // The line follows the fold that the runner sets `failed` with
    // (chat/protocol/failed-turn.test.ts holds each case): a deny is no
    // failure.
    const ask: Line[] = [
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "approval",
          id: "ap-1",
          step: 1,
          toolName: "Bash",
          toolUseId: "tool-1",
          question: "Run `rm -rf build`?",
          effect: "",
          fields: [],
          state: "pending",
        },
      },
      {
        turn: "a",
        at: 2 * s,
        body: {
          type: "approval.update",
          id: "ap-1",
          state: "denied",
          note: null,
        },
      },
    ]
    expect(turn(result("error"), ask)).toBeNull()
    // A cut turn has its own line, with its own retry.
    expect(
      turn({
        ...result("error"),
        subtype: "runner_restart_no_session",
        terminalReason: "runner_restart",
      }),
    ).toBeNull()

    // An older failed turn keeps its line, with no retry: the next turn ran.
    const two = threadTurns({
      log: state(
        play([
          { turn: "a", at: 0, body: message("Fix it") },
          { turn: "a", at: 1 * s, body: failed({ errors: ["No result."] }) },
          { turn: "b", at: 2 * s, body: message("Try again") },
          { turn: "b", at: 3 * s, body: result("success") },
        ]),
        "idle",
      ),
      now: 9 * s,
      clock,
    })
    expect(two.map((t) => t.failed)).toEqual([
      { text: "No result.", retry: false, unapproved: false },
      null,
    ])

    // A branch before the message after a failed turn: a retry there would
    // send the old message again in place of the new one, and the thread
    // itself did not fail.
    const branch = state(
      play([
        {
          turn: null,
          at: 5 * s,
          body: {
            type: "thread.start",
            runner: "runner-1",
            place: {},
            provider: "claude",
            model: "claude-opus-5-5",
            permissionMode: "default",
            branchOf: { thread: crypto.randomUUID(), entry: 4, copied: 3 },
          },
        },
        { turn: "a", at: 0, body: message("Fix it") },
        { turn: "a", at: 1 * s, body: failed({ errors: ["No result."] }) },
      ]),
      "idle",
    )
    const old = threadTurns({ log: branch, now: 9 * s, clock })
    expect(old[0]?.failed?.retry).toBe(false)
    expect(threadStatus(branch, old)).toEqual({ kind: "done" })

    // Bug: the card of a sub-agent took Retry away from the turn that failed,
    // and "Stopped" from the turn that the owner stopped.
    const card: Line[] = [
      { turn: "c", at: 2 * s, body: { type: "run.start", origin: "approval" } },
      ...ask.map((line) => ({ ...line, turn: "c", at: 3 * s })),
      { turn: "c", at: 4 * s, body: result("success") },
    ]
    const withCard = (end: Line[], name: "idle" | "failed") => {
      const log = state(
        play([{ turn: "a", at: 0, body: message("Fix it") }, ...end, ...card]),
        name,
      )
      const turns = threadTurns({ log, now: 9 * s, clock })
      return { turns, status: threadStatus(log, turns) }
    }
    const failure = withCard(
      [{ turn: "a", at: 1 * s, body: failed({ errors: ["No result."] }) }],
      "failed",
    )
    expect(failure.turns.map((t) => t.failed)).toEqual([
      { text: "No result.", retry: true, unapproved: false },
      null,
    ])
    const stop = withCard(
      [
        { turn: "a", at: 1 * s, body: { type: "run.cancel", from: "running" } },
        { turn: "a", at: 1 * s, body: result("error") },
      ],
      "idle",
    )
    expect(stop.status).toMatchObject({ kind: "stopped" })
    const limit = withCard(
      [
        {
          turn: "a",
          at: 1 * s,
          body: {
            type: "rate_limit.sample",
            window: "five_hour",
            utilization: 1,
            resetsAt: 60,
            status: "rejected",
          },
        },
        { turn: "a", at: 1 * s, body: failed({ errors: ["Limit."] }) },
      ],
      "idle",
    )
    expect(limit.status).toMatchObject({ kind: "limit" })

    // Bug: a turn that failed before the owner stopped it said "You stopped
    // this turn." and did not show its error.
    const first = state(
      play([
        { turn: "a", at: 0, body: message("Fix it") },
        { turn: "a", at: 1 * s, body: { type: "run.cancel", from: "running" } },
        {
          turn: "a",
          at: 1 * s,
          body: failed({ errors: ["Usage limit reached."], failedFirst: true }),
        },
      ]),
      "failed",
    )
    const ended = threadTurns({ log: first, now: 9 * s, clock })
    expect(ended[0]?.failed?.text).toBe("Usage limit reached.")
    expect(ended[0]?.lines).toEqual([])
    expect(threadStatus(first, ended)).toMatchObject({ kind: "failed" })
  })
})

describe("the turn cache", () => {
  // A kept turn must change when a later entry changes it: an answer that
  // comes with no turn, the message right after a stop, a limit that resets.
  test("a kept turn never shows a stale line, and an unchanged turn keeps its object", () => {
    const resetsAt = Date.UTC(2026, 11, 20, 16, 0) / 1000
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("Open the pull request") },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 1 * s,
        body: {
          type: "approval",
          id: "approval-1",
          step: 1,
          toolName: "pr.open",
          question: "Open a pull request?",
          effect: "",
          fields: [],
          state: "pending",
        },
      },
      ...say("a", 2, "I wait for the answer.", 2 * s),
      {
        turn: "a",
        at: 5 * s,
        body: { type: "run.cancel", from: "running", step: null },
      },
      { turn: "b", at: 5 * s, body: message("Fix the test first") },
      { turn: "a", at: 6 * s, body: result("error") },
      {
        turn: null,
        at: 6 * s,
        body: { type: "approval.update", id: "approval-1", state: "cancelled" },
      },
      { turn: "b", at: 6 * s, body: runStart() },
      ...bash("b", 3, "bun test", 7 * s, 9 * s),
      {
        turn: "b",
        at: 10 * s,
        body: {
          type: "rate_limit.sample",
          window: "five_hour",
          utilization: 1,
          resetsAt,
          status: "rejected",
        },
      },
      { turn: "b", at: 11 * s, body: result("error") },
    ]
    const cache = createThreadTurnsCache()
    let log = initialThreadLog()
    let previous: ReturnType<typeof threadTurns> = []
    for (const [index, { turn, at, body }] of lines.entries()) {
      log = reduceThreadLog(log, {
        type: "frame",
        frame: {
          type: "event",
          cursor: `log:${index + 1}`,
          event: entry(body, index + 1, at, turn),
        },
      })
      for (const now of [12 * s, resetsAt * 1000 - 1, resetsAt * 1000]) {
        const kept = threadTurns({ log, now, clock }, cache)
        expect(kept).toEqual(threadTurns({ log, now, clock }))
        // A step of turn b leaves the ended turn a as it was. (The message
        // of b decides the stop line of a, so it changes a.)
        if (turn === "b" && body.type !== "user.message") {
          expect(kept[0]).toBe(previous[0])
        }
        previous = kept
      }
    }
  })
})

describe("the stop time", () => {
  test("a stopped turn counts its work to the stop, not to the result", () => {
    // The stop comes at 30s. The driver writes the result at 90s, after
    // its process ended.
    const log = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun test", 10 * s),
      {
        turn: "a",
        at: 30 * s,
        body: { type: "run.cancel", from: "running", step: 1 },
      },
      { turn: "a", at: 90 * s, body: result("error") },
    ])
    const [turn] = threadTurns({ log, now: 100 * s, clock })
    expect(turn?.fold).toEqual({
      workMs: 30 * s,
      steps: 1,
      children: 0,
      live: false,
    })
    expect(turn?.steps.map((step) => step.ms)).toEqual([20 * s])
    // The runner drops each event of the driver after the stop, so the end
    // of the step never comes. The step said "running" for good.
    expect(turn?.steps.map(({ step }) => step.status)).toEqual(["stopped"])
  })
})

describe("threadStatus", () => {
  test("the state pill follows the session state", () => {
    // A turn ended, and the state says the next one runs before its
    // message comes.
    const entries = play([
      { turn: "a", at: 0, body: message("Refactor the timer") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "Done.", 1 * s),
      { turn: "a", at: 2 * s, body: result("success") },
    ])
    const status = (state: SessionState) => {
      const log = reduceThreadLog(entries, {
        type: "frame",
        frame: {
          type: "session",
          state,
          can: {
            send: { whileBusy: "queue", interrupt: true },
            cancel: state !== "idle",
            approvals: true,
            attachments: false,
          },
          options: [],
          queued: [],
        },
      })
      return threadStatus(log, threadTurns({ log, now: 3 * s, clock }))
    }
    // No turn is live, so the pill shows no time, not a false "0s".
    expect(status("running")).toEqual({ kind: "working", ms: null })
    // A wait with no card in the log says "Waiting", as its thin row does.
    expect(status("waiting")).toEqual({ kind: "waiting" })
    expect(status("idle")).toEqual({ kind: "done" })
    // The top bar of the skeleton says the same word from the summary, so
    // no pill moves when the log loads. A wait with no known card claims no
    // word: it may be a card the list has not seen.
    expect(summaryStatus("running", null, "done")).toEqual(status("running"))
    expect(summaryStatus("idle", null, "done")).toEqual(status("idle"))
    expect(summaryStatus("failed", null, "done")).toEqual(status("failed"))
    expect(summaryStatus("ended", null, "done")).toEqual(status("ended"))
    expect(summaryStatus("waiting", null, "done")).toBeNull()
  })
})

// The child steps of a turn (tools for threads, issue 08).
// The bug: the list shows the title that the agent wrote, and the header of
// the same thread still shows the first message, or a renamed thread shows
// the title of the agent.
test("the header takes a name of the log, then the title of the summary", () => {
  const entry = (seq: number, event: object) =>
    ({ seq, at: seq, event }) as ThreadLog["entries"][number]
  const first = entry(1, { type: "user.message", text: "fix the push" })
  const written = { title: "Unknown error on `push`" }
  expect(threadTitle([first])).toBe("fix the push")
  expect(threadTitle([first], written)).toBe("Unknown error on push")
  const named = entry(2, { type: "thread.update", title: "My bug" })
  expect(threadTitle([first, named], written)).toBe("My bug")
})

describe("the child steps", () => {
  /**
   * The recorded run of the child thread tools (`child-threads`): the turn
   * of a parent that starts two children and waits for both. The event
   * mapper of the runner's Claude driver turns it into log entries.
   */
  function recordedParent(
    edit: (sdk: SdkMessage) => SdkMessage = (sdk) => sdk,
  ): ThreadLog {
    const recording = readFileSync(
      join(
        import.meta.dir,
        "..",
        "..",
        "tests",
        "fixtures",
        "sdk",
        "child-threads.jsonl",
      ),
      "utf8",
    )
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => edit(JSON.parse(line) as SdkMessage))
    let at = 0
    const mapper = createEventMapper({ now: () => (at += 100) })
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("Find the login bug and test it") },
    ]
    for (const sdk of recording) {
      for (const event of mapper.map(sdk)) {
        if (!isStored(event)) continue
        const { seq: _seq, ...body } = event
        lines.push({ turn: "a", at, body })
      }
    }
    return play(lines)
  }

  test("a turn with two thread.start steps counts one child thread", () => {
    const [turn] = threadTurns({ log: recordedParent(), now: 60 * s, clock })
    expect(turn?.running).toBe(false)
    // Each start is a child card with the child id from its result, and the
    // wait is one line for both children.
    const children = turn?.steps.flatMap((step) =>
      step.child === null ? [] : [step.child],
    )
    expect(children).toEqual([
      {
        kind: "start",
        title: "Find the bug",
        thread: "00000000-0000-4000-8000-000000000016",
        failed: false,
      },
      {
        kind: "start",
        title: "Run the tests",
        thread: "00000000-0000-4000-8000-000000000026",
        failed: false,
      },
      {
        kind: "wait",
        threads: [
          "00000000-0000-4000-8000-000000000016",
          "00000000-0000-4000-8000-000000000026",
        ],
      },
    ])
    // "· 2 child threads" in the fold.
    expect(turn?.fold?.children).toBe(2)
  })

  test("a failed thread.start shows a child that starts and counts it", () => {
    // The second start fails: the tool result is an error, with no child id.
    const log = recordedParent((sdk) => {
      if (!JSON.stringify(sdk).includes('"tool_use_id":"toolu_fixture_02"')) {
        return sdk
      }
      const user = structuredClone(sdk) as unknown as {
        message: { content: Record<string, unknown>[] }
      }
      for (const block of user.message.content) {
        block["is_error"] = true
        block["content"] = [
          { type: "text", text: "The runner refused the start." },
        ]
      }
      return user as unknown as SdkMessage
    })
    const [turn] = threadTurns({ log, now: 60 * s, clock })
    const starts = turn?.steps.flatMap((step) =>
      step.child?.kind === "start" ? [step.child] : [],
    )
    expect(starts?.[1]).toEqual({
      kind: "start",
      title: "Run the tests",
      thread: null,
      failed: true,
    })
    expect(turn?.fold?.children).toBe(1)
  })

  test("a stopped fix of the watch says you stopped this turn", () => {
    const log = play([
      {
        turn: "a",
        at: 0,
        body: message("The check test failed on #421.", {
          from: { kind: "watch", repository: "acme/widgets", number: 421 },
        }),
      },
      { turn: "a", at: 0, body: runStart() },
      {
        turn: "a",
        at: 5 * s,
        body: { type: "run.cancel", from: "running", step: null },
      },
    ])
    expect(threadTurns({ log, now: 7 * s, clock })[0]?.lines).toEqual([
      { kind: "stopped", text: "You stopped the fix of #421.", at: 5 * s },
    ])
  })

  test("a pr.link with a javascript: url gives a link to click", () => {
    const link = (number: number, url: string): Line => ({
      turn: "a",
      at: 2 * s,
      body: {
        type: "pr.link",
        repository: "acme/widgets",
        number,
        url,
        title: "Fix",
        by: "open",
      },
    })
    const log = play([
      { turn: "a", at: 0, body: message("Open the pull request") },
      { turn: "a", at: 0, body: runStart() },
      link(1, "https://github.com/acme/widgets/pull/1"),
      link(2, "javascript:alert(1)"),
      link(3, "JavaScript:alert(1)"),
      link(4, "data:text/html,x"),
      link(5, "http://github.com/acme/widgets/pull/5"),
      link(6, "not a url"),
      { turn: "a", at: 3 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 5 * s, clock })
    expect(turn?.pullRequests.map((line) => line.url)).toEqual([
      "https://github.com/acme/widgets/pull/1",
      null,
      null,
      null,
      null,
      null,
    ])
  })

  test("a notice from a child shows as a message of the owner", () => {
    const child = "3b8e2c61-4f07-4d9a-a5e1-9d2c7b4f0a56"
    const log = play([
      { turn: "a", at: 0, body: message("Find the login bug") },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "I started a child thread.", 1 * s),
      { turn: "a", at: 3 * s, body: result("success") },
      {
        turn: "b",
        at: 9 * s,
        body: message("Child thread Find the bug finished: it is fixed.", {
          from: { kind: "thread", thread: child, toolUseId: "toolu_1" },
        }),
      },
      { turn: "b", at: 9 * s, body: runStart(true) },
      ...say("b", 2, "The child fixed it.", 10 * s),
      { turn: "b", at: 12 * s, body: result("success") },
    ])
    const [, notified] = threadTurns({ log, now: 20 * s, clock })
    // The text shows as it is stored, from the child: not as the owner's.
    expect(notified?.messages).toEqual([])
    expect(notified?.notices).toEqual([
      {
        from: { kind: "thread", thread: child },
        text: "Child thread Find the bug finished: it is fixed.",
        at: 9 * s,
      },
    ])
  })

  // Bug: a message from the phone shows as a notice on the Mac.
  test("a message from another device of the owner shows as the owner's", () => {
    const log = play([
      {
        turn: "a",
        at: 0,
        body: message("Fix the login bug", {
          from: {
            kind: "device",
            device: "6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c",
            name: "Pixel",
            client: "web",
          },
        }),
      },
      { turn: "a", at: 0, body: runStart() },
      ...say("a", 1, "Fixed.", 1 * s),
      { turn: "a", at: 2 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 5 * s, clock })
    expect(turn?.notices).toEqual([])
    expect(turn?.messages.map((one) => one.text)).toEqual(["Fix the login bug"])
  })
})

describe("the batched load", () => {
  // A long thread loads its replay in batches (one dispatch of many frames).
  test("a thread that loads in batches shows the same log as one frame at a time", () => {
    const lines: Line[] = [
      { turn: "a", at: 0, body: message("Fix the build") },
      { turn: "a", at: 0, body: runStart() },
      ...bash("a", 1, "bun test", 1 * s, 2 * s),
      ...say("a", 2, "The build passes.", 3 * s),
      { turn: "a", at: 5 * s, body: result("success") },
      { turn: "b", at: 6 * s, body: message("Now the lint") },
      { turn: "b", at: 6 * s, body: runStart() },
      ...bash("b", 3, "bun lint", 7 * s),
    ]
    const events = lines.map(({ turn, at, body }, index) => ({
      type: "event" as const,
      cursor: `log:${index + 1}`,
      event: entry(body, index + 1, at, turn),
    }))
    // A frame sent again, a delta and a live frame between the events.
    const frames = [
      { type: "gap" as const, before: "log:0", turns: 2 },
      ...events.slice(0, 6),
      events[4],
      ...events.slice(6, 11),
      { type: "delta" as const, kind: "text" as const, step: 2, text: "The" },
      { type: "live" as const },
      ...events.slice(11),
    ].filter((frame) => frame !== undefined)
    const one = frames.reduce(
      (log, frame) => reduceThreadLog(log, { type: "frame", frame, at: 9 * s }),
      initialThreadLog(),
    )
    for (const size of [1, 3, frames.length]) {
      let log = initialThreadLog()
      for (let i = 0; i < frames.length; i += size) {
        log = reduceThreadLog(log, {
          type: "frames",
          frames: frames
            .slice(i, i + size)
            .map((frame) => ({ frame, at: 9 * s })),
        })
      }
      expect(log).toEqual(one)
    }
  })
})

// The background tasks of the agent (thread screens issue 13).
describe("the task turns", () => {
  test("a turn that a task started shows no bubble of the owner, and says why it ran", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Run the import") },
      { turn: "a", at: 0, body: runStart() },
      { turn: "a", at: 2 * s, body: result("success") },
      { turn: "b", at: 60 * s, body: { ...runStart(true), origin: "task" } },
      { turn: "b", at: 62 * s, body: result("success") },
    ])
    const turns = threadTurns({ log, now: 63 * s, clock })
    expect(turns.map((turn) => turn.origin)).toEqual([null, "task"])
    expect(turns[1]?.messages).toEqual([])
    // Nothing in this log names the task, so the turn shows the old marker.
    expect(turns.map((turn) => turn.marker)).toEqual([false, true])
  })

  // Bug: a turn that opened for the card of a sub-agent showed the words
  // "A background task ended.", while the sub-agent still worked. They came
  // back when Codex took the ask back before its card was in the log.
  test("a turn that a sub-agent opens for its approval says of no task that it ended", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Check the tests") },
      { turn: "a", at: 0, body: runStart() },
      { turn: "a", at: 2 * s, body: result("success") },
      { turn: "b", at: 6 * s, body: { ...runStart(true), origin: "approval" } },
      { turn: "b", at: 6 * s, body: result("success") },
    ])
    const turns = threadTurns({ log, now: 7 * s, clock })
    expect(turns.map((turn) => turn.marker)).toEqual([false, false])
    // The turn runs until its result, so the page can stop it.
    expect(runningTurnOf(log.entries.slice(0, -1))).toBe("b")
    expect(runningTurnOf(log.entries)).toBeNull()
  })

  // Bug: the row said "A background task ended." for each task, and the
  // owner could not see which task it was, how it ended or what it wrote.
  test("each task that ended has a row that names it and opens its output", () => {
    const end = (task: string, more: Record<string, unknown>): Line => ({
      turn: null,
      at: 60 * s,
      body: { type: "task.ended", task, kind: "shell", exitCode: 0, ...more },
    })
    const log = play([
      { turn: "a", at: 0, body: message("Run the import and the tests") },
      { turn: "a", at: 0, body: runStart() },
      { turn: "a", at: 2 * s, body: result("success") },
      end("t1", {
        status: "completed",
        description: "Run the full import",
        command: "bun run import --all",
        durationMs: 1_540_000,
        output: "1,204 rows\n",
      }),
      end("t2", {
        status: "failed",
        description: "bun test",
        command: "bun test",
        exitCode: 1,
        output: null,
      }),
      { turn: "b", at: 60 * s, body: { ...runStart(true), origin: "task" } },
      { turn: "b", at: 62 * s, body: result("success") },
    ])
    const turns = threadTurns({ log, now: 63 * s, clock })
    expect(turns.map((turn) => turn.marker)).toEqual([false, false])
    expect(turns.map((turn, i) => answersRowAbove(turn, turns[i - 1]))).toEqual(
      [false, true],
    )
    expect(turns.flatMap((turn) => turn.lines)).toMatchObject([
      {
        kind: "taskDone",
        text: "Finished: run the full import",
        at: 60 * s,
        detail: {
          kind: "terminal",
          foot: "Ran for 25m 40s",
          view: { end: { kind: "exit", code: 0 }, head: "1,204 rows" },
        },
      },
      {
        kind: "taskFailed",
        text: "Failed: bun test",
        // The output is gone. That is not an empty output.
        detail: { view: { end: { code: 1 }, cut: { at: "all" } } },
      },
    ])
  })

  test("a stop of a task, written with no turn, shows on the last turn and names the task", () => {
    const log = play([
      { turn: "a", at: 0, body: message("Start the dev server") },
      { turn: "a", at: 0, body: runStart() },
      { turn: "a", at: 2 * s, body: result("success") },
      {
        turn: null,
        at: 30 * s,
        body: {
          type: "task.stopped",
          task: "t1",
          description: "bun run dev",
        },
      },
    ])
    const lines = threadTurns({ log, now: 31 * s, clock })[0]?.lines ?? []
    expect(lines).toContainEqual(
      expect.objectContaining({
        kind: "taskStop",
        text: expect.stringContaining("bun run dev"),
      }),
    )
  })

  test("the card of an automation hides the step of a call that failed", () => {
    const fields = {
      kind: "reminder",
      name: "Check the deploy",
      prompt: "Check the deploy",
      trigger: { kind: "time" },
      words: "Every hour, UTC",
      state: "active",
      next: [],
      ...Object.fromEntries(
        [
          "runner",
          "place",
          "result",
          "thread",
          "provider",
          "model",
          "effort",
          "permissionMode",
          "quiet",
          "dailyCap",
        ].map((key) => [key, null]),
      ),
    }
    const log = play([
      { turn: "a", at: 0, body: message("Remind me each hour") },
      { turn: "a", at: 0, body: runStart() },
      // The first call failed, so the runner wrote no entry for it.
      ...bash("a", 1, "first", s, 2 * s),
      ...bash("a", 2, "second", 2 * s, 3 * s),
      { turn: "a", at: 6 * s, body: result("success") },
      // The entry can come after the end of its turn.
      {
        turn: "a",
        at: 60 * s,
        body: {
          type: "automation.link",
          automation: "one",
          act: "made",
          after: fields,
          toolUseId: "tool-2",
        },
      },
    ])
    const [turn] = threadTurns({ log, now: 90 * s, clock })
    expect(turn?.steps.map((step) => step.argument)).toEqual(["first"])
    expect(turn?.receipts).toMatchObject([{ automation: "one", act: "made" }])
    expect(turn?.fold?.workMs).toBe(6 * s)
  })

  test("an image that the agent shows stands at another text of the reply", () => {
    const show = (step: number, id: string, size = {}): Line[] => [
      ...bash("a", step, id, step * s, step * s + 1),
      {
        turn: "a",
        at: step * s,
        body: {
          type: "chat.show",
          toolUseId: `tool-${step}`,
          file: { id, name: `${id}.png`, kind: "image", bytes: 9, ...size },
          caption: null,
        },
      },
    ]
    const log = play([
      { turn: "a", at: 0, body: message("Show me both") },
      { turn: "a", at: 0, body: runStart() },
      ...show(1, "early", { width: 30, height: 20 }),
      ...say("a", 2, "This is the list.", 2 * s),
      ...show(3, "middle"),
      ...say("a", 4, "It is done.", 4 * s),
      { turn: "a", at: 6 * s, body: result("success") },
    ])
    const [turn] = threadTurns({ log, now: 9 * s, clock })
    expect(turn?.shown).toMatchObject([
      { file: { id: "early" }, after: null, size: { width: 30, height: 20 } },
      // An entry of an older runner has no size.
      { file: { id: "middle" }, after: 2, size: null },
    ])
  })
})

describe("the subagents of a turn", () => {
  const start = (turn: string, step: number, at: number, title: string) =>
    bash(turn, step, "", at).map((line) => ({
      ...line,
      body: {
        ...line.body,
        toolName: "Agent",
        ...(line.body.type === "tool.input" && {
          input: { description: title, subagent_type: "general-purpose" },
        }),
      },
    }))
  /** The end of the call that started one in the background, as its task. */
  const launched = (step: number, from: number, at: number): Line[] =>
    bash("a", step, "", from, at)
      .slice(2)
      .map((line) => ({
        ...line,
        body: {
          ...line.body,
          ...(line.body.type === "tool.result" && {
            output: `Async agent launched successfully.\nagentId: agent-${step}`,
          }),
        },
      }))
  const works = (at: number, ids: string[], end?: string): Line => ({
    turn: "a",
    at,
    body: {
      type: "background.agents",
      count: ids.length,
      ids,
      ...(end !== undefined && { end }),
    },
  })
  const under = (parent: string, lines: Line[]): Line[] =>
    lines.map((line) => ({
      ...line,
      body: { ...line.body, parentToolUseId: parent },
    }))
  const one: Line[] = [
    { turn: "a", at: 0, body: message("Show the results live") },
    { turn: "a", at: 0, body: runStart() },
    works(s, ["tool-1"]),
    ...start("a", 1, s, "Send each split to the page"),
    ...launched(1, s, s),
  ]
  const at = (lines: Line[], now: number) =>
    threadTurns({ log: play(lines), now, clock })[0]

  // Bug: a turn with a subagent in the background said only "Working", and
  // the command that the owner approved for it showed as one of the main agent.
  test("a command of a subagent shows under its title, not as the one of the main agent", () => {
    const push = under("tool-1", bash("a", 2, "git push", 4 * s))
    const asked: Line[] = [
      ...one,
      ...bash("a", 3, "bun test", 3 * s),
      ...push,
      {
        turn: "a",
        at: 5 * s,
        body: {
          type: "approval",
          id: "approval-1",
          step: 2,
          toolUseId: "tool-2",
          toolName: "Bash",
          input: { command: "git push" },
          question: "Run the push?",
          reason: null,
          fields: [],
          body: null,
          calls: 1,
        },
      },
    ]
    expect(at(asked, 9 * s)?.subagents).toMatchObject([
      {
        title: "Send each split to the page",
        ms: 8 * s,
        line: { kind: "waits", argument: "git push", ms: 4 * s },
      },
    ])
    const approved = at(
      [
        ...asked,
        {
          turn: "a",
          at: 10 * s,
          body: {
            type: "approval.update",
            id: "approval-1",
            state: "approved",
          },
        },
      ],
      12 * s,
    )
    // The time of the command leaves out the wait for the owner.
    expect(approved?.subagents[0]?.line).toMatchObject({
      kind: "call",
      argument: "git push",
      ms: 3 * s,
    })
    expect(approved?.liveStep).toMatchObject({ argument: "bun test" })
  })

  // Bug: a subagent that failed looked the same as one that was done, or
  // its row left while the turn ran and the rows under it jumped up.
  test("a subagent that failed says why until the turn ends", () => {
    const failed: Line[] = [
      ...one,
      {
        turn: null,
        at: 6 * s,
        body: {
          type: "task.ended",
          task: "agent-1",
          kind: "agent",
          description: "Send each split to the page",
          status: "failed",
          exitCode: null,
          command: null,
          durationMs: 5 * s,
          output:
            "Agent terminated early due to an API error: API Error: 400 the connection to the model closed",
        },
      },
      works(6 * s, [], "error"),
    ]
    const running = at(failed, 60 * s)
    expect(running?.subagents).toMatchObject([
      {
        ms: 5 * s,
        line: {
          kind: "failed",
          argument: "· the connection to the model closed",
        },
      },
    ])
    expect(running?.lines).toEqual([])
    const ended = at(
      [...failed, { turn: "a", at: 61 * s, body: result("success") }],
      62 * s,
    )
    expect(ended?.subagents).toEqual([])
    expect(ended?.lines).toMatchObject([{ kind: "taskFailed" }])
  })

  // Bug: the row began with the words that Claude Code puts before each
  // error, so the reason was cut off on a phone.
  test("the reason of a failed subagent has no prefix, and is never empty", () => {
    const early = "Agent terminated early due to an API error: "
    const json = (message: string) =>
      `{"type":"error","error":{"type":"overloaded_error"${message}}}`
    const bad = json(String.raw`,"message":"Bad \"id\":\tcaf\u00e9\nMore"`)
    const cases = [
      [`${early}API Error: 400 due to tool use.`, "· due to tool use."],
      [`${early}No such model`, "· No such model"],
      [`API Error: 400 ${bad}`, '· Bad "id":\tcafé'],
      // The output of a tool can be cut.
      [`API Error: 400 ${bad.slice(0, -5)}`, '· Bad "id":\tcafé'],
      [`API Error: 529 ${json(',"message":""')}`, "· overloaded_error"],
      [`API Error: 529 ${json("")}`, "· overloaded_error"],
      ["API error 529: too busy", "· too busy"],
      ["API error handling is broken", "· API error handling is broken"],
      [`${early}API Error: 529`, "· API error 529"],
      [early, "· API error"],
      ["400 files are too many", "· 400 files are too many"],
    ]
    for (const [output, argument] of cases) {
      const ended: Line = {
        turn: null,
        at: 6 * s,
        body: {
          type: "task.ended",
          task: "agent-1",
          kind: "agent",
          description: "Send each split to the page",
          status: "failed",
          exitCode: null,
          command: null,
          durationMs: 5 * s,
          output,
        },
      }
      const turn = at([...one, ended, works(6 * s, [], "error")], 9 * s)
      expect(turn?.subagents[0]?.line.argument).toBe(argument)
    }
    // A call that could not start one: its own output says why.
    const refused = launched(1, s, s).map((line) => ({
      ...line,
      body: {
        ...line.body,
        ...(line.body.type === "tool.result" && {
          output: "Agent type 'x' not found.",
          isError: true,
        }),
      },
    }))
    const turn = at([...one.slice(0, -2), ...refused, works(s, [], "error")], s)
    expect(turn?.subagents[0]?.line).toMatchObject({
      kind: "failed",
      argument: "· Agent type 'x' not found.",
    })
  })

  // Bug: the reason went by the title, so the first of two subagents with
  // one title changed to the reason of the second.
  test("two subagents with one title each keep their own reason", () => {
    const title = "Send each split to the page"
    const fails = (
      at: number,
      one: number,
      output: string,
      left: string[],
    ): Line[] => [
      {
        turn: null,
        at,
        body: {
          type: "task.ended",
          task: `agent-${one}`,
          kind: "agent",
          description: title,
          status: "failed",
          exitCode: null,
          command: null,
          durationMs: at,
          output,
        },
      },
      works(at, left, "error"),
    ]
    const both: Line[] = [
      ...one,
      works(s, ["tool-1", "tool-2"]),
      ...start("a", 2, s, title),
      ...launched(2, s, s),
    ]
    const reasons = (lines: Line[]) =>
      at([...both, ...lines], 9 * s)?.subagents.map(({ line }) => line.argument)
    const first = fails(3 * s, 1, "no such model", ["tool-2"])
    expect(reasons(first)).toEqual(["· no such model", ""])
    // The ends can come in another order than the lists.
    const [firstEnd, firstList] = first
    const [secondEnd, secondList] = fails(3 * s, 2, "out of credit", [])
    const mixed = [secondEnd, firstEnd, firstList, secondList]
    expect(reasons(mixed.flatMap((line) => line ?? []))).toEqual([
      "· no such model",
      "· out of credit",
    ])
    for (const later of [3 * s, 6 * s]) {
      expect(
        reasons([...first, ...fails(later, 2, "out of credit", [])]),
      ).toEqual(["· no such model", "· out of credit"])
    }
  })

  // Bug: the stop of one subagent showed two times, in its row and in a line
  // that moved the rows up, or showed until the row said it a moment later.
  // The stop of a command has no row, so its line stays.
  test("the stop of a subagent shows once, in its row", () => {
    const stop = (task: string, description: string): Line => ({
      turn: null,
      at: 6 * s,
      body: {
        type: "task.stopped",
        task,
        description,
        command: null,
        durationMs: 5 * s,
        output: null,
      },
    })
    const first = [...one, stop("agent-1", "Send each split to the page")]
    expect(at(first, 6 * s)?.lines).toEqual([])
    const turn = at(
      [
        ...first,
        works(6 * s, [], "stopped"),
        stop("shell-1", "Watch the build"),
      ],
      9 * s,
    )
    expect(turn?.subagents).toMatchObject([{ line: { kind: "ended" } }])
    expect(turn?.lines).toMatchObject([{ text: "Stopped: watch the build" }])
  })

  // Bug: a subagent that was done and got a new message stayed "Done", or
  // its clock began again at 0s.
  test("a new message to a done subagent goes on with its row and its clock", () => {
    const lines: Line[] = [
      ...one,
      ...under("tool-1", bash("a", 2, "ls src", 2 * s, 4 * s)),
      works(5 * s, []),
      ...bash("a", 3, "", 20 * s).map((line) => ({
        ...line,
        body: {
          ...line.body,
          toolName: "SendMessage",
          ...(line.body.type === "tool.input" && {
            input: { to: "agent-1", message: "Also test a late split" },
          }),
        },
      })),
      works(20 * s, ["tool-1"]),
    ]
    expect(at(lines.slice(0, -3), 10 * s)?.subagents).toMatchObject([
      { ms: 4 * s, line: { kind: "done", argument: "· 1 call" } },
    ])
    expect(at(lines, 21 * s)?.subagents).toMatchObject([
      {
        ms: 5 * s,
        endLines: 2,
        line: { kind: "thinking" },
        still: { line: { argument: "· Also test a late split" } },
      },
    ])
  })

  // Bug: an agent that tells no steps of its subagents got a row that says
  // "Thinking" for the whole turn.
  test("a turn of Codex shows no row of a subagent", () => {
    const codex: Line = {
      turn: null,
      at: 0,
      body: {
        type: "thread.start",
        runner: "runner-1",
        place: { repository: "/home/user/shop", folder: "/home/user/shop" },
        provider: "codex",
        model: "gpt-5",
        permissionMode: "default",
      },
    }
    const turn = at([codex, ...one.slice(0, 2), ...one.slice(3, 5)], 9 * s)
    expect(turn?.subagents).toEqual([])
    expect(turn?.liveStep?.argument).toContain("Send each split to the page")
  })
})
