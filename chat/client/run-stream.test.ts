import { describe, expect, test } from "bun:test"

import { callPhase } from "./call-phase"
import { buildOutline } from "./outline"
import {
  callClockStart,
  LIVE_OUTPUT_CHARS,
  initialRunView,
  reduceRunView,
  type RunStreamFrame,
  type RunView,
} from "./run-stream"
import { buildTurns } from "./turns"

import type { ApiRunDelta, ApiRunEnd, StoredEvent } from "../protocol"

// A stored event goes in with its seq as the frame id, as the runner sends it.
function stored(event: StoredEvent): RunStreamFrame {
  return { event: event.type, id: event.seq, data: event }
}

function delta(
  step: number,
  text: string,
  options: { snapshot?: true; kind?: ApiRunDelta["type"] } = {},
): RunStreamFrame {
  const data: ApiRunDelta = {
    type: options.kind ?? "text.delta",
    step,
    text,
    ...(options.snapshot ? { snapshot: true } : {}),
  }
  return { event: data.type, data }
}

function end(state: ApiRunEnd["state"]): RunStreamFrame {
  return { event: "end", data: { type: "end", state } }
}

const zeroTokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

const runStart: StoredEvent = {
  seq: 1,
  type: "run.start",
  model: "claude-haiku-5-5",
  tools: ["demo.read_note"],
  sessionId: "session-1",
  resumed: false,
}

const textStart: StoredEvent = {
  seq: 2,
  type: "step.start",
  step: 1,
  kind: "text",
}

function play(frames: RunStreamFrame[], from = initialRunView()): RunView {
  return frames.reduce(reduceRunView, from)
}

