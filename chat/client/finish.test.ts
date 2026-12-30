// The bug that this table guards: a green "Landed" on work that is only on
// one machine, so the owner deletes the folder and loses it.
import { expect, test } from "bun:test"

import { finishOf } from "./finish"
import { pr } from "./owner-label.fixtures"

const known = { state: "known", uncommitted: 0, unpushed: 0, pushed: 0 }
const merged = [pr(12, [], { state: "merged" })]

type Row = [name: string, input: Parameters<typeof finishOf>[0], lands: boolean]

test.each<Row>([
  ["pushed work", { gitWork: { ...known, pushed: 2 } }, true],
  ["a merged pull request", { gitWork: known, pullRequests: merged }, true],
  [
    "files after a push",
    { gitWork: { ...known, pushed: 2, uncommitted: 1 } },
    false,
  ],
  [
    "commits after a merge",
    { gitWork: { ...known, unpushed: 1 }, pullRequests: merged },
    false,
  ],
  [
    "a stash after a push",
    { gitWork: { ...known, pushed: 2, stashed: 1 } },
    false,
  ],
  [
    "a folder of two threads",
    { gitWork: { ...known, pushed: 2, shared: true } },
    false,
  ],
  ["no change", { gitWork: known }, false],
  ["an older runner", { pullRequests: merged }, false],
  [
    "a failed read",
    {
      gitWork: { ...known, state: "unknown", pushed: 2 },
      pullRequests: merged,
    },
    false,
  ],
  [
    "a word of a newer runner",
    { gitWork: { ...known, state: "paused", pushed: 2 } },
    false,
  ],
])("%s lands only when it is safe", (_name, input, landed) => {
  expect(finishOf(input).landed).toBe(landed)
})
