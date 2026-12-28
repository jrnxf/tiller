import { describe, expect, test } from "bun:test"

import { buildTurns } from "./turns"
import { shownWorkMs, workedMs } from "./work-time"

import type { StreamStep } from "./run-stream"

const HOUR = 3_600_000

/** One Bash call that opens at 0, running, or done at `end`. */
function bash(end: number | null): StreamStep {
  return {
    step: 1,
    kind: "tool",
    status: end === null ? "running" : "done",
    toolName: "Bash",
    toolUseId: "tool-1",
    parentToolUseId: null,
    text: "",
    input: { command: "ls" },
    partialCommand: null,
    commandShownAt: null,
    output: end === null ? null : "ok",
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: 0,
    turn: 1,
    openedAt: 0,
    inputAt: 0,
    callStartedAt: 0,
    resultAt: end,
    usageAt: null,
    durationMs: end,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    ranMs: 0,
    reused: false,
  }
}

/** The turns of the run as the page builds them at an event at `at`. */
function turnsAt(at: number, endedAt: number | null) {
  return buildTurns({
    view: {
      steps: [bash(endedAt)],
      startedAt: 0,
      endedAt,
      waits: [],
    },
    live: endedAt === null,
    now: at,
    finished: null,
  }).map((turn) => ({ turn, failedStep: null }))
}

/**
 * What the header shows at each tick of the page clock while the run is
 * live, then at the end event, as `useRisingMs` keeps its high mark.
 */
function play(ticks: readonly number[], endedAt: number): number[] {
  const live = turnsAt(0, null)
  let high = 0
  const shown: number[] = []
  for (const now of ticks) {
    const ms = shownWorkMs(workedMs(live, now, true), high, true)
    high = ms
    shown.push(ms)
  }
  const ended = turnsAt(endedAt, endedAt)
  shown.push(shownWorkMs(workedMs(ended, endedAt, false), high, false))
  return shown
}

describe("the work time of the header", () => {
  test("the final time from the runner wins after the clock jumps 3h before the end event", () => {
    // A laptop sleep: the page clock jumps from 5s to 3h 5s while the run
    // is live, and the end event comes after it. The run ended at 5.2s.
    const shown = play([1000, 2000, 3000, 4000, 5000, 3 * HOUR + 5000], 5200)
    expect(shown.at(-2)).toBe(3 * HOUR + 5000)
    expect(shown.at(-1)).toBe(5200)
  })

  test("a late end event within the margin does not take the count down", () => {
    // The last tick at 6.1s counts past the end at 5.2s.
    const shown = play([1000, 2000, 3000, 4000, 5000, 6100], 5200)
    expect(shown.at(-1)).toBe(6000)
  })
})
