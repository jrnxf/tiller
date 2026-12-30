import { parseHunks } from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import { nearestRow } from "./diff-move"

const linesOf = (rows: readonly string[]) =>
  parseHunks([`@@ -0,0 +1,${rows.length} @@`, ...rows.map((row) => `+${row}`)])
    ?.lines ?? []

// Bug: the owner reads the `}` at the end of a function, the agent adds a
// function above it and changes the end of the file, and the page jumps to
// the `}` of another function.
test("a line that the diff holds more than once stays with the lines round it", () => {
  const body = (name: string) => [`${name}() {`, `  go(${name})`, "}"]
  const before = linesOf([...body("a"), ...body("b"), ...body("c"), "end"])
  const after = linesOf([
    "top",
    ...body("new"),
    ...body("a"),
    ...body("b"),
    ...body("c"),
    "last",
  ])
  const row =
    before.findIndex((line) => "text" in line && /go\(b\)/.test(line.text)) + 1
  expect(nearestRow(before, after, row)).toEqual({ from: row, to: row + 4 })
})
