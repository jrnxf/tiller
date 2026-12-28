import { describe, expect, test } from "bun:test"

import {
  approvalCards,
  awaitsStoredApproval,
  contextTokens,
  effectLines,
  formatLiveDuration,
  formatStepDuration,
  skillCall,
  stepTokenLabel,
} from "./transcript"

import type { TokenCounts } from "../protocol"
import type { StreamStep } from "./run-stream"

const zeroTokens: TokenCounts = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

function step(n: number, over: Partial<StreamStep> = {}): StreamStep {
  return {
    step: n,
    kind: "text",
    status: "done",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    text: "",
    input: null,
    partialCommand: null,
    commandShownAt: null,
    output: null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: null,
    openedAt: null,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: 1_000,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
    ...over,
  }
}

function tool(n: number, name: string, over: Partial<StreamStep> = {}) {
  return step(n, {
    kind: "tool",
    toolName: name,
    toolUseId: `toolu_${n}`,
    ...over,
  })
}

// Each step is a model turn of its own.
function steps(count: number): StreamStep[] {
  return Array.from({ length: count }, (_, i) => step(i + 1, { turn: i + 1 }))
}

function asked(
  n: number,
  state: NonNullable<StreamStep["approval"]>["state"],
  status: StreamStep["status"],
): StreamStep {
  return tool(n, "demo.save_note", {
    status,
    durationMs: status === "running" ? null : 1_000,
    approval: {
      id: `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`,
      toolName: "demo.save_note",
      toolUseId: `toolu_${n}`,
      input: { title: "trip" },
      state,
      question: "Save the note?",
      effect: "Writes a note.",
      fields: [],
      body: null,
      reason: null,
      note: null,
      calls: 1,
      pullRequest: null,
      changes: null,
    },
  })
}

describe("effectLines", () => {
  test("an effect splits at a sentence or a line break, but not at a dot inside a number", () => {
    expect(
      effectLines("Sends 1 mail to the owner. Nothing else changes."),
    ).toEqual(["Sends 1 mail to the owner.", "Nothing else changes."])
    expect(effectLines("Creates 1 issue\n\n  notifies 2 watchers ")).toEqual([
      "Creates 1 issue",
      "notifies 2 watchers",
    ])
    expect(effectLines(null)).toEqual([])
    expect(effectLines("  ")).toEqual([])
    expect(
      effectLines("Charges $1.50 for v2.1 of the plan. it stays."),
    ).toEqual(["Charges $1.50 for v2.1 of the plan. it stays."])
  })
})

describe("approvalCards", () => {
  test("each call of the turn that waits has a card", () => {
    // The SDK keeps the last deferred call of a turn and drops the others.
    expect(approvalCards(steps(3))).toEqual(new Map())
    const cards = approvalCards([
      step(1),
      asked(2, "pending", "dropped"),
      asked(3, "pending", "running"),
    ])
    expect(cards).toEqual(
      new Map([
        [2, "open"],
        [3, "open"],
      ]),
    )
  })

  test("an answered call keeps its card while the run waits for the others", () => {
    const cards = approvalCards([
      asked(1, "approved", "dropped"),
      asked(2, "denied", "dropped"),
      asked(3, "pending", "running"),
    ])
    expect(cards).toEqual(
      new Map([
        [1, "answered"],
        [2, "answered"],
        [3, "open"],
      ]),
    )
    // After the last answer no card is left.
    expect(
      approvalCards([
        asked(1, "approved", "dropped"),
        asked(2, "approved", "running"),
      ]),
    ).toEqual(new Map())
  })

  test("the calls of an earlier wait have no card", () => {
    const cards = approvalCards([
      // The first wait: the owner answered, and the kept call ran.
      asked(1, "approved", "dropped"),
      asked(2, "approved", "done"),
      step(3),
      // The second wait.
      asked(4, "approved", "dropped"),
      asked(5, "pending", "running"),
    ])
    expect(cards).toEqual(
      new Map([
        [4, "answered"],
        [5, "open"],
      ]),
    )
  })

  test("a call opens its card only with its stored approval", () => {
    // approval.request comes a frame before the stored approval. A card
    // from it flashed "Allow this call?".
    const requested = tool(1, "demo.save_note", {
      status: "running",
      approvalRequested: true,
    })
    expect(approvalCards([requested])).toEqual(new Map())
    expect(awaitsStoredApproval([requested])).toBe(true)
    // A call that the runner approved by itself runs and ends.
    expect(awaitsStoredApproval([{ ...requested, status: "done" }])).toBe(false)
  })

  test("an approval that the end of the run marked has no card", () => {
    expect(
      approvalCards([
        asked(1, "not_used", "dropped"),
        asked(2, "cancelled", "running"),
      ]),
    ).toEqual(new Map())
  })
})

