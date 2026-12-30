import { describe, expect, test } from "bun:test"

import { nextReads } from "./read-queue"

const marks = Array.from({ length: 199 }, (_, at) => `marked-${at}.ts`)
const open = { path: "open.ts", far: 0, top: 0 }

describe("the order of the diff reads", () => {
  // The bug: with 199 viewed files, the open file at the top of the review
  // showed bars for 19s, until each mark had its answer.
  test("a diff in the view asks before each check of a mark", () => {
    expect(
      nextReads({ waiting: [open], checks: marks, busy: 0, past: [] }).ask,
    ).toEqual(["open.ts"])
    // The marks wait while it loads.
    expect(
      nextReads({ waiting: [], checks: marks, busy: 1, past: [] }).ask,
    ).toEqual([])
    expect(
      nextReads({ waiting: [], checks: marks, busy: 0, past: [] }).ask,
    ).toEqual(["marked-0.ts", "marked-1.ts"])
  })

  test("the diffs that the owner scrolled to take the places of other reads", () => {
    const waiting = [900, 0, 300, 600].map((far) => ({
      path: `${far}px.ts`,
      far,
      top: far,
    }))
    expect(
      nextReads({
        waiting,
        checks: marks,
        busy: 1,
        past: ["marked-0.ts", "marked-1.ts"],
      }),
    ).toEqual({
      ask: ["0px.ts", "300px.ts", "600px.ts"],
      drop: ["marked-0.ts", "marked-1.ts"],
    })
  })
})
