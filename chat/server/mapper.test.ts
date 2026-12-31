import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  createEventMapper,
  initialMapperState,
  fieldReader,
  type MapperState,
} from "./mapper"

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"

import type {
  ApprovalRequestEvent,
  PlatformEvent,
  RateLimitSampleEvent,
  ResultEvent,
  StepEndEvent,
  StepStartEvent,
  StoredEvent,
  ToolResultEvent,
} from "../protocol"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")

function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

type Played = { streams: PlatformEvent[][]; events: PlatformEvent[] }

// Plays the streams of one recording in order. Each stream gets a new mapper
// from the saved state of the stream before, as after a defer the process
// ends and the resume starts in a new one. The state goes through JSON, so
// the test also proves that it can be stored.
function play(...names: string[]): Played {
  let state: MapperState | undefined
  let clock = 0
  const streams: PlatformEvent[][] = []
  for (const name of names) {
    const mapper = createEventMapper({ state, now: () => (clock += 10) })
    streams.push(load(name).flatMap((message) => mapper.map(message)))
    state = JSON.parse(JSON.stringify(mapper.state())) as MapperState
  }
  return { streams, events: streams.flat() }
}

function stored(events: PlatformEvent[]): StoredEvent[] {
  return events.filter((e): e is StoredEvent => "seq" in e)
}

function ofType<T extends PlatformEvent["type"]>(
  events: PlatformEvent[],
  type: T,
): Extract<PlatformEvent, { type: T }>[] {
  return events.filter(
    (e): e is Extract<PlatformEvent, { type: T }> => e.type === type,
  )
}

function starts(events: PlatformEvent[]): StepStartEvent[] {
  return ofType(events, "step.start")
}

function ends(events: PlatformEvent[]): StepEndEvent[] {
  return ofType(events, "step.end")
}

function results(events: PlatformEvent[]): ResultEvent[] {
  return ofType(events, "result")
}

function approvals(events: PlatformEvent[]): ApprovalRequestEvent[] {
  return ofType(events, "approval.request")
}

function toolResults(events: PlatformEvent[]): ToolResultEvent[] {
  return ofType(events, "tool.result")
}

function stepCostSum(events: PlatformEvent[]): number {
  return ofType(events, "cost")
    .flatMap((e) => e.steps)
    .reduce((sum, s) => sum + s.costUsd, 0)
}

function finalResult(events: PlatformEvent[]): ResultEvent {
  const last = results(events).at(-1)
  if (!last) throw new Error("no result event")
  return last
}

const recordings: string[][] = [
  ["text"],
  ["thinking"],
  ["tool-call"],
  ["defer-allow.start", "defer-allow.resume"],
  ["defer-deny.start", "defer-deny.resume"],
  ["ask-two.start", "ask-two.resume", "ask-two.resume-2"],
  ["ask-three.start", "ask-three.resume", "ask-three.resume-2"],
  ["error-max-turns"],
  ["mirror-error"],
  ["structured-output"],
]

describe("every recording", () => {
  for (const names of recordings) {
    const label = names[0]?.split(".")[0] ?? "?"

    test(`${label}: sequence numbers count up by one across its streams`, () => {
      const { events } = play(...names)
      const seqs = stored(events).map((e) => e.seq)
      expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    })

    test(`${label}: deltas are not stored and have no sequence number`, () => {
      const { events } = play(...names)
      for (const event of events) {
        if (event.type === "text.delta" || event.type === "thinking.delta") {
          expect(event.stored).toBe(false)
          expect("seq" in event).toBe(false)
        } else {
          expect(typeof (event as StoredEvent).seq).toBe("number")
        }
      }
    })

    test(`${label}: steps count up, and each starts and ends one time`, () => {
      const { events } = play(...names)
      const started = starts(events).map((e) => e.step)
      expect(started).toEqual(started.map((_, i) => i + 1))
      const ended = ends(events).map((e) => e.step)
      expect([...ended].toSorted((a, b) => a - b)).toEqual(started)
    })

    test(`${label}: the step costs sum to the run cost`, () => {
      const { events } = play(...names)
      expect(stepCostSum(events)).toBeCloseTo(
        finalResult(events).totalCostUsd ?? Number.NaN,
        12,
      )
    })

    test(`${label}: every step has token counts and a cost`, () => {
      const { events } = play(...names)
      const steps = starts(events).map((e) => e.step)
      const withUsage = ofType(events, "step.usage").map((e) => e.step)
      const withCost = ofType(events, "cost").flatMap((e) =>
        e.steps.map((s) => s.step),
      )
      expect([...new Set(withUsage)].toSorted((a, b) => a - b)).toEqual(steps)
      expect([...new Set(withCost)].toSorted((a, b) => a - b)).toEqual(steps)
    })
  }
})

describe("text turn", () => {
  const { events } = play("text")
  const result = finalResult(events)

  test("run start holds the model and the init tool list", () => {
    expect(ofType(events, "run.start")).toEqual([
      expect.objectContaining({
        type: "run.start",
        model: "claude-haiku-5-5",
        tools: [],
        resumed: false,
      }),
    ])
  })

  test("one text step, whose deltas join to its stored text", () => {
    expect(starts(events)).toEqual([
      expect.objectContaining({ step: 1, kind: "text" }),
    ])
    const deltas = ofType(events, "text.delta")
    expect(deltas.length).toBe(19)
    const end = ends(events)[0]
    expect(end).toMatchObject({ step: 1, kind: "text", status: "done" })
    expect(deltas.map((d) => d.text).join("")).toBe(end?.text ?? "")
    expect(end?.text).toBe(result.text ?? "")
  })

  test("the result is a success with the cost of the query", () => {
    expect(result).toMatchObject({
      status: "success",
      stopReason: "end_turn",
      terminalReason: "completed",
      totalCostUsd: 0.0002849,
      costIsEstimate: true,
    })
    expect(result.usage).toEqual({
      inputTokens: 1178,
      outputTokens: 83,
      cacheReadTokens: 0,
      cacheCreationTokens: 628,
      thinkingTokens: 0,
    })
  })

  test("the step usage comes from the stream, not the run totals", () => {
    expect(ofType(events, "step.usage")).toEqual([
      expect.objectContaining({
        step: 1,
        inputTokens: 2,
        outputTokens: 65,
        cacheReadTokens: 0,
        cacheCreationTokens: 628,
        thinkingTokens: 0,
      }),
    ])
  })

  test("the step duration comes from the clock", () => {
    let clock = 1_000
    const mapper = createEventMapper({ now: () => clock })
    const timed = load("text").flatMap((message) => {
      const mapped = mapper.map(message)
      // The only time that passes is between the start of a step and its end.
      if (mapped.some((event) => event.type === "step.start")) clock += 250
      return mapped
    })
    expect(ends(timed)[0]?.durationMs).toBe(250)
  })
})

