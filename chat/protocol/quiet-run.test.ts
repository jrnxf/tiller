import { expect, test } from "bun:test"

import {
  EMPTY_QUIET_FOLD,
  foldQuiet,
  quietReason,
  quietTurn,
  runnerLineId,
  silentTurns,
} from "./quiet-run"

import type { Entry } from "./thread"

type Row = [turn: string, event: Entry["event"]]

const logOf = (rows: Row[]) =>
  rows.map(([turn, event], at): Entry => ({ seq: at + 1, at, turn, event }))

const from = {
  kind: "automation",
  automation: "a1",
  name: "Watch",
  run: "r1",
  quiet: true,
}
const start: Row = ["t1", { type: "user.message", text: "Watch.", from }]
const quiet: Row = ["t1", { type: "automation.quiet", reason: "Nothing new." }]
const result = (turn: string, status: string, subtype = status): Row => [
  turn,
  { type: "result", status, subtype },
]
const done = result("t1", "success")
const resumed: Row = ["t2", { type: "run.start", resumed: true }]
const cut = result("t1", "error", "runner_restart_resume")

// Bug: the owner never hears of a run that failed, or that asked them, since
// its agent called `quiet` first.
test("a failed run that called quiet shows as quiet", () => {
  const cases: [name: string, rows: Row[], quiet: boolean][] = [
    ["nothing to report", [start, quiet, done], true],
    ["no call", [start, done], false],
    ["still works", [start, quiet], false],
    ["failed", [start, quiet, result("t1", "error")], false],
    [
      "asked, with an answer",
      [
        start,
        ["t1", { type: "approval", id: "p1" }],
        ["t1", { type: "approval.update", id: "p1", state: "approved" }],
        quiet,
        done,
      ],
      false,
    ],
    ["stopped", [start, quiet, ["t1", { type: "run.cancel" }], done], false],
    [
      "the owner wrote in it",
      [start, ["t1", { type: "steer", id: "s1", text: "And?" }], quiet, done],
      false,
    ],
    [
      "a restart cut it after the call",
      [start, quiet, cut, resumed, result("t2", "success")],
      true,
    ],
    [
      "a restart cut it after an ask",
      [
        start,
        ["t1", { type: "question", id: "q1" }],
        quiet,
        cut,
        resumed,
        result("t2", "success"),
      ],
      false,
    ],
    [
      "a background task ended later, with news",
      [
        start,
        quiet,
        done,
        ["t2", { type: "run.start", resumed: false, origin: "task" }],
        result("t2", "success"),
      ],
      false,
    ],
  ]
  for (const [name, rows, expected] of cases) {
    const fold = logOf(rows).reduce(foldQuiet, EMPTY_QUIET_FOLD)
    expect([name, quietReason(fold) !== null]).toEqual([name, expected])
  }
})

// Bug: a turn that opened for the card of a sub-agent gave "Done" while the
// sub-agent still worked. The other way round, the owner never hears of their
// own message in such a turn, of the work of the main agent, of a failure, or
// of an ask that the runner declined with no card.
test("a card turn ends with news only when more than the card was in it", () => {
  const opened: Row = ["t1", { type: "run.start", origin: "approval" }]
  const card: Row[] = [
    opened,
    ["t1", { type: "approval", id: "p1" }],
    ["t1", { type: "approval.update", id: "p1", state: "approved" }],
  ]
  const step = (kind: string, toolUseId?: string): Row => [
    "t1",
    { type: "step.start", step: 1, kind, toolUseId },
  ]
  const cases: [name: string, rows: Row[], silent: boolean][] = [
    ["one card", [...card, done], true],
    [
      "only a line about a declined ask, with no card",
      [opened, step("tool", runnerLineId("t1", "c1", 1)), done],
      false,
    ],
    [
      "a line of the runner",
      [...card, step("tool", runnerLineId("t1", "c1", 1)), done],
      true,
    ],
    ["still open", card, false],
    ["failed", [...card, result("t1", "error")], false],
    ["stopped", [...card, ["t1", { type: "run.cancel" }], done], false],
    [
      "a message of the owner",
      [...card, ["t1", { type: "steer" }], done],
      false,
    ],
    ["an answer of the main agent", [...card, step("text"), done], false],
    ["a command of the main agent", [...card, step("tool", "c2"), done], false],
    [
      "a task",
      [["t1", { type: "run.start", origin: "task" }], ...card.slice(1), done],
      false,
    ],
  ]
  for (const [name, rows, expected] of cases) {
    expect([name, silentTurns(logOf(rows)).has("t1")]).toEqual([name, expected])
  }
})

// Bug: a card turn gives back the run before it. In a branch, that was the
// quiet run of an automation in the first thread, whose work it only copied.
test("the first own turn of a branch goes on with a copied run", () => {
  const log = logOf([
    ["", { type: "thread.start", branchOf: { copied: 4 } }],
    start,
    quiet,
    done,
    ["t2", { type: "run.start", origin: "approval" }],
    ["t2", { type: "approval", id: "p1" }],
    result("t2", "success"),
  ])
  const copy = log.slice(0, 4).reduce(foldQuiet, EMPTY_QUIET_FOLD)
  expect(quietTurn(copy)).toBe("t1")
  expect(quietTurn(log.reduce(foldQuiet, EMPTY_QUIET_FOLD))).toBeNull()
  expect(silentTurns(log)).toEqual(new Set(["t2"]))
})
