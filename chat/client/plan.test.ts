import { describe, expect, test } from "bun:test"

import { agentPlan, threadPlan } from "./plan"

import type { StreamStep } from "./run-stream"
import type { ThreadEntry } from "./thread-log"
import type { ThreadTurn } from "./thread-turns"

function call(n: number, toolName: string, input: StreamStep["input"]) {
  return {
    step: n,
    kind: "tool",
    status: "done",
    toolName,
    toolUseId: `toolu_${n}`,
    parentToolUseId: null,
    text: "",
    input,
    partialCommand: null,
    commandShownAt: null,
    output:
      toolName === "TaskCreate" ? `Task #${n} created successfully` : "ok",
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: 1,
    openedAt: n * 1000,
    inputAt: null,
    callStartedAt: null,
    resultAt: n * 1000 + 500,
    usageAt: null,
    durationMs: 500,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
  } satisfies StreamStep
}

const todo = (content: string, status: string) => ({
  content,
  status,
  activeForm: content,
})

describe("agentPlan", () => {
  // The risk: a reader that keeps the first TodoWrite shows a stale plan.
  test("the plan shows the last list after the agent changed it", () => {
    const plan = agentPlan([
      call(1, "TodoWrite", {
        todos: [
          todo("Read the timer", "in_progress"),
          todo("Fix it", "pending"),
        ],
      }),
      call(2, "TodoWrite", {
        todos: [
          todo("Read the timer", "completed"),
          todo("Split the lap", "in_progress"),
          todo("Run the tests", "pending"),
        ],
      }),
    ])
    expect(plan).toEqual({
      items: [
        { subject: "Read the timer", status: "completed" },
        { subject: "Split the lap", status: "in_progress" },
        { subject: "Run the tests", status: "pending" },
      ],
      done: 1,
      current: { subject: "Split the lap", status: "in_progress" },
    })
  })

  test("a task list after a TodoWrite list takes its place", () => {
    const plan = agentPlan([
      call(1, "TodoWrite", { todos: [todo("Old", "pending")] }),
      call(2, "TaskCreate", { subject: "Add the column" }),
      call(3, "TaskCreate", { subject: "Test it" }),
      call(4, "TaskUpdate", { taskId: "2", status: "completed" }),
      call(5, "TaskUpdate", { taskId: "3", status: "in_progress" }),
    ])
    expect(plan?.items.map((item) => item.subject)).toEqual([
      "Add the column",
      "Test it",
    ])
    expect(plan?.done).toBe(1)
    expect(plan?.current?.subject).toBe("Test it")
  })

  test("a deleted task leaves the plan", () => {
    const plan = agentPlan([
      call(1, "TaskCreate", { subject: "Add the column" }),
      call(2, "TaskCreate", { subject: "Drop the table" }),
      call(3, "TaskUpdate", { taskId: "2", status: "deleted" }),
    ])
    expect(plan?.items.map((item) => item.subject)).toEqual(["Add the column"])
  })
})

function turn(
  id: string,
  running: boolean,
  steps: ReturnType<typeof call>[],
): ThreadTurn {
  return {
    id,
    origin: null,
    marker: false,
    startLines: [],
    messages: [],
    steers: [],
    clears: [],
    shown: [],
    sentAt: [],
    branchAt: [],
    copied: false,
    notices: [],
    calls: [],
    steps: steps.map((step) => ({
      step,
      verb: "",
      argument: "",
      ms: 0,
      child: null,
    })),
    running,
    waiting: false,
    workMs: 0,
    endedAt: null,
    fold: null,
    liveStep: null,
    liveOpening: null,
    subagents: [],
    liveIdle: false,
    liveText: false,
    notes: [],
    answer: null,
    lines: [],
    lineEnds: false,
    pullRequests: [],
    reminders: [],
    receipts: [],
    answers: [],
    cut: null,
    failed: null,
    stepEnds: new Map(),
    answerStep: null,
  }
}

function planEntry(
  seq: number,
  turnId: string,
  items: [string, string][],
  note?: string,
): ThreadEntry {
  const event = {
    type: "plan",
    items: items.map(([text, state]) => ({ text, state })),
    ...(note === undefined ? {} : { note }),
  }
  return { seq, at: seq, turn: turnId, event }
}

describe("threadPlan", () => {
  const done = call(1, "TodoWrite", { todos: [todo("Fix it", "completed")] })

  // The risk: a reader that keeps the first plan event, or that prefers the
  // old TodoWrite call, shows a plan that the agent replaced.
  test("the agent's plan shows an old plan after a newer plan event", () => {
    const plan = threadPlan(
      [turn("t1", true, [done])],
      [
        planEntry(1, "t1", [["Old step", "pending"]], "Old note"),
        planEntry(2, "t1", [
          ["Skip the migration", "cancelled"],
          ["Run the tests", "in_progress"],
        ]),
      ],
    )
    expect(plan?.items).toEqual([
      { subject: "Skip the migration", status: "cancelled" },
      { subject: "Run the tests", status: "in_progress" },
    ])
    expect(plan?.note).toBeUndefined()
    expect(plan?.current?.subject).toBe("Run the tests")
  })

  test("a finished plan event hides when its turn ended", () => {
    const entries = [
      planEntry(1, "t1", [
        ["A", "completed"],
        ["B", "cancelled"],
      ]),
    ]
    expect(threadPlan([turn("t1", false, [])], entries)).toBeNull()
    expect(threadPlan([turn("t1", true, [])], entries)).not.toBeNull()
    // A later turn that wrote no plan does not bring it back.
    expect(
      threadPlan([turn("t1", false, []), turn("t2", true, [])], entries),
    ).toBeNull()
  })

  // The risk: a finished plan comes back as soon as the owner sends the
  // next message, and stays pinned for the whole of the new turn.
  test("a finished plan does not come back in the next turn", () => {
    expect(threadPlan([turn("t1", true, [done])])?.done).toBe(1)
    expect(threadPlan([turn("t1", false, [done])])).toBeNull()
    expect(
      threadPlan([turn("t1", false, [done]), turn("t2", true, [])]),
    ).toBeNull()
  })
})
