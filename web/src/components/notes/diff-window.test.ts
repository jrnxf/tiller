import { parseHunks } from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { keepChunks, type Chunks } from "./diff-window"

/** Chunks of two rows of a diff that starts at line `from`. */
const chunksOf = (from: number, rows: readonly string[]): Chunks => {
  const lines =
    parseHunks([
      `@@ -${from},${rows.length} +${from},${rows.length} @@`,
      ...rows.map((row) => ` ${row}`),
    ])?.lines ?? []
  const shapes = []
  for (let lo = 0; lo < lines.length; lo += 2) {
    const hi = Math.min(lo + 1, lines.length - 1)
    shapes.push({ height: 0, lo, hi, rows: lo === hi ? [[lo]] : [[lo], [hi]] })
  }
  return { lines, shapes }
}

// Bug: the agent adds a line high in the file. The rows of a hunk further
// down have the same text, so they keep their old line numbers, and a note
// goes to the wrong line.
test("a chunk keeps its rows only when its text and its line numbers are the same", () => {
  const before = chunksOf(1, ["a", "b", "c", "d"])
  const edited = keepChunks(before, chunksOf(1, ["a", "b", "c", "new"]))
  expect(edited.shapes.map((shape, at) => shape === before.shapes[at])).toEqual(
    [true, false],
  )
  const moved = keepChunks(before, chunksOf(2, ["a", "b", "c", "d"]))
  expect(moved.shapes.some((shape, at) => shape === before.shapes[at])).toBe(
    false,
  )
})
