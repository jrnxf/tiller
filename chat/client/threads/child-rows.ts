// The child rows of a parent in the sidebar (thread family spec 5.8): which
// child threads show under it, and which ones it hides. The rows, the keys and
// the marks of a hidden row all read this one answer.
import { threadsOfTree } from "./sections"

import type { ListThread } from "./join"
import type { TreeNode } from "./tree"

/**
 * When a child thread has a row: only while it needs the owner (the count of
 * the parent opens the rest), always, or never.
 */
export type ChildSetting = "needs" | "always" | "never"

/** With fewer finished children than this, the button saves no room. */
const FINISHED_MIN = 3

/** A row of the tree, with only the child rows that are in view. */
export type TreeRow = {
  thread: ListThread
  rows: TreeRow[]
  /** Every child in the list, in view or not. */
  count: number
  /** The threads that this row hides, with no row of their own. */
  hidden: ListThread[]
  /** Null: the count opens nothing, so it is no button. */
  fold: "open" | "closed" | null
  /** The button of the finished children, or null: they do not fold. */
  finished: { count: number; open: boolean } | null
}

export type ChildView = {
  children: ChildSetting
  /** The parents that the owner opened. */
  open: ReadonlySet<string>
  /** The parents whose finished children the owner opened. */
  openFinished: ReadonlySet<string>
  needsYou: ReadonlySet<string>
  /** The id of the open thread. */
  selected: string | undefined
}

const some = (node: TreeNode, test: (thread: ListThread) => boolean) =>
  threadsOfTree(node).some(test)

export function treeRowOf(node: TreeNode, view: ChildView): TreeRow {
  const { id } = node.thread.summary
  // A child that needs the owner, or that the owner reads, keeps its row.
  const stays = (kid: TreeNode) =>
    some(
      kid,
      ({ summary }) =>
        view.needsYou.has(summary.id) || summary.id === view.selected,
    )
  const isFinished = (kid: TreeNode) =>
    !some(
      kid,
      ({ summary }) =>
        summary.state === "running" ||
        summary.state === "waiting" ||
        // The button says "finished", so it hides no failure.
        summary.state === "failed" ||
        view.needsYou.has(summary.id),
    )

  const rest = node.children.filter((kid) => !stays(kid))
  const fold =
    view.children !== "needs" || rest.length === 0
      ? null
      : view.open.has(id)
        ? "open"
        : "closed"
  const each =
    view.children === "always" ||
    (view.children === "needs" && fold !== "closed")
  const folding =
    each && node.children.filter(isFinished).length >= FINISHED_MIN
      ? rest.filter(isFinished)
      : []
  const openFinished = view.openFinished.has(id)

  const hides = (kid: TreeNode): boolean => {
    if (view.children === "never") return true
    if (!each) return !stays(kid)
    return !openFinished && folding.includes(kid)
  }
  return {
    thread: node.thread,
    rows: node.children
      .filter((kid) => !hides(kid))
      .map((kid) => treeRowOf(kid, view)),
    count: node.children.length,
    hidden: node.children.filter(hides).flatMap(threadsOfTree),
    fold,
    finished:
      folding.length === 0
        ? null
        : { count: folding.length, open: openFinished },
  }
}

/** The ids of the rows in view, from the top. */
export function rowIdsOf(row: TreeRow): string[] {
  return [row.thread.summary.id, ...row.rows.flatMap(rowIdsOf)]
}

/** The buttons of finished children in view: each one is as high as a row. */
export function finishedButtonsOf(row: TreeRow): number {
  return row.rows.reduce(
    (sum, kid) => sum + finishedButtonsOf(kid),
    Number(row.finished !== null),
  )
}

/** The row that hides the thread `id`, or null: it is in view or not here. */
export function rowThatHides(
  rows: readonly TreeRow[],
  id: string,
): string | null {
  for (const row of rows) {
    if (row.hidden.some(({ summary }) => summary.id === id)) {
      return row.thread.summary.id
    }
    const under = rowThatHides(row.rows, id)
    if (under !== null) return under
  }
  return null
}
