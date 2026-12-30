import { describe, expect, test } from "bun:test"

import {
  activeMs,
  buildTurns,
  callSummary,
  groupTurns,
  placeSteps,
  replyOf,
} from "./turns"

import type { StreamStep } from "./run-stream"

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
    durationMs: null,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
    ...over,
  }
}

const tool = (n: number, name: string, over: Partial<StreamStep> = {}) =>
  step(n, { kind: "tool", toolName: name, output: "ok", ...over })

const tokens = (input: number, output = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
})

const numbers = (turns: StreamStep[][]) =>
  turns.map((t) => t.map((s) => s.step))

describe("groupTurns", () => {
  test("the turn of step.start groups the steps of one model call", () => {
    const steps = [
      step(1, { turn: 1 }),
      tool(2, "kv.get", { turn: 1 }),
      tool(3, "rss.fetch", { turn: 3 }),
      tool(4, "rss.fetch", { turn: 3 }),
      step(5, { turn: 5 }),
    ]
    expect(numbers(groupTurns(steps))).toEqual([[1, 2], [3, 4], [5]])
  })

  // Events from before the runner named the turn.
  test("with no turn, a step that read input tokens starts a turn", () => {
    const steps = [
      step(1, { tokens: tokens(900) }),
      tool(2, "kv.get", { tokens: tokens(0, 40) }),
      tool(3, "rss.fetch", { tokens: tokens(1200) }),
      tool(4, "rss.fetch", { tokens: tokens(0, 30) }),
    ]
    expect(numbers(groupTurns(steps))).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  test("with no tokens, a step after returned tool calls starts a turn", () => {
    const steps = [
      tool(1, "rss.fetch", { openedAt: 0, resultAt: 500 }),
      // It opened while the first call ran: the same model call.
      tool(2, "rss.fetch", { openedAt: 100, resultAt: 900 }),
      // Both calls returned before it opened: a new model call.
      tool(3, "kv.set", { openedAt: 1000, resultAt: 1100 }),
      step(4, { openedAt: 1200 }),
    ]
    expect(numbers(groupTurns(steps))).toEqual([[1, 2], [3], [4]])
  })
})

test("the steps that a retry reused are one turn with no time", () => {
  const steps = [
    tool(1, "rss.fetch", { reused: true, openedAt: 0, resultAt: 0 }),
    tool(2, "rss.fetch", { reused: true, openedAt: 0, resultAt: 0 }),
    tool(3, "kv.set", { reused: true, openedAt: 0, resultAt: 0 }),
    step(4, { turn: 4, openedAt: 1000 }),
  ]
  const turns = buildTurns({
    view: { steps, startedAt: 0, endedAt: 2000, waits: [] },
    live: false,
    now: 2000,
    finished: null,
  })
  expect(numbers(turns.map((t) => t.steps))).toEqual([[1, 2, 3], [4]])
  expect(turns[0]?.title).toBe("Steps 1 to 3, reused")
  expect(turns[0]?.durationMs).toBeNull()
  expect(turns[0]?.calls.map((c) => c.durationMs)).toEqual([null, null])
})

test("the last turn keeps all its text under the result title", () => {
  const turns = buildTurns({
    view: {
      steps: [step(1, { turn: 1, text: "I saved the note." })],
      startedAt: 0,
      endedAt: 1000,
      waits: [],
    },
    live: false,
    now: 1000,
    finished: "Saved the note.",
  })
  expect(turns[0]?.title).toBe('Finished: "Saved the note."')
  expect(turns[0]?.body).toBe("I saved the note.")
})

describe("activeMs", () => {
  test("a wait for the owner does not count", () => {
    const waits = [
      { from: 2000, to: 7000 },
      { from: 9000, to: null },
    ]
    expect(activeMs(0, 10_000, waits)).toBe(4000)
  })

  // The result of an approved call comes before the resume that closes the
  // wait. The call time showed 1.4s for a few frames, then 0.6s once the
  // resume came.
  test("an open wait holds a result that comes before the resume", () => {
    const open = [{ from: 600, to: null }]
    const closed = [{ from: 600, to: 1500 }]
    expect(activeMs(0, 1400, open)).toBe(activeMs(0, 1400, closed))
  })
})

describe("buildTurns", () => {
  // Turn 1 fetches 13 feeds at the same time, turn 2 sends the mail, and
  // the run then waits 30s for an approval before turn 3 ends it.
  const view = {
    startedAt: 0,
    endedAt: 70_000,
    waits: [{ from: 40_000, to: 50_000 }],
    steps: [
      step(1, { turn: 1, openedAt: 0, durationMs: 1000 }),
      ...Array.from({ length: 13 }, (_, i) =>
        tool(2 + i, "rss.fetch", {
          turn: 1,
          openedAt: 1000 + i * 100,
          inputAt: 2000 + i * 100,
          resultAt: 12_000 + i * 100,
          usageAt: i === 12 ? 3300 : null,
          costUsd: 0.001,
          tokens: i === 0 ? tokens(1000, 50) : tokens(0, 10),
        }),
      ),
      step(15, { turn: 15, openedAt: 14_000, usageAt: 30_000 }),
      tool(16, "mail.send", {
        turn: 15,
        openedAt: 30_000,
        inputAt: 31_000,
        resultAt: 60_000,
        costUsd: 0.002,
      }),
      step(17, { turn: 17, openedAt: 61_000, text: "Sent the digest." }),
    ],
  }
  const turns = buildTurns({
    view,
    live: false,
    now: 70_000,
    finished: "Sent the digest with 13 feeds.",
  })

  test("the turns add up to the run, waits left out", () => {
    expect(turns.map((t) => t.durationMs)).toEqual([14_000, 37_000, 9000])
    for (const t of turns) {
      expect((t.modelMs ?? 0) + (t.toolMs ?? 0)).toBe(t.durationMs ?? 0)
    }
  })

  test("calls that ran at the same time count once, by wall time", () => {
    const [fetches] = turns[0]?.calls ?? []
    expect(fetches?.steps).toHaveLength(13)
    expect(fetches?.durationMs).toBe(11_200)
    expect(fetches?.parallel).toBe(true)
    expect(fetches && callSummary(fetches)).toEqual({
      times: true,
      text: "13 ok, in parallel",
    })
    // The model output ends with the usage of its last block.
    expect(turns[0]?.modelMs).toBe(3300)
  })

  test("a call that waited for the owner leaves the wait out", () => {
    expect(turns[1]?.calls[0]?.durationMs).toBe(19_000)
  })

  test("cost, tokens and the title of each turn", () => {
    expect(turns[0]?.costUsd).toBeCloseTo(0.013)
    expect(turns[0]?.inputTokens).toBe(1000)
    expect(turns[0]?.outputTokens).toBe(170)
    expect(turns[0]?.title).toBe("rss.fetch ×13")
    expect(turns[2]?.title).toBe('Finished: "Sent the digest with 13 feeds."')
  })
})

describe("replyOf", () => {
  // Builder run #1 showed no reply: its last turn held only a StructuredOutput
  // call. The run row keeps the sentence cut to 200 characters.
  test("a run that ends with only a StructuredOutput call shows its whole result sentence", () => {
    const sentence = `Opened pull request #18. ${"It adds the network page. ".repeat(8)}`
    const turns = buildTurns({
      view: {
        steps: [
          step(1, { turn: 1, text: "I will open the pull request." }),
          tool(2, "pr.open", { turn: 1 }),
          tool(3, "StructuredOutput", {
            turn: 3,
            input: { sentence, label: "Builder" },
          }),
        ],
        startedAt: 0,
        endedAt: 1000,
        waits: [],
      },
      live: false,
      now: 1000,
      finished: `${sentence.slice(0, 197)}...`,
    })
    const items = turns.map((turn) => ({ turn, failedStep: null }))
    const shown = replyOf(items, false)
    expect(shown.reply).toEqual({ kind: "result", text: sentence.trim() })
    // The StructuredOutput call stays in the timeline with the other calls.
    expect(shown.work.map((t) => t.turn.index)).toEqual([1, 2])
  })
  // Builder run #25 wrote its summary, then handed the result over in the
  // same turn. The reply showed only the one result sentence, and the
  // summary sat in the folded work.
  test("the summary before the result call is the reply", () => {
    const summary =
      "I opened pull request #255.\n\nIt adds the `chat.show` tool."
    const turns = buildTurns({
      view: {
        steps: [
          step(1, { turn: 1, text: "I will open the pull request." }),
          tool(2, "pr.open", { turn: 1 }),
          step(3, { turn: 3, text: summary }),
          tool(4, "StructuredOutput", {
            turn: 3,
            input: { sentence: "Opened pull request #255.", label: "" },
          }),
        ],
        startedAt: 0,
        endedAt: 1000,
        waits: [],
      },
      live: false,
      now: 1000,
      finished: "Opened pull request #255.",
    })
    const items = turns.map((turn) => ({ turn, failedStep: null }))
    const shown = replyOf(items, false)
    expect(shown.reply).toMatchObject({ kind: "turn" })
    expect(shown.reply?.kind === "turn" && shown.reply.item.turn.text).toBe(
      summary,
    )
    expect(shown.work.map((t) => t.turn.index)).toEqual([1])
  })
  // The result schema of the agent can refuse an output that the SDK took.
  // The run row then keeps the first line of the text, and the reply shows
  // the whole text.
  test("the reply shows the text of the run when the runner refused the output", () => {
    const turns = buildTurns({
      view: {
        steps: [
          step(1, { turn: 1, text: "Done." }),
          tool(2, "StructuredOutput", {
            turn: 1,
            input: { sentence: "Opened pull request #18.", label: "" },
          }),
        ],
        startedAt: 0,
        endedAt: 1000,
        waits: [],
      },
      live: false,
      now: 1000,
      finished: "Done.",
    })
    const items = turns.map((turn) => ({ turn, failedStep: null }))
    const shown = replyOf(items, false).reply
    expect(shown?.kind === "turn" && shown.item.turn.text).toBe("Done.")
  })
})

describe("placeSteps", () => {
  const agent = tool(1, "Agent", { toolUseId: "agent-1" })
  const asked = (status: StreamStep["status"]) =>
    tool(2, "Bash", {
      toolUseId: "bash-2",
      parentToolUseId: "agent-1",
      status,
      approvalRequested: true,
    })

  test("a running subagent call that asked for approval shows in the main list", () => {
    expect(
      placeSteps([agent, asked("running")]).main.map((s) => s.step),
    ).toEqual([1, 2])
  })

  // The flag stays on a call that stopped before its approval came.
  test("a subagent call that asked and then stopped stays on its rail", () => {
    expect(placeSteps([agent, asked("error")]).main.map((s) => s.step)).toEqual(
      [1],
    )
  })
})