describe("reduceRunView stored events", () => {
  test("steps stay in order with their kind and status", () => {
    const view = play([
      stored(runStart),
      stored(textStart),
      stored({
        seq: 3,
        type: "step.end",
        step: 1,
        kind: "text",
        status: "done",
        durationMs: 120,
        text: "I will read the note.",
      }),
      stored({
        seq: 4,
        type: "step.start",
        step: 2,
        kind: "tool",
        toolName: "demo.read_note",
        toolUseId: "toolu_1",
      }),
    ])
    expect(view.state).toBe("running")
    expect(view.model).toBe("claude-haiku-5-5")
    expect(view.steps.map((s) => [s.step, s.kind, s.status])).toEqual([
      [1, "text", "done"],
      [2, "tool", "running"],
    ])
    expect(view.steps[0]?.text).toBe("I will read the note.")
    expect(view.steps[0]?.durationMs).toBe(120)
    expect(view.steps[1]?.toolName).toBe("demo.read_note")
    expect(view.openStep).toBe(2)
  })

  test("the copied steps of a retry are reused, and the new attempt is not", () => {
    // A retry from step 3: the copied steps come first, before the run.start
    // of the fork.
    const view = play([
      stored({ ...textStart, seq: 1, reused: true }),
      stored({
        seq: 2,
        type: "step.end",
        step: 1,
        kind: "text",
        status: "done",
        durationMs: 120,
        text: "I will read the note.",
      }),
      stored({
        seq: 3,
        type: "step.start",
        step: 2,
        kind: "tool",
        toolName: "mcp__demo__read_note",
        toolUseId: "toolu_1",
        reused: true,
      }),
      stored({ ...runStart, seq: 4, resumed: true }),
      stored({
        seq: 5,
        type: "step.start",
        step: 3,
        kind: "tool",
        toolName: "mcp__demo__read_note",
        toolUseId: "toolu_2",
      }),
    ])
    expect(view.steps.map((s) => [s.step, s.reused])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ])
    expect(view.steps[0]?.text).toBe("I will read the note.")
    expect(view.state).toBe("running")
    expect(view.openStep).toBe(3)
  })

  test("a tool step collects its input, output, tokens and cost", () => {
    const view = play([
      stored({
        seq: 1,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "demo.read_note",
        toolUseId: "toolu_1",
      }),
      stored({
        seq: 2,
        type: "tool.input",
        step: 1,
        toolName: "demo.read_note",
        toolUseId: "toolu_1",
        input: { name: "alpha" },
      }),
      stored({
        seq: 3,
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_1",
        isError: false,
        output: "The note alpha.",
      }),
      stored({
        seq: 4,
        type: "step.end",
        step: 1,
        kind: "tool",
        status: "done",
        durationMs: 8,
      }),
      stored({
        seq: 5,
        type: "step.usage",
        step: 1,
        ...zeroTokens,
        inputTokens: 40,
        outputTokens: 12,
      }),
      stored({
        seq: 6,
        type: "cost",
        queryCostUsd: 0.002,
        totalCostUsd: 0.002,
        steps: [{ step: 1, costUsd: 0.002 }],
        estimate: true,
      }),
    ])
    const step = view.steps[0]
    expect(step?.input).toEqual({ name: "alpha" })
    expect(step?.output).toBe("The note alpha.")
    expect(step?.isError).toBe(false)
    expect(step?.status).toBe("done")
    expect(step?.tokens?.inputTokens).toBe(40)
    expect(step?.costUsd).toBe(0.002)
    expect(view.totalCostUsd).toBe(0.002)
    expect(view.openStep).toBeNull()
    // A run that is not ended reports ended false. A failed or cancelled run
    // keeps its own state.
    expect(play([stored(runStart)]).ended).toBe(false)
    expect(play([end("failed")]).state).toBe("failed")
    expect(play([end("cancelled")]).state).toBe("cancelled")
  })

  test("a tool has the name of the agent definition, not the SDK name", () => {
    // The stored events carry the SDK name. The UI shows `server.tool`.
    const view = play([
      stored({
        seq: 1,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "mcp__demo__read_note",
        toolUseId: "toolu_1",
      }),
      stored({
        seq: 2,
        type: "tool.input",
        step: 2,
        toolName: "mcp__demo__send_mail",
        toolUseId: "toolu_2",
        input: { to: "owner@example.com" },
      }),
      stored({
        seq: 3,
        type: "approval.request",
        step: 2,
        toolName: "mcp__demo__send_mail",
        toolUseId: "toolu_2",
        input: { to: "owner@example.com" },
      }),
      stored({
        seq: 4,
        type: "step.start",
        step: 3,
        kind: "tool",
        toolName: "StructuredOutput",
        toolUseId: "toolu_3",
      }),
    ])
    expect(view.steps.map((s) => s.toolName)).toEqual([
      "demo.read_note",
      "demo.send_mail",
      "StructuredOutput",
    ])
  })

  // Bug: a long command shows no output until it ends, or a reload during
  // the command shows its output two times.
  test("a tool call shows its output while it runs", () => {
    const output = (
      text: string,
      snapshot?: true,
      cut?: true,
    ): RunStreamFrame => ({
      event: "tool.output",
      data: {
        type: "tool.output",
        step: 1,
        toolUseId: "toolu_1",
        text,
        ...(snapshot ? { snapshot } : {}),
        ...(cut ? { cut } : {}),
      },
    })
    const start: RunStreamFrame[] = [
      {
        event: "step.start",
        id: 1,
        data: {
          seq: 1,
          type: "step.start",
          step: 1,
          kind: "tool",
          toolName: "mcp__shell__run",
          toolUseId: "toolu_1",
          output: "terminal",
        },
      },
      {
        event: "tool.input",
        id: 2,
        data: {
          seq: 2,
          type: "tool.input",
          step: 1,
          toolName: "mcp__shell__run",
          toolUseId: "toolu_1",
          input: { command: "bun test" },
          limitSec: 120,
        },
      },
    ]
    const live = play([...start, output("ok 1\n"), output("ok 2\n")])
    expect(live.steps[0]).toMatchObject({
      format: "terminal",
      limitSec: 120,
      liveOutput: "ok 1\nok 2\n",
    })
    expect(live.lastSeq).toBe(2)

    // A client that connects during the call gets the output so far.
    const again = reduceRunView(live, output("ok 1\nok 2\nok 3\n", true))
    expect(again.steps[0]?.liveOutput).toBe("ok 1\nok 2\nok 3\n")

    // Bug: an output of exactly the cap shows the cut line and hides its
    // first line, though nothing is gone.
    const line = `${"x".repeat(99)}\n`
    const full = play([...start, output(line.repeat(LIVE_OUTPUT_CHARS / 100))])
    expect(full.steps[0]?.liveCut).toBe(false)
    const over = reduceRunView(full, output("y\n"))
    expect(over.steps[0]?.liveCut).toBe(true)
    // The cap falls in the middle of the first line, so it is left out.
    expect(over.steps[0]?.liveOutput?.startsWith("x".repeat(99))).toBe(true)
    // Bug: a progress bar adds one line for each state while it runs, or
    // shows a cut mark though nothing is gone.
    const bar: RunStreamFrame = {
      event: "tool.output",
      data: {
        type: "tool.output",
        step: 1,
        toolUseId: "toolu_1",
        text: "ok 1\n50%",
        replace: true,
      },
    }
    expect(reduceRunView(live, bar).steps[0]).toMatchObject({
      liveOutput: "ok 1\n50%",
      liveCut: false,
    })
    // A client that connects later learns the cut from the snapshot.
    const late = play([...start, output(line.repeat(300), true, true)])
    expect(late.steps[0]?.liveCut).toBe(true)
    // A delta after a skip of the runner replaces the output, with a cut.
    const skipped = reduceRunView(live, output("ok 9\n", undefined, true))
    expect(skipped.steps[0]).toMatchObject({
      liveOutput: "ok 9\n",
      liveCut: true,
    })

    // The result holds the output, and a late chunk does not come back.
    const done = [
      stored({
        seq: 3,
        type: "tool.result",
        step: 1,
        toolUseId: "toolu_1",
        isError: false,
        output: "Exit code 0 after 0.1 s.\nok 1\nok 2\nok 3\n",
      }),
      output("late\n"),
    ].reduce(reduceRunView, again)
    expect(done.steps[0]?.liveOutput).toBeNull()
  })

  test("a tool result with no step finds its step by tool use id", () => {
    const view = play([
      stored({
        seq: 1,
        type: "step.start",
        step: 3,
        kind: "tool",
        toolName: "demo.read_note",
        toolUseId: "toolu_9",
      }),
      stored({
        seq: 2,
        type: "tool.result",
        step: null,
        toolUseId: "toolu_9",
        isError: true,
        output: "boom",
      }),
    ])
    expect(view.steps[0]?.output).toBe("boom")
    expect(view.steps[0]?.isError).toBe(true)
  })

  test("an approval request puts the run in the waiting state", () => {
    const view = play([
      stored({
        seq: 1,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "demo.write",
        toolUseId: "toolu_2",
      }),
      stored({
        seq: 2,
        type: "approval.request",
        step: 1,
        toolName: "demo.write",
        toolUseId: "toolu_2",
        input: { body: "x" },
      }),
    ])
    expect(view.state).toBe("waiting")
    // The request says only that the call waits. The stored approval comes
    // with the next event, and only it is an approval.
    expect(view.steps[0]?.approval).toBeNull()
    expect(view.steps[0]?.approvalRequested).toBe(true)
  })

  const twoCalls: RunStreamFrame[] = [
    stored({
      seq: 1,
      type: "step.start",
      step: 1,
      kind: "tool",
      toolName: "mcp__demo__save_note",
      toolUseId: "toolu_1",
    }),
    stored({
      seq: 2,
      type: "step.start",
      step: 2,
      kind: "tool",
      toolName: "mcp__demo__send_mail",
      toolUseId: "toolu_2",
    }),
    stored({
      seq: 3,
      type: "approval.request",
      step: 2,
      toolName: "mcp__demo__send_mail",
      toolUseId: "toolu_2",
      input: { to: "crew@example.com", reason: "The owner asked." },
    }),
    stored({
      seq: 4,
      type: "note",
      id: "note-1",
      text: "The trip moved.",
    }),
    stored({
      seq: 5,
      type: "approval",
      id: "approval-1",
      step: 1,
      toolName: "demo.save_note",
      toolUseId: "toolu_1",
      input: { title: "trip" },
      reason: "To keep the list.",
      question: 'Save the note "trip"?',
      effect: "Writes a note.",
      fields: [{ label: "Title", value: "trip" }],
      body: "pack the tent",
      calls: 1,
      state: "pending",
    }),
    stored({
      seq: 6,
      type: "approval",
      id: "approval-2",
      // No step: the step is found by the tool use id.
      step: null,
      toolName: "demo.send_mail",
      toolUseId: "toolu_2",
      input: { to: "crew@example.com" },
      reason: "The owner asked.",
      question: "Send a mail to crew@example.com?",
      effect: "Sends a mail.",
      fields: [{ label: "To", value: "crew@example.com" }],
      body: null,
      calls: 1,
      state: "pending",
    }),
  ]

  test("each stored approval shows at the step of its call", () => {
    const view = play(twoCalls)
    expect(view.state).toBe("waiting")
    expect(view.steps.map((s) => s.approval)).toEqual([
      {
        id: "approval-1",
        toolName: "demo.save_note",
        toolUseId: "toolu_1",
        input: { title: "trip" },
        state: "pending",
        question: 'Save the note "trip"?',
        effect: "Writes a note.",
        fields: [{ label: "Title", value: "trip" }],
        body: "pack the tent",
        reason: "To keep the list.",
        note: null,
        calls: 1,
        pullRequest: null,
        changes: null,
      },
      {
        id: "approval-2",
        toolName: "demo.send_mail",
        toolUseId: "toolu_2",
        input: { to: "crew@example.com" },
        state: "pending",
        question: "Send a mail to crew@example.com?",
        effect: "Sends a mail.",
        fields: [{ label: "To", value: "crew@example.com" }],
        body: null,
        reason: "The owner asked.",
        note: null,
        calls: 1,
        pullRequest: null,
        changes: null,
      },
    ])
    expect(view.notes).toEqual([{ id: "note-1", text: "The trip moved." }])
  })

  test("an answer changes the state of its approval and takes the notes", () => {
    const view = play([
      ...twoCalls,
      stored({
        seq: 7,
        type: "approval.update",
        id: "approval-2",
        state: "denied",
        note: "The trip moved.\n\nNot now.",
      }),
    ])
    expect(view.steps[0]?.approval?.state).toBe("pending")
    expect(view.steps[1]?.approval).toMatchObject({
      state: "denied",
      note: "The trip moved.\n\nNot now.",
    })
    // The runner gave the notes to the answer.
    expect(view.notes).toEqual([])
    const ended = play(
      [
        stored({
          seq: 8,
          type: "approval.update",
          id: "approval-1",
          state: "not_used",
          note: null,
        }),
      ],
      view,
    )
    expect(ended.steps[0]?.approval?.state).toBe("not_used")
  })

  // The bug: after the last answer, the call row showed its answer while the
  // header said "Waiting" and the composer asked for a note, for one or two
  // frames until the run.start of the resume came.
  test("the last answer of a wait returns the state to running", () => {
    const answer = (seq: number, id: string) =>
      stored({
        seq,
        type: "approval.update",
        id,
        state: "approved",
        note: null,
      })
    const one = play([...twoCalls, answer(7, "approval-2")])
    expect(one.state).toBe("waiting")
    expect(play([answer(8, "approval-1")], one).state).toBe("running")
  })

  // The bug: a call that asked and then was dropped kept its request, so
  // each later answer in the run left the header at "Waiting" until the
  // run.start of the resume.
  test("a dropped call that asked does not keep the wait", () => {
    const view = play([
      stored({
        seq: 1,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "mcp__demo__send_mail",
        toolUseId: "toolu_1",
      }),
      stored({
        seq: 2,
        type: "approval.request",
        step: 1,
        toolName: "mcp__demo__send_mail",
        toolUseId: "toolu_1",
        input: { to: "crew@example.com" },
      }),
      stored({
        seq: 3,
        type: "step.end",
        step: 1,
        kind: "tool",
        status: "dropped",
        durationMs: 0,
      }),
      stored({
        seq: 4,
        type: "step.start",
        step: 2,
        kind: "tool",
        toolName: "mcp__demo__save_note",
        toolUseId: "toolu_2",
      }),
      stored({
        seq: 5,
        type: "approval",
        id: "approval-2",
        step: 2,
        toolName: "demo.save_note",
        toolUseId: "toolu_2",
        input: { title: "trip" },
        reason: null,
        question: 'Save the note "trip"?',
        effect: "Writes a note.",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
      }),
      stored({
        seq: 6,
        type: "approval.update",
        id: "approval-2",
        state: "approved",
        note: null,
      }),
    ])
    expect(view.steps[0]?.approvalRequested).toBe(true)
    expect(view.state).toBe("running")
    expect(view.resumeAsked).toBe(true)
  })

  // The budget asks on the row of the call that it held (askApproval takes
  // the call id). A deny ends the run: the runner cancels it, so the page
  // must not say "Running" until the cancel. An approve resumes it.
  describe("a budget approval on a call row", () => {
    const update = (seq: number, id: string, state: "approved" | "denied") =>
      stored({ seq, type: "approval.update", id, state, note: null })
    const asked = () =>
      play([
        stored({
          seq: 1,
          type: "step.start",
          step: 1,
          kind: "tool",
          toolName: "mcp__demo__save_note",
          toolUseId: "toolu_1",
        }),
        stored({
          seq: 2,
          type: "approval",
          id: "budget-1",
          step: null,
          toolName: "budget",
          toolUseId: "toolu_1",
          input: { budget: "api-cap" },
          reason: null,
          question: "Let this run go on past the API cap?",
          effect: "Deny to stop the run.",
          fields: [],
          body: null,
          calls: 1,
          state: "pending",
        }),
      ])

    test("a deny keeps the wait", () => {
      const budget = asked()
      expect(budget.steps[0]?.approval?.id).toBe("budget-1")
      expect(budget.state).toBe("waiting")
      const denied = play([update(3, "budget-1", "denied")], budget)
      expect(denied.state).toBe("waiting")
      expect(denied.resumeAsked).toBe(false)
    })

    test("an approve ends the wait", () => {
      const approved = play([update(3, "budget-1", "approved")], asked())
      expect(approved.state).toBe("running")
      expect(approved.resumeAsked).toBe(true)
    })
  })

  test("a resumed run.start returns the state to running", () => {
    const waiting = play([
      stored({
        seq: 1,
        type: "approval.request",
        step: null,
        toolName: "demo.write",
        toolUseId: "toolu_2",
        input: {},
      }),
    ])
    expect(waiting.state).toBe("waiting")
    const view = play([stored({ ...runStart, seq: 2, resumed: true })], waiting)
    expect(view.state).toBe("running")
  })

  test("a result is kept, and a deferred result means waiting", () => {
    const result = {
      seq: 7,
      type: "result" as const,
      status: "success" as const,
      subtype: "success",
      stopReason: "end_turn",
      terminalReason: null,
      totalCostUsd: 0.004,
      costIsEstimate: true as const,
      usage: zeroTokens,
      text: "Done.",
      structuredOutput: null,
      errors: [],
    }
    const done = play([stored(result)])
    expect(done.result?.text).toBe("Done.")
    expect(done.result?.status).toBe("success")
    expect(done.totalCostUsd).toBe(0.004)
    const deferred = play([stored({ ...result, status: "deferred" })])
    expect(deferred.state).toBe("waiting")
  })

  test("a steer moves to the step that ends before the model reads it", () => {
    const toolEnd: StoredEvent = {
      seq: 5,
      type: "step.end",
      step: 2,
      kind: "tool",
      status: "done",
      durationMs: 300,
    }
    const view = play([
      stored(runStart),
      stored(textStart),
      stored({
        seq: 3,
        type: "step.start",
        step: 2,
        kind: "tool",
        toolName: "mcp__demo__read_note",
        toolUseId: "toolu_1",
      }),
      stored({ seq: 4, type: "steer", id: "s1", text: "Skip the blogs." }),
      stored(toolEnd),
      stored({ seq: 6, type: "steer.read", id: "s1" }),
      stored({ seq: 7, type: "step.start", step: 3, kind: "text" }),
    ])
    expect(view.steers).toEqual([
      { id: "s1", text: "Skip the blogs.", afterStep: 2, status: "read" },
    ])
    // A steer that the model has not read yet follows the step that came last.
    const next = play([
      stored(runStart),
      stored(textStart),
      stored({
        seq: 3,
        type: "step.end",
        step: 1,
        kind: "text",
        status: "done",
        durationMs: 120,
      }),
      stored({ seq: 4, type: "steer", id: "s1", text: "Skip the blogs." }),
      stored({ seq: 5, type: "step.start", step: 2, kind: "text" }),
      stored({ seq: 6, type: "steer", id: "s2", text: "Use the docs." }),
    ])
    expect(next.steers.map((s) => [s.id, s.afterStep, s.status])).toEqual([
      ["s1", 1, "queued"],
      ["s2", 2, "queued"],
    ])
  })

  test("a removed or a dropped steer keeps its place and says so", () => {
    const view = play([
      stored(runStart),
      stored(textStart),
      stored({ seq: 3, type: "steer", id: "s1", text: "Never mind." }),
      stored({ seq: 4, type: "steer", id: "s2", text: "Too late." }),
      stored({ seq: 5, type: "steer.remove", id: "s1" }),
      stored({ seq: 6, type: "steer.drop", id: "s2" }),
    ])
    expect(view.steers.map((s) => [s.id, s.status, s.afterStep])).toEqual([
      ["s1", "removed", 1],
      ["s2", "dropped", 1],
    ])
    expect(view.lastSeq).toBe(6)
  })

  // Bug: after a Send now, the run page shows the live run as ended, or
  // shows a message that the runner pushed again as read.
  test("a Send now takes back the end of the cut turn, and marks the steers pushed again or held", () => {
    const aborted: StoredEvent = {
      seq: 7,
      type: "result",
      status: "error",
      subtype: "error_during_execution",
      stopReason: null,
      terminalReason: "aborted_streaming",
      totalCostUsd: null,
      costIsEstimate: true,
      usage: zeroTokens,
      text: null,
      structuredOutput: null,
      errors: [],
    }
    const view = play([
      stored(runStart),
      stored(textStart),
      stored({ seq: 3, type: "steer", id: "s1", text: "Use the map." }),
      stored({ seq: 4, type: "steer", id: "s2", text: "And the key." }),
      stored({ seq: 5, type: "steer.read", id: "s1" }),
      stored({ seq: 6, type: "steer", id: "s3", text: "Stop that." }),
      { ...stored(aborted), data: { ...aborted, loggedAt: 7_000 } },
      stored({
        seq: 8,
        type: "steer.now",
        id: "s3",
        cut: "steer",
        resent: ["s1"],
        held: ["s2"],
      }),
    ])
    expect(view.resultEnded).toBe(false)
    expect(view.endedAt).toBeNull()
    expect(view.result).toBeNull()
    expect(view.steers.map((s) => [s.id, s.status, s.cut])).toEqual([
      ["s1", "queued", undefined],
      ["s2", "held", undefined],
      ["s3", "queued", "steer"],
    ])
  })

  test("a note waits for the answer, and the next result takes it", () => {
    const result: StoredEvent = {
      seq: 3,
      type: "result",
      status: "deferred",
      subtype: "success",
      stopReason: "tool_deferred",
      terminalReason: null,
      totalCostUsd: 0.004,
      costIsEstimate: true,
      usage: zeroTokens,
      text: null,
      structuredOutput: null,
      errors: [],
    }
    const waiting = play([
      stored(runStart),
      stored({ seq: 2, type: "steer", id: "s1", text: "Use the docs." }),
      stored(result),
      // The executor turns a steer that the model never read into a note
      // with the same id.
      stored({ seq: 4, type: "note", id: "s1", text: "Use the docs." }),
      stored({ seq: 5, type: "note", id: "n2", text: "And be short." }),
    ])
    expect(waiting.steers).toEqual([])
    expect(waiting.notes).toEqual([
      { id: "s1", text: "Use the docs." },
      { id: "n2", text: "And be short." },
    ])
    const answered = reduceRunView(
      waiting,
      stored({ ...result, seq: 6, status: "success" }),
    )
    expect(answered.notes).toEqual([])
  })

  test("events the view does not show still move the sequence", () => {
    const view = play([
      stored({
        seq: 4,
        type: "rate_limit.sample",
        window: "seven_day",
        utilization: 0.4,
        resetsAt: null,
        status: "allowed",
      }),
    ])
    expect(view.lastSeq).toBe(4)
    expect(view.steps).toEqual([])
  })
})

