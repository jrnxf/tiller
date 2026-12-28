// The sections of the sidebar (thread sections spec 4.3): the threads as
// trees, each tree in one section by the shared rule of the protocol.
import { sectionOf, sectionTimeOf, type SectionInput } from "../../protocol"
import { isSnoozed } from "./needs-you"
import { threadTree, type TreeNode } from "./tree"

import type { ThreadSection } from "../../protocol"
import type { ListThread } from "./join"
import type { LocalMarks } from "./marks"

export type ThreadSections = Record<ThreadSection, TreeNode[]>

/** The threads of a tree, the parent first. */
export function threadsOfTree(node: TreeNode): [ListThread, ...ListThread[]] {
  return [node.thread, ...node.children.flatMap(threadsOfTree)]
}

/**
 * The trees of the threads by section. "Active" and "working" go newest
 * first, "snoozed" goes by the next one to wake, and "settled" goes by the
 * last one settled.
 */
export function sectionsOf(
  threads: readonly ListThread[],
  context: { needsYou: ReadonlySet<string>; marks: LocalMarks; now: number },
): ThreadSections {
  const { needsYou, marks, now } = context
  const inputOf = (thread: ListThread): SectionInput => ({
    summary: thread.summary,
    needs: needsYou.has(thread.summary.id),
    snoozed: isSnoozed(thread, marks, now),
  })
  const sections: Record<ThreadSection, { node: TreeNode; at: number }[]> = {
    active: [],
    working: [],
    snoozed: [],
    settled: [],
  }
  for (const node of threadTree(threads)) {
    const [first, ...rest] = threadsOfTree(node)
    const parent = inputOf(first)
    const children = rest.map(inputOf)
    const section = sectionOf([parent, ...children])
    const timeOf = () => {
      if (section === "snoozed") {
        return -(marks.snoozes[first.summary.id]?.until ?? 0)
      }
      if (section === "settled") return first.summary.settled?.at ?? 0
      return Math.max(
        sectionTimeOf(parent),
        ...children.filter((child) => child.needs).map(sectionTimeOf),
      )
    }
    sections[section].push({ node, at: timeOf() })
  }
  const placed = (section: ThreadSection) =>
    sections[section].toSorted((a, b) => b.at - a.at).map(({ node }) => node)
  return {
    active: placed("active"),
    working: placed("working"),
    snoozed: placed("snoozed"),
    settled: placed("settled"),
  }
}
