import { parseHunks } from "@jrnxf/tiller/chat/client"
import { describe, expect, test } from "bun:test"

import { diffAnchorOf } from "./diff-anchor"

import type { DiffAnchor } from "@jrnxf/tiller/chat/protocol"

describe("diffAnchorOf", () => {
  // The old file starts the part at line 10, and the new file at line 12.
  const lines =
    parseHunks([
      "@@ -10,3 +12,3 @@",
      " const a = 1",
      "-const b = 2",
      "+const b = 3",
      " const c = 4",
    ])?.lines ?? []
  const place = {
    file: "src/b.ts",
    oldFile: "src/b.ts",
    source: { seq: 9 },
  }

  // Bug: a note from a removed line to an added line keeps one side, so its
  // start is a number of the new file that is no line of the removed text.
  test("a range from a removed line to an added line stores a start that is not a line of the old file", () => {
    const anchor: DiffAnchor = {
      kind: "diff",
      file: "src/b.ts",
      side: "new",
      startSide: "old",
      start: 11,
      end: 13,
      source: { seq: 9 },
      lines: "-const b = 2\n+const b = 3",
    }
    expect(diffAnchorOf(lines, 1, 2, place)).toEqual(anchor)
    // A shift click upward gives the same range.
    expect(diffAnchorOf(lines, 2, 1, place)).toEqual(anchor)
  })
})