describe("reduceRunView step clock", () => {
  // The runner sends each stored event with the time that the log took it,
  // and the view counts the duration of a step from that.
  const at = (frame: RunStreamFrame, ms: number): RunStreamFrame =>
    "seq" in frame.data
      ? { ...frame, data: { ...frame.data, loggedAt: ms } }
      : frame
  const toolStart: StoredEvent = {
    seq: 2,
    type: "step.start",
    step: 1,
    kind: "tool",
    toolName: "demo.send_mail",
    toolUseId: "toolu_1",
  }

  test("a step starts at the time of its step.start frame", () => {
    const view = play([
      at(stored(runStart), 1_000),
      at(stored(textStart), 1_500),
      at(delta(1, "Hello"), 1_900),
    ])
    expect(view.steps[0]?.startedAt).toBe(1_500)
    // A step made by tool.input starts at that frame.
    const input = play([
      at(
        stored({
          seq: 1,
          type: "tool.input",
          step: 1,
          toolName: "demo.read_note",
          toolUseId: "toolu_1",
          input: { name: "alpha" },
        }),
        2_000,
      ),
    ])
    expect(input.steps[0]?.startedAt).toBe(2_000)
  })

  // Bug: a step time read 1.6s before a restart of the runner and 1.5s
  // after it, because each event got its time from the moment its frame
  // came, which differs on each load by the delay of the network.
  test("the same events give the same step and turn times on every load", () => {
    const events: [StoredEvent, number][] = [
      [runStart, 10_000],
      [{ ...toolStart, turn: 1 }, 10_000],
      [
        {
          seq: 3,
          type: "tool.input",
          step: 1,
          toolName: "demo.send_mail",
          toolUseId: "toolu_1",
          input: { to: "owner@example.com" },
        },
        10_200,
      ],
      [
        {
          seq: 4,
          type: "tool.result",
          step: 1,
          toolUseId: "toolu_1",
          output: "sent",
          isError: false,
        },
        11_750,
      ],
      [
        {
          seq: 5,
          type: "step.end",
          step: 1,
          kind: "tool",
          status: "done",
          durationMs: 1_750,
        },
        11_750,
      ],
      [{ seq: 6, type: "step.start", step: 2, kind: "text", turn: 2 }, 11_800],
      [
        {
          seq: 7,
          type: "step.end",
          step: 2,
          kind: "text",
          status: "done",
          durationMs: 1_550,
          text: "Done.",
        },
        13_350,
      ],
    ]
    // Two loads: each frame comes a few milliseconds after the runner sent
    // it, and not by the same delay on both.
    const load = (delays: number[]) => {
      const view = play(
        events.map(([event, ms], i) => ({
          ...at(stored(event), ms),
          at: 1_000 + (delays[i] ?? 0),
        })),
      )
      return buildTurns({ view, live: false, now: 60_000, finished: null })
    }
    const first = load([0, 1, 3, 2, 9, 4, 1])
    const second = load([7, 2, 0, 8, 1, 0, 12])
    expect(first.map((t) => t.durationMs)).toEqual([1_800, 1_550])
    expect(first[0]?.calls[0]?.durationMs).toBe(1_550)
    expect(second.map((t) => [t.durationMs, t.calls[0]?.durationMs])).toEqual(
      first.map((t) => [t.durationMs, t.calls[0]?.durationMs]),
    )
  })

  // Bug: the run clock stopped at the result of the main turn while a
  // background subagent still worked, and caught up only at the last result.
  test("the run clock runs on while a background subagent works", () => {
    const result = (seq: number): StoredEvent => ({
      seq,
      type: "result",
      status: "success",
      subtype: "success",
      stopReason: "end_turn",
      terminalReason: null,
      totalCostUsd: null,
      costIsEstimate: true,
      usage: zeroTokens,
      text: null,
      structuredOutput: null,
      errors: [],
    })
    const agents = (seq: number, count: number): StoredEvent => ({
      seq,
      type: "background.agents",
      count,
    })
    const turn = play([
      at(stored(runStart), 1_000),
      at(stored(agents(2, 1)), 2_000),
      at(stored(result(3)), 3_000),
    ])
    // The subagent works, so the clock runs to now.
    expect(turn.endedAt).toBeNull()
    // It ended, and the main loop did not answer: the clock stops there.
    const ended = play([at(stored(agents(4, 0)), 5_000)], turn)
    expect(ended.endedAt).toBe(5_000)
    // The main loop answers the end of the subagent: the clock runs again
    // from the same time, so it does not jump back.
    const answer = play(
      [at(stored({ ...textStart, seq: 5, step: 2 }), 5_100)],
      ended,
    )
    expect(answer.endedAt).toBeNull()
    expect(play([at(stored(result(6)), 7_000)], answer).endedAt).toBe(7_000)
    // A run from before the event stops its clock at the result, as before.
    const old = play([
      at(stored(runStart), 1_000),
      at(stored(result(2)), 3_000),
    ])
    expect(old.endedAt).toBe(3_000)

    // Bug: a runner restart cut the stream before its count-0 event, so
    // the run resumed by recovery kept a live subagent and never stopped.
    const resumed = play(
      [
        at(stored({ ...runStart, seq: 8, resumed: true }), 8_000),
        at(stored(result(9)), 9_000),
      ],
      play([at(stored(agents(7, 1)), 7_500)], answer),
    )
    expect(resumed.endedAt).toBe(9_000)
  })

  // Bug: a step that runs counts from the time of the browser, which need
  // not match the clock of the runner.
  test("a clock frame sets one offset for the clocks that run now", () => {
    const view = play([
      { event: "clock", data: { type: "clock", now: 95_000 }, at: 5_000 },
      at(stored(runStart), 80_000),
    ])
    expect(view.clockOffsetMs).toBe(90_000)
    expect(view.startedAt).toBe(80_000)
  })

  // Bug: the time bar of a command counts the seconds that the model takes
  // to write the input, so it shows the limit as reached while the command
  // still runs.
  test("the call of a tool step starts at its input, waits through an approval, and starts again at a resume", () => {
    const input = at(
      stored({
        seq: 3,
        type: "tool.input",
        step: 1,
        toolName: "demo.send_mail",
        toolUseId: "toolu_1",
        input: { to: "owner@example.com" },
      }),
      6_500,
    )
    const view = play([
      at(stored(runStart), 1_000),
      at(stored(toolStart), 1_500),
      input,
    ])
    expect(view.steps[0]).toMatchObject({
      startedAt: 1_500,
      callStartedAt: 6_500,
    })
    // An approval holds the call, so its bar does not count to the limit
    // while the owner decides.
    const held = play(
      [
        at(
          stored({
            seq: 4,
            type: "approval.request",
            step: 1,
            toolName: "demo.send_mail",
            toolUseId: "toolu_1",
            input: { to: "owner@example.com" },
          }),
          7_000,
        ),
      ],
      view,
    )
    expect(held.steps[0]?.callStartedAt).toBeNull()
    const resumed = play(
      [at(stored({ ...runStart, seq: 5, resumed: true }), 90_000)],
      held,
    )
    expect(resumed.steps[0]?.callStartedAt).toBe(90_000)
  })

  // Bug: a call timer goes back to 0.0s when the command starts. It counted
  // while the model wrote the input.
  test("a call has no timer while the model writes its input, and its timer starts with the command", () => {
    const writing = play([
      at(stored(runStart), 1_000),
      at(stored(toolStart), 1_500),
    ])
    expect(writing.steps.map(callPhase)).toEqual(["writing"])
    const running = play(
      [
        at(
          stored({
            seq: 3,
            type: "tool.input",
            step: 1,
            toolName: "demo.send_mail",
            toolUseId: "toolu_1",
            input: { to: "owner@example.com" },
          }),
          3_500,
        ),
      ],
      writing,
    )
    expect(running.steps.map(callPhase)).toEqual(["running"])
    expect(running.steps[0]?.callStartedAt).toBe(3_500)
  })

  // Bug: a finished call shows its exit code beside a running timer
  // ("exit 0 · 2.1s" and "0.8s"). Its result came one frame before its
  // step.end, so the row still ran, and its time counted from the step start.
  test("a tool result finishes the call at once, with the time of its live timer", () => {
    const view = play([
      at(stored(runStart), 1_000),
      at(stored(toolStart), 1_500),
      at(
        stored({
          seq: 3,
          type: "tool.input",
          step: 1,
          toolName: "demo.send_mail",
          toolUseId: "toolu_1",
          input: { to: "owner@example.com" },
        }),
        3_500,
      ),
      at(
        stored({
          seq: 4,
          type: "tool.result",
          step: 1,
          toolUseId: "toolu_1",
          isError: false,
          output: "Sent.",
        }),
        4_300,
      ),
    ])
    // Each part of the row reads the same state: the status too.
    expect(view.steps.map(callPhase)).toEqual(["finished"])
    expect(view.steps[0]?.status).toBe("done")
    const now = 4_400
    const turns = buildTurns({ view, live: true, now, finished: null })
    const outline = buildOutline({
      turns: turns.map((turn) => ({ turn, failedStep: null })),
      waits: [],
      now,
      live: true,
    })
    const [call] = outline.sections.flatMap((section) => section.calls)
    // The row: from the start of the command, as the live timer counted.
    expect(call?.runMs).toBe(800)
    // The fold line and the long-call bar: from the start of the step.
    expect(call?.ms).toBe(2_800)
  })

  test("two deferrals before one resume make one wait", () => {
    // A budget approval, then the approval of the call itself: the run
    // waits from the first deferral to the resume, and no wait stays open.
    const deferred = (seq: number): StoredEvent => ({
      seq,
      type: "result",
      status: "deferred",
      subtype: "success",
      stopReason: "tool_deferred",
      terminalReason: null,
      totalCostUsd: 0,
      costIsEstimate: true,
      usage: zeroTokens,
      text: "",
      structuredOutput: null,
      errors: [],
    })
    const view = play([
      at(stored(runStart), 1_000),
      at(stored(deferred(3)), 2_000),
      at(stored(deferred(4)), 50_000),
      at(stored({ ...runStart, seq: 5, resumed: true }), 60_000),
    ])
    expect(view.waits).toEqual([{ from: 2_000, to: 60_000 }])
  })

  // The row of a call goes while its approval card shows, and comes back
  // after the answer as a new timer. Its count must come from the stream.
  test("after an approve, the clock of a call counts on from the time it showed", () => {
    const input = (seq: number): RunStreamFrame =>
      stored({
        seq,
        type: "tool.input",
        step: 1,
        toolName: "demo.send_mail",
        toolUseId: "toolu_1",
        input: { to: "owner@example.com" },
      })
    const secs = (view: RunView, now: number) => {
      const start = view.steps[0] && callClockStart(view.steps[0])
      return start == null ? null : Math.floor((now - start) / 1000)
    }
    const running = play([
      at(stored(runStart), 1_000),
      at(stored(toolStart), 1_500),
      at(input(3), 2_000),
    ])
    // The row shows 2s just before the request comes.
    expect(secs(running, 4_600)).toBe(2)
    const held = play(
      [
        at(
          stored({
            seq: 4,
            type: "approval.request",
            step: 1,
            toolName: "demo.send_mail",
            toolUseId: "toolu_1",
            input: { to: "owner@example.com" },
          }),
          4_600,
        ),
      ],
      running,
    )
    expect(secs(held, 30_000)).toBeNull()
    const resumed = play(
      [at(stored({ ...runStart, seq: 5, resumed: true }), 90_000)],
      held,
    )
    expect(secs(resumed, 90_000)).toBe(2)
    expect(secs(resumed, 91_000)).toBe(3)
  })

  test("a resumed run starts the clock of its open step again", () => {
    // The wait for the owner is not part of the step duration (step.end
    // counts from the resume), so the live clock does the same.
    const waiting = play([
      at(stored(runStart), 1_000),
      at(stored(toolStart), 1_500),
      at(
        stored({
          seq: 3,
          type: "approval.request",
          step: 1,
          toolName: "demo.send_mail",
          toolUseId: "toolu_1",
          input: { to: "owner@example.com" },
        }),
        1_600,
      ),
    ])
    const resumed = play(
      [at(stored({ ...runStart, seq: 4, resumed: true }), 90_000)],
      waiting,
    )
    expect(resumed.steps[0]?.startedAt).toBe(90_000)
    // A step that has ended keeps its clock.
    const ended = play([
      at(stored(runStart), 1_000),
      at(stored(textStart), 1_500),
      at(
        stored({
          seq: 3,
          type: "step.end",
          step: 1,
          kind: "text",
          status: "done",
          durationMs: 120,
        }),
        1_620,
      ),
      at(stored({ ...runStart, seq: 4, resumed: true }), 90_000),
    ])
    expect(ended.steps[0]?.startedAt).toBe(1_500)
  })
})

