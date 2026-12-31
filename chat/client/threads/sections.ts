// The sections of the sidebar (thread sections spec 4.3): the threads as
// trees, each tree in one section by the shared rule of the protocol.
import { sectionOf, sectionTimeOf, type SectionInput } from "../../protocol"
import { threadTree, type TreeNode } from "./tree"

import type { ThreadSection } from "../../protocol"
import type { ListThread } from "./join"

export type ThreadSections = Record<ThreadSection, TreeNode[]>

/** The threads of a tree, the parent first. */
export function threadsOfTree(node: TreeNode): [ListThread, ...ListThread[]] {
  return [node.thread, ...node.children.flatMap(threadsOfTree)]
}

/** A tree with the value that places it in its section, the largest first. */
export type PlacedTree = { node: TreeNode; at: number }

/**
 * The trees of the threads by section. "Active" and "working" go newest
 * first, "snoozed" goes by the next one to wake, and "settled" goes by the
 * last one settled.
 */
export function sectionsOf(
  threads: readonly ListThread[],
  context: { needsYou: ReadonlySet<string>; now: number },
): ThreadSections {
  const sections = placedSectionsOf(threads, context)
  const nodes = (section: ThreadSection) =>
    sections[section].map(({ node }) => node)
  return {
    active: nodes("active"),
    working: nodes("working"),
    snoozed: nodes("snoozed"),
    settled: nodes("settled"),
  }
}

/** The same, with the place of each tree, to merge the lists of machines. */
export function placedSectionsOf(
  threads: readonly ListThread[],
  context: { needsYou: ReadonlySet<string>; now: number },
): Record<ThreadSection, PlacedTree[]> {
  const { needsYou, now } = context
  const inputOf = (thread: ListThread): SectionInput => ({
    summary: thread.summary,
    needs: needsYou.has(thread.summary.id),
  })
  const sections: Record<ThreadSection, PlacedTree[]> = {
    active: [],
    working: [],
    snoozed: [],
    settled: [],
  }
  for (const node of threadTree(threads)) {
    const [first, ...rest] = threadsOfTree(node)
    const parent = inputOf(first)
    const children = rest.map(inputOf)
    const section = sectionOf([parent, ...children], now)
    const timeOf = () => {
      if (section === "snoozed") {
        return -(first.summary.snooze?.until ?? 0)
      }
      if (section === "settled") return first.summary.settled?.at ?? 0
      return Math.max(
        ...[parent, ...children.filter((child) => child.needs)].map((one) =>
          sectionTimeOf(one, now),
        ),
      )
    }
    sections[section].push({ node, at: timeOf() })
  }
  const placed = (section: ThreadSection) =>
    sections[section].toSorted((a, b) => b.at - a.at)
  return {
    active: placed("active"),
    working: placed("working"),
    snoozed: placed("snoozed"),
    settled: placed("settled"),
  }
}
