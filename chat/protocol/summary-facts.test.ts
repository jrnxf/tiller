// The summary facts of a log (thread protocol issue 10).
import { expect, test } from "bun:test"

import { SUBAGENTS_MAX, summaryFactsOf, type Entry } from "."

// Bug: a later cancel with no cause kept the cause of an earlier cancel of
// the same turn, so the row named a stop that the last cancel did not have.
test("a later cancel with no cause keeps the cause of an earlier one", () => {
  const turn = "turn-1"
  const entries: Entry[] = [
    { seq: 1, at: 1_000, event: { type: "user.message", text: "a" } },
    {
      seq: 2,
      at: 2_000,
      turn,
      event: { type: "run.cancel", from: "running", step: null, cause: "stop" },
    },
    {
      seq: 3,
      at: 3_000,
      turn,
      event: { type: "run.cancel", from: "running", step: null },
    },
    {
      seq: 4,
      at: 4_000,
      turn,
      event: {
        type: "result",
        status: "error",
        subtype: "error_during_execution",
      },
    },
  ]
  const { lastResult } = summaryFactsOf(entries)
  expect(lastResult).toMatchObject({ turn, cancelled: true, at: 4_000 })
  expect(lastResult).not.toHaveProperty("cause")
})

// Bug: the `result` of a stopped turn came while the card of a sub-agent was
// open. The end of the card dropped it, so the thread read "Failed", from the
// turn before the stopped one.
test("the end of a card loses the late result of the turn before it", () => {
  const failed = {
    type: "result",
    status: "error",
    subtype: "error_during_execution",
  } as const
  const rows: [string, object][] = [
    ["t1", { type: "user.message", text: "a" }],
    ["t1", failed],
    ["t2", { type: "user.message", text: "b" }],
    ["t2", { type: "run.cancel", from: "running", step: null }],
    ["t3", { type: "run.start", origin: "approval" }],
    ["t3", { type: "approval", id: "p1", toolName: "Bash", input: {} }],
    ["t2", failed],
    ["t3", { type: "approval.update", id: "p1", state: "approved" }],
    ["t3", { type: "result", status: "success", subtype: "success" }],
  ]
  const entries = rows.map(
    ([turn, event], index) =>
      ({ seq: index + 1, at: index, turn, event }) as Entry,
  )
  const { lastResult } = summaryFactsOf(entries)
  expect(lastResult).toMatchObject({ turn: "t2", cancelled: true, at: 6 })
})

// Thread protocol issue 16 asked for a sum of `result.totalCostUsd`, but it
// is a running total of the session, so the sum counts each cost again.
test("the spend sums the cost of each query, not the running total", () => {
  // Three queries of $1: the running totals are $1, $2 and $3, and a sum of
  // them would say $6. A call of a subagent, a text and the call of a
  // question card are no steps, as in the folds of the turns.
  const events: Entry["event"][] = [
    { type: "step.start", step: 1, kind: "thinking" },
    {
      type: "step.end",
      step: 1,
      kind: "thinking",
      status: "done",
      durationMs: 1,
      text: "Plan",
    },
    {
      type: "step.start",
      step: 2,
      kind: "tool",
      toolName: "Bash",
      toolUseId: "t1",
    },
    {
      type: "step.start",
      step: 3,
      kind: "tool",
      toolName: "Bash",
      toolUseId: "t2",
      parentToolUseId: "t1",
    },
    { type: "step.start", step: 4, kind: "text" },
    {
      type: "step.start",
      step: 5,
      kind: "tool",
      toolName: "AskUserQuestion",
      toolUseId: "q1",
    },
    {
      type: "question",
      id: "q",
      step: 5,
      toolUseId: "q1",
      questions: [],
      state: "pending",
    },
    ...[1, 2, 3].map((total) => ({
      type: "cost" as const,
      queryCostUsd: 1,
      totalCostUsd: total,
      steps: [],
      estimate: true as const,
    })),
  ]
  const entries = events.map((event, i) => ({ seq: i + 1, at: i, event }))
  expect(summaryFactsOf(entries).spent).toEqual({ usd: 3, steps: 2 })
  expect(summaryFactsOf([]).spent).toEqual({ usd: null, steps: 0 })
})

/** The log of one turn, one second for each entry. */
function turnOf(events: Entry["event"][], turn = "turn-1"): Entry[] {
  return events.map((event, index) => ({
    seq: index + 1,
    at: (index + 1) * 1_000,
    turn,
    event,
  }))
}

const agentStart = (step: number, id: string): Entry["event"] => ({
  type: "step.start",
  step,
  kind: "tool",
  toolName: "Agent",
  toolUseId: id,
})
const agentInput = (step: number, id: string): Entry["event"] => ({
  type: "tool.input",
  step,
  toolName: "Agent",
  toolUseId: id,
  input: { description: "Check the spec", prompt: "…" },
})
const agentEnd = (step: number): Entry["event"] => ({
  type: "step.end",
  step,
  kind: "tool",
  status: "done",
  durationMs: 1,
})

