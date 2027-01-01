import { expect, test } from "bun:test"

import { familyOf, familyTime } from "./family"
import { NOW, summary } from "./threads/summaries.fixtures"

const MINUTE = 60_000

test("a failed child is not finished, and a child with an open card is not at work", () => {
  const family = familyOf(
    [
      summary({ id: "parent", state: "running" }),
      summary({ id: "failed", parent: "parent", state: "failed" }),
      summary({ id: "asks", parent: "parent", state: "waiting" }),
      summary({ id: "works", parent: "parent", state: "running" }),
      summary({ id: "done", parent: "parent", state: "idle" }),
    ],
    "parent",
    { needsYou: new Set(), now: NOW },
  )

  expect(family?.counts).toEqual({
    needs: 1,
    working: 1,
    failed: 1,
    finished: 1,
  })
})

// Bug: a child that the owner stopped had the check of a finished one.
test("a child whose last turn the owner stopped shows as stopped", () => {
  const lastResult = {
    turn: "turn-1",
    status: "error" as const,
    subtype: "error_during_execution",
    at: NOW,
    cancelled: true,
  }
  const family = familyOf(
    [
      summary({ id: "parent" }),
      summary({ id: "cut", parent: "parent", state: "idle", lastResult }),
    ],
    "parent",
    { needsYou: new Set(), now: NOW },
  )
  expect(family?.children[0]?.state).toBe("stopped")
})

// Bug: a subagent spins for good under a thread whose runner stopped.
test("an open subagent of a thread that does not run has stopped", () => {
  const family = familyOf(
    [
      summary({ id: "parent" }),
      summary({
        id: "cut",
        parent: "parent",
        state: "failed",
        lastAt: NOW - MINUTE,
        subagents: {
          total: 1,
          list: [{ id: "call", seq: 1, startedAt: NOW - 3 * MINUTE }],
        },
      }),
      summary({ id: "old", parent: "parent", archived: true }),
    ],
    "parent",
    { needsYou: new Set(), now: NOW },
  )

  expect(family?.children.map((child) => child.key)).toEqual(["cut"])
  expect(family?.children[0]?.subagents[0]).toMatchObject({
    state: "stopped",
    endedAt: NOW - MINUTE,
  })
})

test("the time of a child goes on with its turn, and stops at its last entry", () => {
  const at = {
    parent: "parent",
    firstAt: NOW - 30 * MINUTE,
    lastAt: NOW - 10 * MINUTE,
  }
  const family = familyOf(
    [
      summary({ id: "parent" }),
      summary({ ...at, id: "a-works", state: "running", turn: "turn-1" }),
      summary({ ...at, id: "b-done", state: "idle", turn: undefined }),
    ],
    "parent",
    { needsYou: new Set(), now: NOW },
  )

  expect(family?.children.map((child) => familyTime(child, NOW))).toEqual([
    30 * MINUTE,
    20 * MINUTE,
  ])
})

// Bug: the next start of the runner writes the end of a cut turn, so a child
// that then stayed idle showed a night of work in the Timeline.
test("the time of a child whose turn a restart cut stops at the cut", () => {
  const family = familyOf(
    [
      summary({ id: "parent" }),
      summary({
        id: "cut",
        parent: "parent",
        state: "idle",
        turn: undefined,
        firstAt: NOW - 600 * MINUTE,
        lastAt: NOW,
        lastResult: {
          turn: "turn-1",
          status: "error",
          subtype: "runner_restart_approval",
          at: NOW,
          cutAt: NOW - 595 * MINUTE,
        },
      }),
    ],
    "parent",
    { needsYou: new Set(), now: NOW },
  )
  const [child] = family?.children ?? []
  expect(child && familyTime(child, NOW)).toBe(5 * MINUTE)
})
