import { expect, test } from "bun:test"

import { makeAlertWatch } from "./alerts"
import { NO_MARKS } from "./marks"

import type { ThreadListSnapshot } from "./store"

type End = { turn: string; at: number; status?: string; quiet?: true }

const snapshot = (state: string, end: End, since = 0) =>
  ({
    threads: [
      {
        source: "mac",
        summary: {
          id: "t1",
          title: "Watch the deploy",
          state,
          stateSince: since,
          seq: 4,
          lastResult: { status: "success", subtype: "", ...end },
        },
      },
    ],
    needsYou: new Set(state === "waiting" || state === "failed" ? ["t1"] : []),
    openCards: new Map(),
    marks: NO_MARKS,
    sources: [{ loaded: true, config: { key: "mac" } }],
    now: 0,
  }) as unknown as ThreadListSnapshot

const one = { turn: "1", at: 10 }
const waits = snapshot("waiting", one, 21)

const linesOf = (steps: ThreadListSnapshot[]) => {
  const watch = makeAlertWatch()
  return steps.flatMap((step) =>
    // The alert of the card itself is right, and not the matter here.
    watch(step).flatMap(({ line }) => (step === waits ? [] : line)),
  )
}

// Bug: a quiet run alerts the Mac with "Done", and the end from before the card
// of a sub-agent of Codex alerts it again after the card.
test("an end that is no news alerts the Mac with Done", () => {
  const two = { turn: "2", at: 40 }
  const quiet = { ...two, quiet: true } as const
  const [idle, failed] = [snapshot("idle", one), snapshot("failed", one)]
  const runs = snapshot("running", one, 20)
  const cases: [string, ThreadListSnapshot[], string[]][] = [
    ["a new end", [idle, idle, runs, snapshot("idle", two)], ["Done"]],
    ["a quiet run", [idle, idle, runs, snapshot("idle", quiet)], []],
    ["done, then a card", [idle, idle, runs, waits, runs, idle], []],
    ["failed, then a card", [failed, failed, runs, waits, runs, failed], []],
    [
      "a failure after a card",
      [idle, idle, runs, waits, snapshot("failed", two)],
      ["Failed"],
    ],
    // The app opened while the card waited, so it saw no rest before it.
    ["the app opens at the card", [waits, waits, failed], []],
    // The app opened in a turn and missed the rest between it and the card.
    [
      "the app opens in a turn, and a card comes right after its end",
      [runs, runs, snapshot("running", two, 41), snapshot("idle", two)],
      ["Done"],
    ],
    [
      "the app opens at the card of a turn that then fails",
      [waits, waits, snapshot("failed", two)],
      ["Failed"],
    ],
  ]
  for (const [name, steps, lines] of cases) {
    expect([name, linesOf(steps)]).toEqual([name, lines])
  }
})
