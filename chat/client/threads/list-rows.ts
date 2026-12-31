// The parts of the sidebar list (row builder, `docs/specs/thread-sections/
// spec.md` 4.11): the threads that show as cards, the pinned ones, and the
// rest under the headings of the grouping that the owner picked.
import { sectionTimeOf } from "../../protocol"
import { hasNews } from "./band"
import { seenSeqOf } from "./needs-you"
import { threadsOfTree } from "./sections"

import type { ListThread } from "./join"
import type { LocalMarks } from "./marks"
import type { TreeNode } from "./tree"

/** A part of the list with its rows. With no label, it has no heading. */
export type ListPart = { id: string; label: string | null; nodes: TreeNode[] }

type Context = { needsYou: ReadonlySet<string>; marks: LocalMarks }

/** When a tree came to its place: its own time, or a later need of a child. */
export function treeTimeOf(
  node: TreeNode,
  needsYou: ReadonlySet<string>,
  now: number,
): number {
  const [first, ...rest] = threadsOfTree(node)
  const timeOf = ({ summary }: ListThread) =>
    sectionTimeOf({ summary, needs: needsYou.has(summary.id) }, now)
  return Math.max(
    timeOf(first),
    ...rest.filter(({ summary }) => needsYou.has(summary.id)).map(timeOf),
  )
}

/** The trees newest first. */
export function byTreeTime(
  nodes: readonly TreeNode[],
  needsYou: ReadonlySet<string>,
  now: number,
): TreeNode[] {
  return nodes
    .map((node) => ({ node, at: treeTimeOf(node, needsYou, now) }))
    .toSorted((a, b) => b.at - a.at)
    .map(({ node }) => node)
}

const waits = ({ summary }: ListThread) => (summary.state === "waiting" ? 1 : 0)

/** The order of the cards: the threads that wait first, then the newest. */
export function byNeed(now: number): (a: ListThread, b: ListThread) => number {
  const at = ({ summary }: ListThread) =>
    sectionTimeOf({ summary, needs: true }, now)
  return (a, b) => waits(b) - waits(a) || at(b) - at(a)
}

/** The threads that need the owner, for the cards: the ones that wait first. */
export function needsRowsOf(
  threads: readonly ListThread[],
  needsYou: ReadonlySet<string>,
  now: number,
): ListThread[] {
  return threads
    .filter(({ summary }) => needsYou.has(summary.id))
    .toSorted(byNeed(now))
}

/** The pinned trees in the order of their pins, and the others. */
export function splitPins(
  nodes: readonly TreeNode[],
  pins: readonly string[],
): { pinned: TreeNode[]; rest: TreeNode[] } {
  const at = new Map(pins.map((id, index) => [id, index]))
  const placeOf = (node: TreeNode) => at.get(node.thread.summary.id) ?? -1
  return {
    pinned: nodes
      .filter((node) => placeOf(node) >= 0)
      .toSorted((a, b) => placeOf(a) - placeOf(b)),
    rest: nodes.filter((node) => placeOf(node) < 0),
  }
}

const filled = (parts: ListPart[]) =>
  parts.filter((part) => part.nodes.length > 0)

/** The trees by what they do now. */
export function partsByState(
  { active, working }: { active: TreeNode[]; working: TreeNode[] },
  { needsYou, marks }: Context,
): ListPart[] {
  const needs = (node: TreeNode) =>
    threadsOfTree(node).some(({ summary }) => needsYou.has(summary.id))
  const news = (node: TreeNode) =>
    threadsOfTree(node).some(({ summary }) =>
      hasNews(summary, seenSeqOf(summary, marks)),
    )
  const calm = active.filter((node) => !needs(node))
  return filled([
    { id: "needs", label: "Needs you", nodes: active.filter(needs) },
    { id: "working", label: "Working", nodes: working },
    { id: "new", label: "New results", nodes: calm.filter(news) },
    {
      id: "earlier",
      label: "Earlier",
      nodes: calm.filter((node) => !news(node)),
    },
  ])
}

/** The trees by day. `today` is the start of the day of the owner. */
export function partsByDay(
  nodes: readonly TreeNode[],
  {
    needsYou,
    now,
    today,
  }: { needsYou: ReadonlySet<string>; now: number; today: number },
): ListPart[] {
  const date = new Date(today)
  // By the calendar: a day is not 24 hours when the clock changes.
  date.setDate(date.getDate() - 6)
  const week = date.getTime()
  const within = (from: number, to: number) =>
    nodes.filter((node) => {
      const at = treeTimeOf(node, needsYou, now)
      return at >= from && at < to
    })
  return filled([
    {
      id: "today",
      label: "Today",
      nodes: within(today, Number.POSITIVE_INFINITY),
    },
    { id: "week", label: "This week", nodes: within(week, today) },
    {
      id: "older",
      label: "Older",
      nodes: within(Number.NEGATIVE_INFINITY, week),
    },
  ])
}
