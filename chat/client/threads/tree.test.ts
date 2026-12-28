import { expect, test } from "bun:test"

import { NOW, summary } from "./summaries.fixtures"
import { foldedAncestor, threadTree, type TreeNode } from "./tree"

import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"

const MINUTE = 60_000

function row(more: Partial<ThreadRow>): ListThread {
  return {
    source: "runner",
    place: "mac",
    summary: summary(more),
  }
}

/** The tree as titles, a child as "  title" under its parent. */
function shape(nodes: readonly TreeNode[], depth = 0): string[] {
  return nodes.flatMap((node) => [
    `${"  ".repeat(depth)}${node.thread.summary.title}`,
    ...shape(node.children, depth + 1),
  ])
}

test("a child sits under its parent, and the children of one parent are in start order", () => {
  const parent = row({ title: "parent", lastAt: NOW - 30 * MINUTE })
  const id = parent.summary.id
  // The list order is newest first: the late child comes before the early one.
  const late = row({ title: "late", parent: id, firstAt: NOW - 10 * MINUTE })
  const early = row({ title: "early", parent: id, firstAt: NOW - 50 * MINUTE })
  const other = row({ title: "other", lastAt: NOW - 40 * MINUTE })

  expect(shape(threadTree([late, parent, early, other]))).toEqual([
    "parent",
    "  early",
    "  late",
    "other",
  ])
})

test("a child whose parent is gone does not show in the list", () => {
  // The bug: a child whose parent is archived, ended or deleted is in no
  // fold, so the list drops it. It must show at the top level.
  const child = row({ title: "child", parent: crypto.randomUUID() })
  const other = row({ title: "other" })

  expect(shape(threadTree([child, other]))).toEqual(["child", "other"])
})

test("children with no start sort by their last entry, then by id, not NaN", () => {
  const parent = row({ title: "parent" })
  const id = parent.summary.id
  const a = row({ title: "a", parent: id, firstAt: null, lastAt: NOW - MINUTE })
  const b = row({
    title: "b",
    parent: id,
    firstAt: null,
    lastAt: NOW - 5 * MINUTE,
  })
  const c = row({ title: "c", parent: id, firstAt: NOW - 9 * MINUTE })

  expect(shape(threadTree([a, parent, c, b]))).toEqual([
    "parent",
    "  c",
    "  b",
    "  a",
  ])
})

test("foldedAncestor names the folded row that hides a thread", () => {
  const parent = row({ title: "parent" })
  const kid = row({ title: "kid", parent: parent.summary.id, firstAt: NOW })
  const grandkid = row({
    title: "grandkid",
    parent: kid.summary.id,
    firstAt: NOW,
  })
  const tree = threadTree([parent, kid, grandkid])
  const folded = new Set([kid.summary.id, parent.summary.id])

  expect(foldedAncestor(tree, folded, grandkid.summary.id)).toBe(
    parent.summary.id,
  )
  expect(foldedAncestor(tree, folded, parent.summary.id)).toBeNull()
  expect(foldedAncestor(tree, new Set(), grandkid.summary.id)).toBeNull()
})