describe("thinking", () => {
  const { events } = play("thinking")

  test("a thinking step, then a text step", () => {
    expect(starts(events).map((e) => [e.step, e.kind])).toEqual([
      [1, "thinking"],
      [2, "text"],
    ])
    expect(ofType(events, "thinking.delta").length).toBe(6)
    expect(ends(events)[0]?.text?.length).toBeGreaterThan(0)
  })

  test("the thinking tokens go to the thinking step, and the result holds them", () => {
    const usage = ofType(events, "step.usage")
    expect(
      usage.map((u) => [u.step, u.outputTokens, u.thinkingTokens]),
    ).toEqual([
      [1, 16, 16],
      [2, 3, 0],
    ])
    // The prompt is read once for the call, so its tokens go to the first step.
    expect(usage.map((u) => u.cacheCreationTokens)).toEqual([639, 0])
    // The result holds the reply and the thinking tokens of the run.
    expect(finalResult(events)).toMatchObject({
      status: "success",
      text: "391",
      totalCostUsd: 0.0002662,
    })
    expect(finalResult(events).usage.thinkingTokens).toBe(16)
  })
})

describe("tool call", () => {
  const { events } = play("tool-call")

  test("a tool step with its input and result, then a text step", () => {
    expect(starts(events)).toEqual([
      expect.objectContaining({
        step: 1,
        kind: "tool",
        toolName: "mcp__demo__read_note",
        toolUseId: "toolu_fixture_01",
      }),
      expect.objectContaining({ step: 2, kind: "text" }),
    ])
    expect(ofType(events, "tool.input")).toEqual([
      expect.objectContaining({
        step: 1,
        toolUseId: "toolu_fixture_01",
        input: { name: "groceries" },
      }),
    ])
    expect(toolResults(events)).toEqual([
      expect.objectContaining({
        step: 1,
        isError: false,
        output: "Note groceries: eggs, milk, bread.",
      }),
    ])
  })

  test("the tool step ends at its result, after the model call ends", () => {
    const types = stored(events).map((e) =>
      e.type === "step.end" || e.type === "step.usage"
        ? `${e.type}:${e.step}`
        : e.type,
    )
    expect(types.indexOf("step.end:1")).toBeGreaterThan(
      types.indexOf("step.usage:1"),
    )
    expect(types.indexOf("step.end:1")).toBe(types.indexOf("tool.result") + 1)
  })

  test("two model calls, so two usage events and one cost event", () => {
    expect(ofType(events, "step.usage").map((u) => u.step)).toEqual([1, 2])
    expect(ofType(events, "cost")).toEqual([
      expect.objectContaining({
        queryCostUsd: 0.00051301,
        totalCostUsd: 0.00051301,
        estimate: true,
      }),
    ])
  })
})

describe("defer, then resume with allow", () => {
  const { streams, events } = play("defer-allow.start", "defer-allow.resume")
  const [start = [], resume = []] = streams

  test("the defer becomes an approval request and a deferred result", () => {
    expect(approvals(start)).toEqual([
      expect.objectContaining({
        step: 1,
        toolName: "mcp__demo__save_note",
        toolUseId: "toolu_fixture_01",
        input: {
          title: "trip",
          body: "pack the tent",
          reason:
            'User asked me to save a note titled "trip" with the body "pack the tent".',
        },
      }),
    ])
    expect(results(start)).toEqual([
      expect.objectContaining({
        status: "deferred",
        terminalReason: "tool_deferred",
      }),
    ])
    expect(ends(start)).toEqual([])
  })

  test("the tool_deferred_unavailable result of the resume is not the end", () => {
    expect(results(resume)).toEqual([
      expect.objectContaining({
        status: "success",
        terminalReason: "completed",
        text: 'I saved the note "trip" with the body "pack the tent."',
      }),
    ])
  })

  test("the resume ends the waiting step with the tool result", () => {
    expect(toolResults(resume)).toEqual([
      expect.objectContaining({
        step: 1,
        toolUseId: "toolu_fixture_01",
        isError: false,
        output: "Saved the note trip.",
      }),
    ])
    expect(ends(resume).map((e) => [e.step, e.status])).toEqual([
      [1, "done"],
      [2, "done"],
    ])
  })

  test("the resume continues the numbers and says it is a resume", () => {
    const lastStartSeq = stored(start).at(-1)?.seq ?? 0
    expect(stored(resume)[0]?.seq).toBe(lastStartSeq + 1)
    expect(starts(resume).map((e) => e.step)).toEqual([2])
    expect(ofType(resume, "run.start")[0]?.resumed).toBe(true)
  })

  test("the run cost is the total of the last result, not a sum of results", () => {
    expect(finalResult(events).totalCostUsd).toBe(0.00039894999999999997)
    const [first, second] = ofType(events, "cost").map((e) => e.queryCostUsd)
    expect(first).toBeCloseTo(0.00034008, 12)
    expect(second).toBeCloseTo(0.00005887, 12)
  })
})

// Bug: after a restart cut a Bash call, the resumed run ran more commands
// while the cut call still showed as running. `claude` gives no result for
// it, and only the call that the owner answered runs at a resume.
test("a call that a restart cut off stops at the first model call of the resume", () => {
  const mapper = createEventMapper({
    state: {
      ...initialMapperState,
      nextSeq: 40,
      nextStep: 9,
      waitingTools: [{ step: 8, toolName: "Bash", toolUseId: "toolu_cut" }],
    },
    now: () => 0,
  })
  const events = load("text").flatMap((message) => mapper.map(message))
  const firstStart = events.findIndex((e) => e.type === "step.start")
  const stop = events.findIndex((e) => e.type === "step.end" && e.step === 8)
  expect(ends(events).filter((e) => e.step === 8)).toEqual([
    expect.objectContaining({ status: "stopped" }),
  ])
  expect(stop).toBeGreaterThan(-1)
  expect(stop).toBeLessThan(firstStart)
})

