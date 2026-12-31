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

// Bug: the open file is renamed. Its old path shows as deleted until the pair
// is known, so each line has another kind, and the page jumps to the start.
test("a line keeps its place when the file is deleted, and is a context line no more", () => {
  const text = ["a", "b", "c", "d"]
  const of = (sign: string, head: string) =>
    parseHunks([head, ...text.map((one) => `${sign}${one}`)])?.lines ?? []
  const context = [...of(" ", "@@ -1,4 +1,4 @@"), ...linesOf(["new"])]
  const removed = of("-", "@@ -1,4 +0,0 @@")
  const row = removed.findIndex((line) => "text" in line && line.text === "c")
  const at = context.findIndex((line) => "text" in line && line.text === "c")
  expect(nearestRow(context, removed, at)).toEqual({ from: at, to: row })
  expect(nearestRow(removed, context, row)).toEqual({ from: row, to: at })
})
