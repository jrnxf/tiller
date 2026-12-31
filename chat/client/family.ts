// The family of a thread (thread family spec 5): the parent, its child
// threads and the subagents of each, from the joined list only. The Tree and
// the Timeline of the thread page draw it. No log and no read of the runner.
import { plainTitle } from "../protocol"
import { formatDuration } from "./duration"
import { latestLineOf } from "./latest-line"
import { restOf } from "./owner-label"
import { childThreadsOf } from "./thread-panel"
import { shownState } from "./threads/band"
import { titleOf } from "./threads/search"

import type { ThreadRow } from "./threads/gaps"

/**
 * The state of a part of a family. `stopped` is a subagent that a stop ended,
 * a thread whose last turn the owner stopped, or a thread that has ended: it
 * is over, with no good or bad end.
 */
export type FamilyState =
  | "needs"
  | "working"
  | "failed"
  | "finished"
  | "stopped"

export type FamilyItem = {
  /** One value in the whole family: a tool call id is new only in its log. */
  key: string
  kind: "parent" | "child" | "subagent"
  title: string
  state: FamilyState
  /** Null: a thread with no entry yet. */
  startedAt: number | null
  /** Null: the work goes on, so it ends at now. */
  endedAt: number | null
  /** The thread to open: its own, or the one that the subagent works in. */
  thread: string
}

export type FamilySubagent = FamilyItem & {
  kind: "subagent"
  /** The entry of its Agent call, where the chat opens. */
  seq: number
  /** The title of its thread. */
  of: string
}

export type FamilyThread = FamilyItem & {
  kind: "parent" | "child"
  /** What the open card asks, or "" with no card. */
  ask: string
  pullRequests: ThreadRow["pullRequests"]
  place: ThreadRow["place"]
  /** The newest ones, the oldest first. */
  subagents: readonly FamilySubagent[]
  /** The subagents before the ones of the list. */
  earlier: number
}

export type FamilyCounts = {
  needs: number
  working: number
  failed: number
  finished: number
}

export type Family = {
  parent: FamilyThread
  /** In start order. */
  children: readonly FamilyThread[]
  /** Of the child threads. */
  counts: FamilyCounts
  /** Of the parent and of each child, the earlier ones too. */
  subagents: number
}

function stateOf(
  summary: ThreadRow,
  needsYou: ReadonlySet<string>,
  now: number,
): FamilyState {
  const state = shownState(summary, now)
  if (state === "failed") return "failed"
  if (state === "waiting" || needsYou.has(summary.id)) return "needs"
  if (state === "running") return "working"
  return state === "ended" || restOf(summary.lastResult) !== "done"
    ? "stopped"
    : "finished"
}

function threadOf(
  summary: ThreadRow,
  kind: "parent" | "child",
  needsYou: ReadonlySet<string>,
  now: number,
): FamilyThread {
  const title = titleOf(summary)
  const list = summary.subagents?.list ?? []
  // Only such a thread has a turn, so only its clock goes on.
  const live = summary.state === "running" || summary.state === "waiting"
  // The next start of the runner writes the end of a cut turn, and that entry
  // moves `lastAt`. The time that the runner was off is no work.
  const endedAt = live
    ? null
    : (summary.lastResult?.cutAt ?? summary.lastAt ?? summary.firstAt ?? null)
  return {
    key: summary.id,
    kind,
    title,
    state: stateOf(summary, needsYou, now),
    startedAt: summary.firstAt ?? null,
    endedAt,
    thread: summary.id,
    ask: summary.state === "waiting" ? latestLineOf(summary) : "",
    pullRequests: summary.pullRequests,
    place: summary.place,
    subagents: list.map((each) => ({
      key: `${summary.id} ${each.id}`,
      kind: "subagent",
      title: plainTitle(each.title) ?? "Subagent",
      state:
        each.endedAt === undefined
          ? // A runner that stopped leaves its subagents with no end.
            live
            ? "working"
            : "stopped"
          : each.end === "error"
            ? "failed"
            : each.end === "stopped"
              ? "stopped"
              : "finished",
      startedAt: each.startedAt,
      endedAt: each.endedAt ?? endedAt,
      thread: summary.id,
      seq: each.seq,
      of: title,
    })),
    earlier: Math.max(0, (summary.subagents?.total ?? 0) - list.length),
  }
}

/** The child threads that the views show: not archived, and not ended. */
export function familyChildrenOf(
  summaries: Iterable<ThreadRow>,
  thread: string,
): ThreadRow[] {
  return childThreadsOf(summaries, thread).filter(
    (kid) => !kid.archived && kid.state !== "ended",
  )
}

/** The family of a thread, or null when it has no child thread to show. */
export function familyOf(
  summaries: readonly ThreadRow[],
  thread: string,
  { needsYou, now }: { needsYou: ReadonlySet<string>; now: number },
): Family | null {
  const own = summaries.find((summary) => summary.id === thread)
  const kids = familyChildrenOf(summaries, thread)
  if (own === undefined || kids.length === 0) return null
  const parent = threadOf(own, "parent", needsYou, now)
  const children = kids.map((kid) => threadOf(kid, "child", needsYou, now))
  const count = (...states: FamilyState[]) =>
    children.filter((child) => states.includes(child.state)).length
  return {
    parent,
    children,
    counts: {
      needs: count("needs"),
      working: count("working"),
      failed: count("failed"),
      finished: count("finished", "stopped"),
    },
    subagents: [parent, ...children].reduce(
      (sum, each) => sum + each.subagents.length + each.earlier,
      0,
    ),
  }
}

/** How long a part of the family works or worked, in ms. */
export function familyTime(item: FamilyItem, now: number): number {
  return item.startedAt === null
    ? 0
    : Math.max(0, (item.endedAt ?? now) - item.startedAt)
}

/** A work time in the short form, with no seconds after a minute: "1h 4m". */
export function familyTimeText(ms: number): string {
  const secs = Math.floor(ms / 1000)
  return formatDuration(secs < 60 ? secs : secs - (secs % 60))
}

/** The words of a state on a card, in a name and in the summary line. */
export const familyWords: Readonly<Record<FamilyState, string>> = {
  needs: "needs you",
  working: "working",
  failed: "failed",
  finished: "finished",
  stopped: "stopped",
}

const kindWords: Readonly<Record<FamilyItem["kind"], string>> = {
  parent: "Parent thread",
  child: "Child thread",
  subagent: "Subagent",
}

/** The name of a part for a screen reader: its kind, title, state and time. */
export function familyName(item: FamilyItem, now: number): string {
  return [
    kindWords[item.kind],
    item.title,
    familyWords[item.state],
    familyTimeText(familyTime(item, now)),
  ].join(", ")
}

/** The line of the footer, under the title of the selected part. */
export function familyLine(
  item: FamilyThread | FamilySubagent,
  now: number,
): string {
  const { kind, state } = item
  if (kind === "parent") return "Parent thread"
  const what =
    item.kind === "subagent" ? `Subagent of “${item.of}”` : "Child thread"
  const word = familyWords[state]
  const time = familyTimeText(familyTime(item, now))
  if (state === "needs") {
    return item.kind === "child" && item.ask !== ""
      ? `${what}, ${word}: ${item.ask}`
      : `${what}, ${word}`
  }
  if (state === "working") return `${what}, working for ${time}`
  return `${what}, ${word} ${state === "finished" ? "in" : "after"} ${time}`
}