describe("defer, then resume with deny and a note", () => {
  const { streams } = play("defer-deny.start", "defer-deny.resume")
  const resume = streams[1] ?? []

  test("the model gets the denial with the note of the owner", () => {
    const [denied] = toolResults(resume)
    expect(denied).toMatchObject({ step: 1, isError: true })
    expect(denied?.output).toContain(
      "Note from the owner: not now, the trip is cancelled.",
    )
    expect(ends(resume)[0]).toMatchObject({ step: 1, status: "error" })
  })
})

describe("two ask calls in one turn", () => {
  const { streams, events } = play(
    "ask-two.start",
    "ask-two.resume",
    "ask-two.resume-2",
  )
  const [start = [], resume = [], resume2 = []] = streams

  test("the SDK defers only the last call, the earlier one is dropped", () => {
    expect(starts(start).map((e) => [e.step, e.toolName])).toEqual([
      [1, "mcp__demo__save_note"],
      [2, "mcp__demo__send_mail"],
    ])
    expect(approvals(start)).toEqual([
      expect.objectContaining({ step: 2, toolUseId: "toolu_fixture_02" }),
    ])
    expect(ends(start)).toEqual([
      expect.objectContaining({ step: 1, status: "dropped" }),
    ])
  })

  test("the model calls the dropped tool again with a new id", () => {
    expect(toolResults(resume)[0]).toMatchObject({
      step: 2,
      output: "Sent the mail to crew@example.com.",
    })
    expect(starts(resume).map((e) => [e.step, e.kind, e.toolUseId])).toEqual([
      [3, "thinking", undefined],
      [4, "tool", "toolu_fixture_03"],
    ])
    expect(approvals(resume)).toEqual([
      expect.objectContaining({ step: 4, toolName: "mcp__demo__save_note" }),
    ])
  })

  test("the last resume runs the call and ends the run", () => {
    expect(toolResults(resume2)[0]).toMatchObject({
      step: 4,
      output: "Saved the note trip.",
    })
    expect(starts(resume2).map((e) => [e.step, e.kind])).toEqual([[5, "text"]])
    expect(finalResult(events)).toMatchObject({
      status: "success",
      text: "done",
      totalCostUsd: 0.00062107,
    })
  })
})

describe("three ask calls in one turn", () => {
  const { streams, events } = play(
    "ask-three.start",
    "ask-three.resume",
    "ask-three.resume-2",
  )
  const [start = [], resume = [], resume2 = []] = streams

  test("each stream asks for one approval, at the last call of its turn, and drops the calls before it", () => {
    const asked = (stream: PlatformEvent[]) =>
      approvals(stream).map((e) => [e.step, e.toolName, e.toolUseId])
    expect(asked(start)).toEqual([
      [3, "mcp__demo__add_event", "toolu_fixture_03"],
    ])
    expect(asked(resume)).toEqual([
      [6, "mcp__demo__send_mail", "toolu_fixture_05"],
    ])
    expect(asked(resume2)).toEqual([])
    expect(ends(start).map((e) => [e.step, e.status])).toEqual([
      [1, "dropped"],
      [2, "dropped"],
    ])
    expect(
      ends(resume)
        .filter((e) => e.status === "dropped")
        .map((e) => e.step),
    ).toEqual([5])
  })

  test("the last resume runs the waiting call and the matched one", () => {
    expect(toolResults(resume2).map((e) => [e.step, e.output])).toEqual([
      [6, "Sent the mail to crew@example.com."],
      [7, "Saved the note trip."],
    ])
    expect(finalResult(events)).toMatchObject({
      status: "success",
      text: "done",
      totalCostUsd: 0.0010044900000000002,
    })
  })
})

describe("defer with an open text block", () => {
  test("the text step ends as stopped, as it does at a result with no defer", () => {
    // The text of a model call that the defer cuts off: its block has no stop.
    const open = load("text").slice(0, 5)
    const deferred = load("defer-allow.start").at(-1)
    if (!deferred) throw new Error("no deferred result")
    const mapper = createEventMapper({ now: () => 1_000 })
    const events = [...open, deferred].flatMap((m) => mapper.map(m))
    expect(ends(events)).toEqual([
      expect.objectContaining({ kind: "text", status: "stopped" }),
    ])
    const types = events.map((e) => e.type)
    expect(types.indexOf("step.end")).toBeLessThan(types.indexOf("result"))
  })
})

describe("error result", () => {
  const { events } = play("error-max-turns")

  test("the result is an error with the SDK errors", () => {
    expect(finalResult(events)).toMatchObject({
      status: "error",
      subtype: "error_max_turns",
      terminalReason: "max_turns",
      errors: ["Reached maximum number of turns (1)"],
      text: null,
    })
  })

  test("the tool ran before the limit, so its step is done", () => {
    expect(ends(events)).toEqual([
      expect.objectContaining({ step: 1, kind: "tool", status: "done" }),
    ])
  })
})

describe("mirror error", () => {
  const { events } = play("mirror-error")

  test("each mirror_error message becomes an event", () => {
    expect(ofType(events, "mirror_error")).toEqual([
      expect.objectContaining({
        error: "the fixture store drops every append",
      }),
      expect.objectContaining({
        error: "the fixture store drops every append",
      }),
    ])
    expect(finalResult(events).status).toBe("success")
  })
})

test("a /clear leaves no trace in the log, so nobody sees why the agent forgot", () => {
  const mapper = createEventMapper({ now: () => 0 })
  const reset = {
    type: "conversation_reset",
    trigger: "clear",
    new_conversation_id: "788d2054-c303-4e30-b46b-0b29619c03a1",
    uuid: "788d2054-c303-4e30-b46b-0b29619c03a1",
    session_id: "c30dbf73-84b4-475a-aee3-bec0fddee26a",
  } satisfies SDKMessage
  expect(mapper.map(reset)).toMatchObject([{ type: "context.clear" }])
})

