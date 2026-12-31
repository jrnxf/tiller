import { parseHunks } from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { keepChunks, nearAfter, type Chunks } from "./diff-window"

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

// Bug: the owner reads a line, and the diff changes. The new chunk of the line
// was not drawn, so the rows in view showed plain text and the line moved.
test.each([
  // A short diff has no chunks, and it grows into a long one.
  { from: "a whole diff", whole: true },
  { from: "the chunks near the view", whole: false },
])(
  "each line in view of $from draws at once when the diff grows",
  ({ whole }) => {
    const added = (name: string) =>
      Array.from({ length: 20 }, (_, at) => `${name}${at}`)
    const read = ["c", "d", "e", "f"]
    const old = chunksOf(1, ["a", "b", ...read, "g", "h"])
    const before = whole ? { ...old, shapes: [] } : old
    // Two changes, above and below the lines in the middle of the view.
    const above = ["a", "b", "c", ...added("one"), "d", "e"]
    const after = chunksOf(1, [...above, ...added("two"), "f", "g", "h"])
    const placeOf = (text: string) =>
      after.lines.findIndex((line) => "text" in line && line.text === text)
    const near = new Set(
      old.shapes.flatMap(({ lo, hi }, chunk) =>
        old.lines
          .slice(lo, hi + 1)
          .some((line) => "text" in line && read.includes(line.text))
          ? [chunk]
          : [],
      ),
    )
    const chunkOf = (line: number) => Math.floor(line / 2)
    const drawn = nearAfter(
      before,
      after,
      { near: whole ? new Set() : near, reach: 0 },
      chunkOf,
    )
    expect(drawn).toEqual(
      expect.arrayContaining(read.map((text) => chunkOf(placeOf(text)))),
    )
  },
)

// Bug: the agent writes the part of the file that the owner reads again, and
// adds lines high in the file. No line in view stays, so the page holds the
// nearest one that does, and the new rows showed as plain text.
test("the rows that take the place of the rewritten lines in view draw at once", () => {
  const some = (name: string, count: number) =>
    Array.from({ length: count }, (_, at) => `${name}${at}`)
  const before = chunksOf(1, [...some("old", 40), ...some("end", 10)])
  const after = chunksOf(1, [
    ...some("top", 60),
    ...some("new", 40),
    ...some("end", 10),
  ])
  // Row 20 is in view, 20 rows above the first line that stays.
  const drawn = nearAfter(
    before,
    after,
    { near: new Set([10]), reach: 0 },
    (line) => Math.floor(line / 2),
  )
  expect(drawn).toContain(40)
})