describe("formats", () => {
  test("a final duration has tenths only under 10s", () => {
    expect(formatStepDuration(0)).toBe("0.0s")
    expect(formatStepDuration(240)).toBe("0.2s")
    expect(formatStepDuration(9_940)).toBe("9.9s")
    expect(formatStepDuration(9_960)).toBe("10s")
    expect(formatStepDuration(31_020)).toBe("31s")
    expect(formatStepDuration(59_960)).toBe("1m")
    expect(formatStepDuration(132_400)).toBe("2m 12s")
    expect(formatStepDuration(1_289_000)).toBe("21m 29s")
  })

  test("a live timer counts whole seconds, rounded down", () => {
    expect(formatLiveDuration(0)).toBe("0s")
    expect(formatLiveDuration(999)).toBe("0s")
    expect(formatLiveDuration(1_000)).toBe("1s")
    expect(formatLiveDuration(9_990)).toBe("9s")
    expect(formatLiveDuration(59_999)).toBe("59s")
    expect(formatLiveDuration(60_000)).toBe("1m")
    expect(formatLiveDuration(132_400)).toBe("2m 12s")
  })

  test("the token line of a model call has input and output", () => {
    expect(
      stepTokenLabel({
        ...zeroTokens,
        inputTokens: 2,
        cacheReadTokens: 30_000,
        cacheCreationTokens: 6_898,
        outputTokens: 1_960,
      }),
    ).toEqual({ input: 36_900, text: "36,900 in · 1,960 out" })
    // A later block of the call has output only.
    expect(stepTokenLabel({ ...zeroTokens, outputTokens: 56 })).toEqual({
      input: 0,
      text: "56 out",
    })
    expect(stepTokenLabel(null)).toBeNull()
  })
})

describe("header numbers", () => {
  test("the context is the input of the newest model call", () => {
    expect(contextTokens([])).toBeNull()
    expect(
      contextTokens([
        step(1, {
          tokens: { ...zeroTokens, inputTokens: 2, cacheCreationTokens: 1_561 },
        }),
        tool(2, "demo.read_note", {
          tokens: { ...zeroTokens, outputTokens: 20 },
        }),
        step(3, {
          tokens: {
            ...zeroTokens,
            inputTokens: 2,
            cacheReadTokens: 1_561,
            cacheCreationTokens: 101,
          },
        }),
        step(4, { tokens: { ...zeroTokens, outputTokens: 9 } }),
      ]),
    ).toBe(1_664)
  })
})

// Bug: an escaped `/clear` (spec 5.4) shows as a skill chip, though the model
// got it as plain text.
test("only a skill of the list at the start of the text is a skill call", () => {
  const skills = new Set(["add-note"])
  expect(skillCall("/add-note Buy eggs.", skills)).toEqual({
    name: "add-note",
    rest: "Buy eggs.",
  })
  expect(skillCall("/add-note", skills)).toEqual({ name: "add-note", rest: "" })
  expect(skillCall("/add-note\n  - eggs", skills)).toEqual({
    name: "add-note",
    rest: "\n  - eggs",
  })
  expect(skillCall(" /add-note Buy eggs.", skills)).toBeNull()
  expect(skillCall("/clear", skills)).toBeNull()
  expect(skillCall("/add-notes", skills)).toBeNull()
})