describe("steer", () => {
  test("a steer event gets the next seq number, and the numbers go on", () => {
    const mapper = createEventMapper({ now: () => 0 })
    const messages = load("text")
    const head = messages.slice(0, 2).flatMap((m) => mapper.map(m))
    const queued = mapper.record({
      type: "steer",
      id: "steer-01",
      text: "Make it short.",
    })
    const read = mapper.record({ type: "steer.read", id: "steer-01" })
    const removed = mapper.record({ type: "steer.remove", id: "steer-02" })
    const tail = messages.slice(2).flatMap((m) => mapper.map(m))
    const lastSeq = stored(head).at(-1)?.seq ?? 0
    expect(queued).toEqual({
      type: "steer",
      id: "steer-01",
      text: "Make it short.",
      seq: lastSeq + 1,
    })
    expect(read).toEqual({
      type: "steer.read",
      id: "steer-01",
      seq: lastSeq + 2,
    })
    expect(removed).toEqual({
      type: "steer.remove",
      id: "steer-02",
      seq: lastSeq + 3,
    })
    expect(stored(tail)[0]?.seq).toBe(lastSeq + 4)
    expect(mapper.state().nextSeq).toBe((stored(tail).at(-1)?.seq ?? 0) + 1)
  })
})

describe("structured output", () => {
  const { events } = play("structured-output")

  test("the SDK gives the output through a tool call, and the result holds it", () => {
    expect(starts(events).map((e) => [e.step, e.kind, e.toolName])).toEqual([
      [1, "thinking", undefined],
      [2, "tool", "StructuredOutput"],
    ])
    expect(finalResult(events).structuredOutput).toEqual({
      sentence: expect.any(String),
      label: "Sea weather",
    })
  })
})

// Bug: a step with a price of its own takes an equal part of the cost.
test("the cost of a query goes to its steps by their weight", () => {
  const mapper = createEventMapper({
    now: () => 0,
    costWeight: (tokens) => tokens.outputTokens,
  })
  const events = load("tool-call").flatMap((message) => mapper.map(message))
  const usage = ofType(events, "step.usage")
  const output = usage.reduce((sum, step) => sum + step.outputTokens, 0)
  const total = finalResult(events).totalCostUsd ?? 0
  const costs = ofType(events, "cost").flatMap((event) => event.steps)
  expect(costs).toHaveLength(usage.length)
  for (const [index, { costUsd }] of costs.entries()) {
    const part = (usage[index]?.outputTokens ?? 0) / output
    expect(costUsd).toBeCloseTo(total * part, 10)
  }
})

// Bug: a result with an HTTP status of the model API loses it, and the app
// cannot say why the turn failed.
test("the status of an error of the model API is lost", () => {
  const frames = load("text").map((message) =>
    message.type === "result" && message.subtype === "success"
      ? { ...message, is_error: true, api_error_status: 401 }
      : message,
  )
  const mapper = createEventMapper({ now: () => 0 })
  const events = frames.flatMap((message) => mapper.map(message))
  expect(finalResult(events)).toMatchObject({
    status: "error",
    apiErrorStatus: 401,
  })
})

// Bug: auto mode could not check a call, so Claude Code refused it, and the
// thread gave the first line of the good answer as the cause of the failure.
// Bug: after an outage of the check, the text told the user only to leave auto
// mode, when a second try can be enough.
test.each([
  ["no_verdict", /Bash\. To run them, try again or use/],
  ["no_check_in_session", /Bash\. To run them, use/],
] as const)("a call refused with %s is named", (reason, line) => {
  const frames = load("text").map((message) =>
    message.type === "result" && message.subtype === "success"
      ? {
          ...message,
          is_error: true,
          permission_denials: [
            {
              tool_name: "Bash",
              tool_use_id: "toolu_1",
              tool_input: { command: "touch made" },
              auto_mode_unchecked: reason,
            },
          ],
        }
      : message,
  )
  const mapper = createEventMapper({ now: () => 0 })
  const result = finalResult(frames.flatMap((m) => mapper.map(m)))
  expect(result).toMatchObject({
    status: "error",
    text: expect.any(String),
    errors: [expect.stringMatching(line)],
  })
})

// Bug: Claude Code stopped a turn after ten refused calls, and the thread
// showed its internal diagnostic line as the cause.
test("the cause of a failed turn is not the diagnostic line", () => {
  const diagnostic = "[ede_diagnostic] result_type=user stop_reason=tool_use"
  const frames = load("text").map((message) =>
    message.type === "result" && message.subtype === "success"
      ? {
          ...message,
          subtype: "error_during_execution" as const,
          is_error: true,
          errors: [diagnostic, "Too many refused calls."],
        }
      : message,
  )
  const mapper = createEventMapper({ now: () => 0 })
  const result = finalResult(frames.flatMap((m) => mapper.map(m)))
  expect(result.errors).toEqual(["Too many refused calls.", diagnostic])
})

// Bug: a session that stopped on a failure shows steps after the failure.
test("a model call after the seal opens a step", () => {
  const mapper = createEventMapper({ now: () => 0 })
  const messages = load("tool-call")
  const cut = messages.findIndex((message) => message.type === "user")
  const before = messages
    .slice(0, cut)
    .flatMap((message) => mapper.map(message))
  const open = starts(before).find((step) => step.kind === "tool")
  if (open?.toolUseId === undefined) throw new Error("no tool call is open")

  // The live output of the call goes to its step while it is open.
  expect(mapper.toolOutput(open.toolUseId, "line", true)).toEqual({
    type: "tool.output",
    step: open.step,
    toolUseId: open.toolUseId,
    text: "line",
    cut: true,
    stored: false,
  })
  mapper.seal()
  const after = messages.slice(cut).flatMap((message) => mapper.map(message))
  expect(starts(after)).toEqual([])
  expect(ends(after).map((end) => end.step)).toContain(open.step)
  expect(mapper.toolOutput(open.toolUseId, "late")).toBeNull()
})