// Bug: a subagent that ended still shows as working in the tree, or each
// tool call of a subagent shows as a subagent of its own.
test("an Agent call is one subagent, from its start to its end", () => {
  const { subagents } = summaryFactsOf(
    turnOf([
      agentStart(1, "a"),
      agentInput(1, "a"),
      { ...agentStart(2, "nested"), parentToolUseId: "a" } as Entry["event"],
      agentEnd(2),
      agentEnd(1),
    ]),
  )
  expect(subagents).toEqual({
    total: 1,
    list: [
      {
        id: "a",
        title: "Check the spec",
        seq: 1,
        startedAt: 1_000,
        endedAt: 5_000,
      },
    ],
  })
})

// Bug: a background subagent shows as finished while it still works.
test("a background subagent ends at the event that no longer names it", () => {
  const log = turnOf([
    agentStart(1, "a"),
    { type: "background.agents", count: 1, ids: ["a"] },
    agentInput(1, "a"),
    agentEnd(1),
    { type: "background.agents", count: 0, ids: [] },
  ])
  expect(summaryFactsOf(log.slice(0, 4)).subagents?.list[0]).not.toHaveProperty(
    "endedAt",
  )
  const ended = summaryFactsOf(log).subagents?.list[0]
  expect(ended).toMatchObject({ endedAt: 5_000 })
  expect(ended).not.toHaveProperty("end")
})

// Bug: a background subagent that failed or was cut shows as finished.
test("a background subagent keeps the end that its event names", () => {
  const { subagents } = summaryFactsOf(
    turnOf([
      agentStart(1, "a"),
      { type: "background.agents", count: 1, ids: ["a"] },
      agentEnd(1),
      { type: "background.agents", count: 0, ids: [], end: "error" },
    ]),
  )
  expect(subagents?.list[0]).toMatchObject({ endedAt: 4_000, end: "error" })
})

// Bug: the subagent of a turn that the owner stopped spins for good.
test("a stop of the turn ends its subagent as stopped", () => {
  const { subagents } = summaryFactsOf(
    turnOf([
      agentStart(1, "a"),
      { type: "run.cancel", from: "running", step: 1 },
    ]),
  )
  expect(subagents?.list[0]).toMatchObject({ endedAt: 2_000, end: "stopped" })
})

// Bug: the runner writes the end of a cut turn at its next start, so the
// Timeline showed 10h of work for a subagent that a stop cut after 3s.
test("a subagent of a cut turn ends when the runner stopped, not when it started again", () => {
  const night = 36_000_000
  const endOf = (stop: { stoppedAt?: number }) => {
    const log = turnOf([
      agentStart(1, "a"),
      agentInput(1, "a"),
      { ...agentStart(2, "nested"), parentToolUseId: "a" } as Entry["event"],
      { type: "steer.drop", id: "s1" },
      {
        type: "result",
        status: "error",
        subtype: "runner_restart_resume",
        terminalReason: "runner_restart",
        ...stop,
      },
    ]).map((entry, index) => (index < 3 ? entry : { ...entry, at: night }))
    const { subagents, lastResult } = summaryFactsOf(log)
    // The bar of the thread ends with its turn.
    expect(lastResult).toMatchObject({
      at: night,
      cutAt: subagents?.list[0]?.endedAt,
    })
    return subagents?.list[0]
  }
  // After a crash the last work counts, here an entry of the subagent.
  expect(endOf({})).toMatchObject({ endedAt: 3_000, end: "stopped" })
  expect(endOf({ stoppedAt: 7_000 })).toMatchObject({ endedAt: 7_000 })
})

// Bug: a long thread makes each message of the list grow with no limit.
test("the list holds the newest subagents, and the total counts each one", () => {
  const { subagents } = summaryFactsOf(
    turnOf(
      Array.from({ length: SUBAGENTS_MAX + 1 }, (_, index) =>
        agentStart(index + 1, `call-${index}`),
      ),
    ),
  )
  expect(subagents?.total).toBe(SUBAGENTS_MAX + 1)
  expect(subagents?.list).toHaveLength(SUBAGENTS_MAX)
  expect(subagents?.list[0]?.id).toBe("call-1")
})

// Bug: Claude wrote two commands in one message and ran the first one. The
// row of the list named the second one, which only waited.
test("the row names the command that runs, not the one that waits", () => {
  const input = (step: number, command: string): Entry["event"] => ({
    type: "tool.input",
    step,
    toolName: "Bash",
    toolUseId: `call-${step}`,
    input: { command },
  })
  const start = (step: number): Entry["event"] => ({
    type: "tool.start",
    step,
    toolUseId: `call-${step}`,
  })
  const result = (step: number): Entry["event"] => ({
    type: "tool.result",
    step,
    toolUseId: `call-${step}`,
    isError: false,
    output: "",
  })
  const named = (events: Entry["event"][]) => {
    const { latestEvent } = summaryFactsOf(turnOf(events))
    return latestEvent?.kind === "tool" ? latestEvent.arg : null
  }
  const both = [input(1, "make shop"), start(1), input(2, "make links")]
  expect(named(both)).toBe("make shop")
  expect(named([...both, result(1), start(2)])).toBe("make links")
  // Both run, and the newer one ends first.
  expect(named([...both, start(2), result(2)])).toBe("make shop")
  // An agent with no `tool.start` names each call at its input.
  expect(named([input(1, "make shop"), input(2, "make links")])).toBe(
    "make links",
  )
})
