import { expect, test } from "bun:test"

import { EMPTY_QUIET_FOLD, foldQuiet, quietReason } from "./quiet-run"

import type { Entry } from "./thread"

type Row = [turn: string, event: Entry["event"]]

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
    [
      "asked for a secret",
      [start, ["t1", { type: "secret.request", id: "s1" }], quiet, done],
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
    const fold = rows
      .map(([turn, event], at): Entry => ({ seq: at + 1, at, turn, event }))
      .reduce(foldQuiet, EMPTY_QUIET_FOLD)
    expect([name, quietReason(fold) !== null]).toEqual([name, expected])
  }
})