// Bug: the stream of a sandbox run comes from the sandbox, and its claimed
// cost and plan windows went into the cost, the budget and the pause of
// the run (M4 6.11). The model proxy gives them.
test("a stream from the sandbox gives no tokens, no cost and no plan sample", () => {
  const mapper = createEventMapper({ now: () => 0, trusted: false })
  const events = load("tool-call").flatMap((message) => mapper.map(message))
  expect(ofType(events, "step.usage")).toEqual([])
  expect(ofType(events, "cost")).toEqual([])
  expect(ofType(events, "rate_limit.sample")).toEqual([])
  expect(results(events).map((e) => e.totalCostUsd)).toEqual([null])
  expect(results(events).map((e) => e.usage.outputTokens)).toEqual([0])
})

// Bug: a Bash call showed an empty bar while the model wrote its command,
// as the mapper dropped the partial input (live run stability, rule 1).
describe("the command of a Bash call while the model writes it", () => {
  const mapper = createEventMapper({ now: () => 0 })
  const events = load("sandbox-builtins").flatMap((message) =>
    mapper.map(message),
  )

  test("its deltas join to the command of the input, a file call sends its whole path once, and no other call sends one", () => {
    const bash = starts(events).filter(
      (e) => e.toolName === "Bash" && e.parentToolUseId === undefined,
    )
    expect(bash.length).toBeGreaterThan(0)
    for (const start of bash) {
      const deltas = ofType(events, "command.delta").filter(
        (d) => d.step === start.step,
      )
      const input = ofType(events, "tool.input").find(
        (e) => e.step === start.step,
      )
      expect(deltas.length).toBeGreaterThan(1)
      expect(deltas.map((d) => d.text).join("")).toBe(
        String(input?.input.command),
      )
      // Each delta says where it starts, so a client that missed one can tell.
      let at = 0
      for (const delta of deltas) {
        expect(delta.at).toBe(at)
        at += delta.text.length
      }
    }
    // A part of a path would lose its front when the folder of the work
    // comes off, so the path goes out once it is complete.
    const files = starts(events).filter(
      (e) =>
        (e.toolName === "Read" ||
          e.toolName === "Edit" ||
          e.toolName === "Write") &&
        e.parentToolUseId === undefined,
    )
    expect(files.length).toBeGreaterThan(0)
    for (const start of files) {
      const input = ofType(events, "tool.input").find(
        (e) => e.step === start.step,
      )
      expect(
        ofType(events, "command.delta")
          .filter((d) => d.step === start.step)
          .map((d) => [d.at, d.text]),
      ).toEqual([[0, String(input?.input.file_path)]])
    }
    const steps = new Set([...bash, ...files].map((e) => e.step))
    expect(
      ofType(events, "command.delta").filter((d) => !steps.has(d.step)),
    ).toEqual([])
  })

  test("one character at a time, the command comes whole, with no half of an escape or a pair", () => {
    const command = 'printf "a\\tb" \u0001é\n echo \\ done 😀'
    const plain = JSON.stringify({ description: "x, y", timeout: 5, command })
    for (const json of [plain, plain.replace("😀", "\\ud83d\\ude00")]) {
      const read = fieldReader("command")
      // One UTF-16 unit at a time, so a pair also comes in two chunks.
      const texts = json.split("").flatMap((unit) => read(unit) || [])
      expect(texts.join("")).toBe(command)
      // With the u flag a pair is one character, so only a half matches.
      expect(texts.filter((text) => /\p{Cs}/u.test(text))).toEqual([])
    }
    // A field inside an object before it is not the field.
    const nested = fieldReader("command")
    expect(nested('{"a": {"command": "x"}, "command": "y"}')).toBe("y")
  })
})

