import { expect, test } from "bun:test"

import { rowIdsOf, rowThatHides, treeRowOf, type ChildView } from "./child-rows"
import { NOW, summary } from "./summaries.fixtures"
import { threadTree } from "./tree"

import type { ThreadRow } from "./gaps"

/** The rows of a parent with one child for each entry of `kids`. */
function rowsOf(
  kids: Readonly<Record<string, ThreadRow["state"]>>,
  view: Partial<ChildView>,
) {
  const threads = [
    summary({ id: "parent" }),
    ...Object.entries(kids).map(([id, state], index) =>
      summary({ id, state, parent: "parent", firstAt: NOW + index }),
    ),
  ].map((each) => ({ source: "runner", place: "mac" as const, summary: each }))
  const rows = threadTree(threads).map((node) =>
    treeRowOf(node, {
      children: "needs",
      open: new Set(),
      openFinished: new Set(),
      needsYou: new Set(),
      selected: undefined,
      ...view,
    }),
  )
  return { rows, ids: rows.flatMap(rowIdsOf) }
}

test("a closed parent keeps the row of a child that needs the owner", () => {
  const { rows, ids } = rowsOf(
    { asks: "waiting", works: "running", done: "idle" },
    { needsYou: new Set(["asks"]) },
  )

  expect(ids).toEqual(["parent", "asks"])
  expect(rows[0]?.fold).toBe("closed")
})

test("with no child rows, the parent answers for the open child", () => {
  const { rows, ids } = rowsOf(
    { asks: "waiting", done: "idle" },
    { children: "never", needsYou: new Set(["asks"]), selected: "done" },
  )

  expect(ids).toEqual(["parent"])
  expect(rowThatHides(rows, "done")).toBe("parent")
})

test("the fold of the finished children hides no child that is open, failed or needs the owner", () => {
  const { rows, ids } = rowsOf(
    {
      read: "idle",
      asks: "idle",
      a: "idle",
      works: "running",
      b: "idle",
      c: "idle",
      failed: "failed",
    },
    { children: "always", needsYou: new Set(["asks"]), selected: "read" },
  )

  expect(ids).toEqual(["parent", "read", "asks", "works", "failed"])
  expect(rows[0]?.finished).toEqual({ count: 3, open: false })
})

test("two finished children stay as rows", () => {
  const { rows, ids } = rowsOf(
    { a: "idle", b: "idle", works: "running" },
    { open: new Set(["parent"]) },
  )

  expect(ids).toEqual(["parent", "a", "b", "works"])
  expect(rows[0]?.finished).toBeNull()
})