describe("reduceRunView reconnect", () => {
  test("an event with a seq at or below the last one is applied one time", () => {
    const first = play([stored(runStart), stored(textStart)])
    // The runner replays from the id that the client sent. A manual reconnect
    // that passes no id replays the whole log, so every old seq returns.
    const replayed = play([stored(runStart), stored(textStart)], first)
    expect(replayed).toBe(first)
    expect(replayed.steps).toHaveLength(1)
    // A tool input that comes again is not added two times.
    const input = stored({
      seq: 4,
      type: "tool.input",
      step: 1,
      toolName: "t.t",
      toolUseId: "u",
      input: { a: 1 },
    })
    const once = play([input], first)
    expect(play([input], once)).toBe(once)
  })

  test("a replay with new events after the old ones adds only the new", () => {
    const first = play([stored(runStart), stored(textStart)])
    const next = play(
      [
        stored(runStart),
        stored(textStart),
        stored({
          seq: 3,
          type: "step.end",
          step: 1,
          kind: "text",
          status: "done",
          durationMs: 5,
          text: "ok",
        }),
      ],
      first,
    )
    expect(next.lastSeq).toBe(3)
    expect(next.steps).toHaveLength(1)
    expect(next.steps[0]?.text).toBe("ok")
  })
})

describe("reduceRunView deltas", () => {
  const opened = () => play([stored(runStart), stored(textStart)])

  test("a delta appends to the open block", () => {
    const view = play([delta(1, "Hel"), delta(1, "lo")], opened())
    expect(view.steps[0]?.text).toBe("Hello")
    expect(view.openStep).toBe(1)
    // A thinking delta fills a thinking step by the same rule.
    const thinking = play(
      [
        stored({ seq: 1, type: "step.start", step: 1, kind: "thinking" }),
        delta(1, "Hmm", { kind: "thinking.delta" }),
      ],
      initialRunView(),
    )
    expect(thinking.steps[0]?.text).toBe("Hmm")
  })

  test("a delta does not move the sequence", () => {
    const view = play([delta(1, "Hi")], opened())
    expect(view.lastSeq).toBe(2)
  })

  test("a snapshot replaces the text of the block", () => {
    const view = play(
      [
        delta(1, "Hel"),
        delta(1, "Hello wor", { snapshot: true }),
        delta(1, "ld"),
      ],
      opened(),
    )
    expect(view.steps[0]?.text).toBe("Hello world")
  })

  test("a delta after its step ended is ignored", () => {
    const ended = play(
      [
        stored({
          seq: 3,
          type: "step.end",
          step: 1,
          kind: "text",
          status: "done",
          durationMs: 5,
          text: "Final.",
        }),
      ],
      opened(),
    )
    const late = play(
      [delta(1, " late"), delta(1, "All", { snapshot: true })],
      ended,
    )
    expect(late.steps[0]?.text).toBe("Final.")
    expect(late.openStep).toBeNull()
    // A delta for an unknown step, and a text delta for a tool step, change
    // nothing.
    const unknown = play([delta(9, "x")], opened())
    expect(unknown.steps).toHaveLength(1)
    expect(unknown.steps[0]?.text).toBe("")
    const tool = play([
      stored({
        seq: 1,
        type: "step.start",
        step: 1,
        kind: "tool",
        toolName: "a.b",
        toolUseId: "u",
      }),
      delta(1, "x"),
    ])
    expect(tool.steps[0]?.text).toBe("")
  })

  test("step.end text replaces the delta text", () => {
    const view = play(
      [
        delta(1, "Hel"),
        stored({
          seq: 3,
          type: "step.end",
          step: 1,
          kind: "text",
          status: "done",
          durationMs: 5,
          text: "Hello.",
        }),
      ],
      opened(),
    )
    expect(view.steps[0]?.text).toBe("Hello.")
  })
})

describe("reduceRunView cancel", () => {
  test("the cancel marker sets the state and keeps the step it came at", () => {
    const view = play([
      stored(runStart),
      stored({ seq: 2, type: "run.cancel", from: "running", step: 3 }),
    ])
    expect(view.state).toBe("cancelled")
    expect(view.cancelledAtStep).toBe(3)
    expect(view.lastSeq).toBe(2)
  })
})

describe("reduceRunView end", () => {
  // Bug: a run that failed before the runner stopped its open steps showed
  // the cut step as live for good.
  test("end sets the final state and stops the open step", () => {
    const view = play(
      [end("failed")],
      play([stored(runStart), stored(textStart)]),
    )
    expect(view.state).toBe("failed")
    expect(view.ended).toBe(true)
    expect(view.openStep).toBeNull()
    expect(view.steps.map((s) => s.status)).toEqual(["stopped"])
  })
})