// Bug: the mapper dropped each frame of a subagent, so the run page showed
// an Agent call with nothing of what its subagent did (M4 8, E6).
describe("a subagent in the sandbox", () => {
  const mapper = createEventMapper({ now: () => 0, trusted: false })
  const events = load("sandbox-builtins").flatMap((message) =>
    mapper.map(message),
  )
  const agentCall = "toolu_fixture_07"

  test("its calls are steps under the Agent call, each with its input and result", () => {
    const children = starts(events).filter(
      (e) => e.parentToolUseId === agentCall,
    )
    expect(children.map((e) => [e.kind, e.toolName])).toEqual([
      ["tool", "Glob"],
      ["tool", "Bash"],
    ])
    // A model call of the subagent is no turn of the main model.
    expect(children.map((e) => e.turn)).toEqual([undefined, undefined])
    const ids = children.flatMap((e) =>
      e.kind === "tool" ? [e.toolUseId] : [],
    )
    const inputs = ofType(events, "tool.input").map((e) => e.toolUseId)
    expect(ids.every((id) => inputs.includes(id))).toBe(true)
    const results = toolResults(events)
    for (const id of ids) {
      expect(results.find((e) => e.toolUseId === id)?.step).not.toBeNull()
    }
  })

  // Bug: a frame came again or named a parent that is no call of the run,
  // and the run page showed a call two times or a step under nothing.
  test("a frame that comes again, or whose parent is no call of the run, opens no step", () => {
    const fresh = createEventMapper({ now: () => 0, trusted: false })
    const frames = load("sandbox-builtins")
    const child = frames.find(
      (m) =>
        m.type === "assistant" &&
        m.parent_tool_use_id === agentCall &&
        m.message.content.some((c) => c.type === "tool_use"),
    )
    if (child?.type !== "assistant") {
      throw new Error("no subagent call in fixture")
    }
    const until = frames.indexOf(child)
    const mapped = frames
      .slice(0, until + 1)
      .flatMap((message) => fresh.map(message))
    const opened = starts(mapped).length
    expect(starts(fresh.map(child))).toEqual([])
    expect(opened).toBeGreaterThan(0)
    const renamed = (parent: string) =>
      ({
        ...child,
        uuid: `${child.uuid}-${parent}`,
        parent_tool_use_id: parent,
        // A subagent that this run did not start.
        agent_id: "agent_not_of_run",
        message: {
          ...child.message,
          content: child.message.content.map((c) =>
            c.type === "tool_use" ? { ...c, id: `${c.id}_${parent}` } : c,
          ),
        },
      }) as SDKMessage
    expect(fresh.map(renamed("toolu_not_of_run"))).toEqual([])
    expect(starts(fresh.map(renamed(agentCall))).length).toBeGreaterThan(0)
    // A text frame of a subagent has no call id, so it comes again by uuid.
    const said = {
      ...child,
      uuid: `${child.uuid}-text`,
      message: { ...child.message, content: [{ type: "text", text: "Done." }] },
    } as SDKMessage
    expect(starts(fresh.map(said)).length).toBe(1)
    expect(starts(fresh.map(said))).toEqual([])
  })

  // The fixture with its Agent call in the background.
  function backgroundFrames(): SDKMessage[] {
    return load("sandbox-builtins").map((m) =>
      m.type === "assistant" && m.parent_tool_use_id === null
        ? {
            ...m,
            message: {
              ...m.message,
              content: m.message.content.map((c) =>
                c.type === "tool_use" && c.id === agentCall
                  ? {
                      ...c,
                      input: {
                        ...(c.input as Record<string, unknown>),
                        run_in_background: true,
                      },
                    }
                  : c,
              ),
            },
          }
        : m,
    )
  }

  // Bug: a background Agent call of a subagent was in the saved list, so
  // the resume told the main model about an Agent call that it never made.
  test("the saved state lists no background Agent call of a subagent", () => {
    const nested = load("sandbox-builtins").map((m) =>
      m.type === "assistant" && m.parent_tool_use_id === agentCall
        ? ({
            ...m,
            message: {
              ...m.message,
              content: m.message.content.map((c) =>
                c.type === "tool_use"
                  ? {
                      ...c,
                      name: "Agent",
                      input: { prompt: "go", run_in_background: true },
                    }
                  : c,
              ),
            },
          } as SDKMessage)
        : m,
    )
    const fresh = createEventMapper({ now: () => 0, trusted: false })
    const mapped = nested.flatMap((message) => fresh.map(message))
    expect(
      ofType(mapped, "tool.input").some(
        (e) => e.toolName === "Agent" && e.input.run_in_background === true,
      ),
    ).toBe(true)
    expect(fresh.state().backgroundAgents).toBeUndefined()
  })

  // Maps the fixture up to the first result of a call of the subagent, then
  // the result of the Agent call. Gives the status of the open child call.
  function cutChild(opts: {
    resume?: boolean
    background?: boolean
    /** Ends the subagent with its task_notification, not the Agent result. */
    notified?: boolean
    /** Maps the last result of the main turn before that end. */
    mainEnds?: boolean
    /** Ends the stream before the subagent ends. */
    streamEnds?: boolean
  }) {
    const frames =
      opts.background === true ? backgroundFrames() : load("sandbox-builtins")
    const childResult = frames.findIndex(
      (m) =>
        m.type === "user" &&
        m.parent_tool_use_id === agentCall &&
        Array.isArray(m.message.content) &&
        m.message.content.some((c) => c.type === "tool_result"),
    )
    const agentResult = frames.find(
      (m) =>
        m.type === "user" &&
        Array.isArray(m.message.content) &&
        m.message.content.some(
          (c) => c.type === "tool_result" && c.tool_use_id === agentCall,
        ),
    )
    if (childResult < 0 || agentResult === undefined) {
      throw new Error("no subagent result in fixture")
    }
    let fresh = createEventMapper({ now: () => 0, trusted: false })
    const mapped = frames
      .slice(0, childResult)
      .flatMap((message) => fresh.map(message))
    const child = starts(mapped).find((e) => e.parentToolUseId === agentCall)
    expect(child).toBeDefined()
    if (opts.resume === true) {
      fresh = createEventMapper({
        now: () => 0,
        trusted: false,
        state: fresh.state(),
      })
    }
    if (opts.mainEnds === true) {
      const result = frames.findLast((m) => m.type === "result")
      if (result === undefined) throw new Error("no result in fixture")
      const cut = ends(fresh.map(result)).find((e) => e.step === child?.step)
      if (cut !== undefined) return `${cut.status} at the main result`
    }
    if (opts.streamEnds === true) {
      return ends(fresh.endBackground()).find((e) => e.step === child?.step)
        ?.status
    }
    const end = opts.notified === true ? notification(agentCall) : agentResult
    return ends(fresh.map(end)).find((e) => e.step === child?.step)?.status
  }

  // The frame of `claude` 2.1.332 at the end of a background task, as a real
  // run gave it.
  function notification(toolUseId: string): SDKMessage {
    return {
      type: "system",
      subtype: "task_notification",
      task_id: "a93def8896c0afa76",
      tool_use_id: toolUseId,
      status: "completed",
      output_file: "",
      summary: "done",
      uuid: "00000000-0000-4000-8000-0000000000aa",
      session_id: "00000000-0000-4000-8000-000000000001",
    } as SDKMessage
  }

  // Bug: an Agent call that ended before a call of its subagent had its
  // result left that call running under it, and at a pause it waited.
  test("an Agent call that ends stops the open calls of its subagent", () => {
    expect(cutChild({})).toBe("stopped")
  })

  // Bug: the saved state of a pause lost the parent of a call, so after the
  // resume the end of the Agent call left that call open.
  test("an Agent call that ends after a resume stops the open calls of its subagent", () => {
    expect(cutChild({ resume: true })).toBe("stopped")
  })

  // Bug: a background Agent call gives its result at the start, while its
  // subagent still runs, so its result must not stop the calls under it.
  test("the result of a background Agent call stops no call of its subagent", () => {
    expect(cutChild({ background: true })).toBeUndefined()
  })

  // Bug: the open calls of a background subagent ran on under it after the
  // subagent ended, and at a pause they waited.
  test("the end of a background subagent stops its open calls", () => {
    expect(cutChild({ background: true, notified: true })).toBe("stopped")
  })

  // Bug: the result of the main turn stopped the open calls of a background
  // subagent that still worked, so its Bash call lost its live output.
  test("the result of the main turn stops no call of a background subagent", () => {
    expect(cutChild({ background: true, notified: true, mainEnds: true })).toBe(
      "stopped",
    )
  })

  // Bug: a call of a background subagent that the end of `claude` cut ran on
  // under a run that had ended.
  test("the end of the stream stops the open calls of a background subagent", () => {
    expect(
      cutChild({ background: true, mainEnds: true, streamEnds: true }),
    ).toBe("stopped")
  })

  // Bug: after a resume, the frames of a background subagent mapped to no
  // step, as the mapper did not know its Agent call.
  test("after a resume, the calls of a background subagent still map", () => {
    expect(cutChild({ background: true, resume: true })).toBeUndefined()
    expect(cutChild({ background: true, resume: true, notified: true })).toBe(
      "stopped",
    )
  })

  // Bug: the run clock stopped at the result of the main turn while a
  // background subagent still worked, as the stream said nothing of it.
  test("the count of live background subagents follows their start and end", () => {
    const counts = (events: PlatformEvent[]) =>
      ofType(events, "background.agents").map((e) => e.count)
    const frames = backgroundFrames()
    // The fixture ends the subagent with its task_notification.
    const notified = createEventMapper({ now: () => 0, trusted: false })
    expect(counts(frames.flatMap((m) => notified.map(m)))).toEqual([1, 0])
    // A notification that comes again changes nothing.
    expect(counts(notified.map(notification(agentCall)))).toEqual([])
    expect(counts(notified.endBackground())).toEqual([])
    // The end of `claude` ends a subagent with no notification.
    const end = frames.findIndex(
      (m) => m.type === "system" && m.subtype === "task_notification",
    )
    const cut = createEventMapper({ now: () => 0, trusted: false })
    expect(counts(frames.slice(0, end).flatMap((m) => cut.map(m)))).toEqual([1])
    const last = cut.endBackground()
    expect(counts(last)).toEqual([0])
    // Bug: a subagent that died with `claude` showed as finished.
    expect(ofType(last, "background.agents")[0]?.end).toBe("stopped")
  })

  // Bug: Claude Code starts a subagent in the background with no word of it in
  // the call. The turn ended at once, and the calls of the subagent stopped.
  test("a subagent counts as background when only its task says so", () => {
    const frames = load("sandbox-builtins")
    const start = frames.flatMap((m) =>
      m.type === "system" &&
      m.subtype === "task_started" &&
      m.tool_use_id === agentCall
        ? [m]
        : [],
    )[0]
    if (start === undefined) throw new Error("no subagent task in fixture")
    const { task_id } = start
    const update = {
      type: "system",
      subtype: "task_updated",
      task_id,
      patch: { is_backgrounded: true },
    } as SDKMessage
    const begins: SDKMessage[][] = [
      [{ ...start, is_backgrounded: true }],
      // A subagent that held its call goes to the background later.
      [start, update],
    ]
    for (const begin of begins) {
      const fresh = createEventMapper({ now: () => 0 })
      const agents = (messages: SDKMessage[]) =>
        ofType(
          messages.flatMap((m) => fresh.map(m)),
          "background.agents",
        ).map((e) => e.ids)
      agents(frames.slice(0, frames.indexOf(start)))
      expect(agents(begin)).toEqual([[agentCall]])
      expect(fresh.state().backgroundAgents).toEqual([agentCall])
      const ended = { ...notification(agentCall), task_id } as SDKMessage
      expect(agents([ended])).toEqual([[]])
      // A message starts it again: the task names the call of the message,
      // and the steps still name the Agent call.
      const message = "toolu_message"
      const again = { ...start, is_backgrounded: true, tool_use_id: message }
      expect(agents([again])).toEqual([[agentCall]])
      const last = { ...notification(message), task_id } as SDKMessage
      expect(agents([last])).toEqual([[]])
    }
  })

  // Bug: a message in a later turn started a subagent again, and none of its
  // steps showed, as they name the Agent call of the earlier turn.
  test("a subagent that a later turn starts again has its steps under the message", () => {
    const frames = load("sandbox-builtins")
    const task_id = "agent_1"
    const message = "toolu_message"
    // The frames of the subagent carry its task id (claude 2.1.353).
    const child = frames.flatMap((m) =>
      "parent_tool_use_id" in m && m.parent_tool_use_id === agentCall
        ? [{ ...m, agent_id: task_id } as SDKMessage]
        : [],
    )
    const call = frames.flatMap((m) =>
      m.type === "assistant" &&
      m.message.content.some((c) => c.type === "tool_use" && c.id === agentCall)
        ? [
            {
              ...m,
              message: {
                ...m.message,
                content: [
                  {
                    type: "tool_use",
                    id: message,
                    name: "SendMessage",
                    input: { to: task_id, message: "Look again." },
                  },
                ],
              },
            } as SDKMessage,
          ]
        : [],
    )
    const again = {
      type: "system",
      subtype: "task_started",
      task_type: "local_agent",
      task_id,
      tool_use_id: message,
      is_backgrounded: true,
    } as SDKMessage
    const later = createEventMapper({ now: () => 0 })
    const steps = starts(
      [...call, again, ...child].flatMap((m) => later.map(m)),
    ).flatMap((e) =>
      e.kind === "tool" && e.toolUseId !== message
        ? [[e.toolName, e.parentToolUseId]]
        : [],
    )
    expect(steps).toEqual([
      ["Glob", message],
      ["Bash", message],
    ])
  })

  // Bug: a background Agent call that failed (a denial or bad input) starts
  // no subagent and gets no notification, so the clock ran to the end.
  test("a background Agent call that fails counts no live subagent", () => {
    const counts = (events: PlatformEvent[]) =>
      ofType(events, "background.agents").map((e) => e.count)
    const frames = backgroundFrames()
    const call = frames.findIndex(
      (m) =>
        m.type === "assistant" &&
        m.message.content.some(
          (c) => c.type === "tool_use" && c.id === agentCall,
        ),
    )
    const failed = {
      type: "user",
      parent_tool_use_id: null,
      session_id: "00000000-0000-4000-8000-000000000001",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: agentCall,
            is_error: true,
            content: "denied",
          },
        ],
      },
    } as SDKMessage
    const fresh = createEventMapper({ now: () => 0, trusted: false })
    const mapped = [...frames.slice(0, call + 1), failed].flatMap((m) =>
      fresh.map(m),
    )
    expect(counts(mapped)).toEqual([1, 0])
    expect(counts(fresh.endBackground())).toEqual([])
  })

  test("the steps of the main loop have no parent, and each step ends", () => {
    const top = starts(events).filter((e) => e.parentToolUseId === undefined)
    expect(top.map((e) => e.toolName).filter(Boolean)).toEqual([
      "Glob",
      "Grep",
      "Read",
      "Edit",
      "Write",
      "Skill",
      "Agent",
      "Bash",
      "Bash",
    ])
    const started = starts(events).map((e) => e.step)
    expect(started).toEqual(started.map((_, i) => i + 1))
    expect(
      ends(events)
        .map((e) => e.step)
        .toSorted((a, b) => a - b),
    ).toEqual(started)
  })
})

