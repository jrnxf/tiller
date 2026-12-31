import { parseHunks } from "@jrnxf/tiller/chat/client"
import { describe, expect, test } from "bun:test"

import { diffAnchorOf, movedRows, noteMarks } from "./diff-anchor"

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

describe("noteMarks", () => {
  const place = {
    file: "src/b.ts",
    oldFile: "src/b.ts",
    source: { commit: "c0ffee" },
  }
  const rows = (added: string) =>
    parseHunks(["@@ -1,2 +1,2 @@", " const a = 1", "-const b = 2", added])
      ?.lines ?? []

  // Bug: the agent changes the file, the line numbers stay, and the mark of my
  // note shows on code that the note is not about.
  test("a note marks its line on its side, and no line after the text changed", () => {
    const lines = rows("+const b = 3")
    const on = diffAnchorOf(lines, 2, 2, place)
    const notes = [{ id: "n1", text: "Why 3?", on: on ?? { kind: "none" } }]
    expect([...noteMarks(lines, notes, place)]).toEqual([
      [2, { left: false, right: true, startsLeft: 0, startsRight: 1 }],
    ])
    expect(noteMarks(rows("+const c = 9"), notes, place).size).toBe(0)
  })
})

describe("movedRows", () => {
  const rows = (...part: string[]) => parseHunks(part)?.lines ?? []
  const before = rows(
    "@@ -1,5 +1,5 @@",
    " if (a) {",
    "-  one()",
    "+  two()",
    " }",
    " if (b) {",
    " }",
  )

  // Bug: my note is open on a line, the agent adds lines above it, and the
  // note saves with the code that stands at the old place.
  test("the picked lines are found again after the agent adds lines above", () => {
    const after = rows(
      "@@ -1,5 +1,7 @@",
      "+// new",
      "+}",
      " if (a) {",
      "-  one()",
      "+  two()",
      " }",
      " if (b) {",
      " }",
    )
    expect(movedRows(before, [2, 2], after)).toEqual([4, 4])
    // Each "}" is the one after the same line, not the nearest one.
    expect(movedRows(before, [3, 3], after)).toEqual([5, 5])
    expect(movedRows(before, [5, 5], after)).toEqual([7, 7])
    // From the removed line to the added line.
    expect(movedRows(before, [1, 2], after)).toEqual([3, 4])
  })

  // Bug: my note is on the `}` of a function, the agent moves the function
  // below another one, and the note loses its line or takes the wrong `}`.
  test("a line follows its block to another place, past an equal line", () => {
    const block = (name: string, count: number) => [
      `+${name}() {`,
      ...Array.from({ length: count }, (_, at) => `+  ${name}${at}()`),
      "+}",
    ]
    const [a, b, c] = [block("a", 6), block("b", 9), block("c", 4)]
    const code = (...parts: string[][]) =>
      rows("@@ -0,0 +1,25 @@", ...parts.flat())
    const old = code(a, b, c)
    const end = a.length - 1
    // Rows of the diff start at 0. The `}` of `a` is its last row.
    expect(movedRows(old, [end, end], code(b, a, c))).toEqual([
      b.length + end,
      b.length + end,
    ])
    expect(movedRows(old, [end, end], code(b, c, a))).toEqual([
      b.length + c.length + end,
      b.length + c.length + end,
    ])
    // The block that did not move keeps its own `}`.
    const last = a.length + b.length - 1
    expect(movedRows(old, [last, last], code(b, a, c))).toEqual([
      b.length - 1,
      b.length - 1,
    ])
  })

  // Bug: my note is on the `}` of a function, the agent deletes the function,
  // and the note moves to the `}` of another function with no sign.
  test("a line of a deleted block does not go to a block that is alike", () => {
    const block = (name: string, more: string[] = []) => [
      `+function ${name}() {`,
      "+  if (list.length === 0) {",
      "+    return null",
      "+  }",
      ...more,
      "+}",
      "+",
    ]
    const code = (...parts: string[][]) =>
      rows("@@ -0,0 +1,40 @@", ...parts.flat())
    const [a, b, c, d] = [block("a"), block("b"), block("c"), block("d")]
    const old = code(a, b, c, d)
    const end = 2 * a.length + 4
    for (const line of [end - 1, end]) {
      const at = [line, line] as const
      expect(movedRows(old, at, code(a, b, d))).toBeNull()
      // A new function that is alike is at the same place.
      expect(movedRows(old, at, code(a, b, block("e"), d))).toBeNull()
    }
    // An edit in the function keeps the note.
    const edited = code(a, b, block("c", ["+  open()"]), d)
    expect(movedRows(old, [end, end], edited)).toEqual([end + 1, end + 1])
  })

  test("a range with a line that is gone is gone", () => {
    const after = rows(
      "@@ -1,5 +1,5 @@",
      " if (a) {",
      "-  one()",
      "+  three()",
      " }",
      " if (b) {",
      " }",
    )
    expect(movedRows(before, [2, 2], after)).toBeNull()
    expect(movedRows(before, [0, 3], after)).toBeNull()
    expect(movedRows(before, [3, 5], after)).toEqual([3, 5])
  })
})