describe("rate-limit sample", () => {
  const base = {
    type: "rate_limit_event",
    uuid: "00000000-0000-4000-8000-000000000001",
    session_id: "00000000-0000-4000-8000-000000000002",
  }

  function sample(info: Record<string, unknown>): RateLimitSampleEvent[] {
    const mapper = createEventMapper({ now: () => 0 })
    const message = { ...base, rate_limit_info: info } as SDKMessage
    return ofType(mapper.map(message), "rate_limit.sample")
  }

  test("the typed utilization comes first", () => {
    const events = sample({
      status: "allowed",
      rateLimitType: "seven_day",
      utilization: 0.5,
      resetsAt: 100,
      unifiedWindows: { seven_day: { utilization: 0.4, resetsAt: 200 } },
    })
    expect(events).toEqual([
      expect.objectContaining({
        window: "seven_day",
        utilization: 0.5,
        resetsAt: 100,
      }),
    ])
  })

  test("each window of unifiedWindows gives a sample", () => {
    const events = sample({
      status: "allowed",
      unifiedWindows: {
        five_hour: { utilization: 0.1, resetsAt: 10, status: "allowed" },
        seven_day: { utilization: 0.2, resetsAt: 20, status: "allowed" },
      },
    })
    expect(events.map((e) => [e.window, e.utilization, e.resetsAt])).toEqual([
      ["five_hour", 0.1, 10],
      ["seven_day", 0.2, 20],
    ])
  })

  test("no value gives a sample with no utilization", () => {
    expect(sample({ status: "allowed" })).toEqual([
      expect.objectContaining({ window: null, utilization: null }),
    ])
  })
})

// The bug: the mapper dropped the hunks of an Edit result, so a diff of the
// call had no line numbers, and a note could not name a line of the file.
describe("the diff of an edit result", () => {
  const mapper = createEventMapper({ now: () => 0 })
  const events = load("sandbox-builtins").flatMap((message) =>
    mapper.map(message),
  )
  const resultOf = (tool: string) => {
    const start = starts(events).find((e) => e.toolName === tool)
    const id = start?.kind === "tool" ? start.toolUseId : undefined
    return toolResults(events).find((e) => e.toolUseId === id)
  }

  test("an Edit result keeps its hunks with the line numbers of both files, and a new file gives none", () => {
    expect(resultOf("Edit")?.diff).toBe(
      [
        "@@ -1,3 +1,3 @@",
        " export function sum(a: number, b: number): number {",
        "-  return a - b",
        "+  return a + b",
        " }",
        "",
      ].join("\n"),
    )
    // A Write of a new file has no hunks: its input holds the whole file.
    const write = resultOf("Write")
    expect(write).toBeDefined()
    expect(write && "diff" in write).toBe(false)
  })

  /** The result of the Edit of the recording, with `toolUseResult` in its place. */
  const editResultWith = (toolUseResult: unknown) => {
    const frames = load("sandbox-builtins")
    const at = frames.findIndex(
      (m) =>
        m.type === "user" &&
        JSON.stringify(m.tool_use_result ?? null).includes("structuredPatch"),
    )
    const edit = frames[at]
    if (edit?.type !== "user") throw new Error("no Edit result")
    frames[at] = { ...edit, tool_use_result: toolUseResult }
    const fresh = createEventMapper({ now: () => 0 })
    const all = frames.flatMap((message) => fresh.map(message))
    const start = starts(all).find((e) => e.toolName === "Edit")
    const id = start?.kind === "tool" ? start.toolUseId : undefined
    return toolResults(all).find((e) => e.toolUseId === id)
  }

  // `claude` writes a leading tab of a hunk line as two spaces, and reads
  // CRLF as LF. A note on the diff copies its lines, so they must be the
  // lines of the file.
  test("a diff keeps the tabs of the file, and no CR", () => {
    const edit = editResultWith({
      filePath: "/work/repo/src/f.go",
      oldString: "\treturn 1",
      newString: "\treturn 2\n\t// two",
      originalFile: "func f() int {\n\treturn 1\n}\n",
      replaceAll: false,
      structuredPatch: [
        {
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 4,
          lines: [
            " func f() int {",
            "-  return 1",
            "+  return 2",
            "+  // two",
            " }",
          ],
        },
      ],
    })
    expect(edit?.diff).toBe(
      "@@ -1,3 +1,4 @@\n func f() int {\n-\treturn 1\n+\treturn 2\n+\t// two\n }\n",
    )
    const write = editResultWith({
      type: "update",
      filePath: "/work/repo/a.txt",
      content: "a\r\n\tB\r\nc\r\n",
      originalFile: "a\r\n\tb\r\nc\r\n",
      structuredPatch: [
        {
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 3,
          lines: [" a", "-  b", "+  B", " c"],
        },
      ],
    })
    expect(write?.diff).toBe("@@ -1,3 +1,3 @@\n a\n-\tb\n+\tB\n c\n")
  })

  // A cut keeps the start and the end of a string: a cut diff would show
  // wrong line numbers, so a long diff is left out.
  test("a diff over the cap is left out, not cut", () => {
    // 400 lines of 101 bytes: over 32,000 bytes.
    const lines = Array.from({ length: 400 }, () => `+${"x".repeat(99)}`)
    const result = editResultWith({
      structuredPatch: [
        { oldStart: 1, oldLines: 0, newStart: 1, newLines: 400, lines },
      ],
    })
    expect(result).toBeDefined()
    expect(result && "diff" in result).toBe(false)
  })
})
