// The section of a thread in the list (thread sections spec 4.3 to 4.5): one
// pure rule, so each list gives the same answer. "Active" shows no name.
import { pullRequestStatus } from "./needs-you"

import type { ThreadSummary } from "./thread"

export type ThreadSection = "active" | "working" | "snoozed"

type SectionSummary = Pick<
  ThreadSummary,
  "state" | "tasks" | "pullRequests" | "lastAt" | "stateSince"
>

/** What the rule reads of one thread. */
export type SectionInput = {
  summary: SectionSummary
  /** The thread needs the owner: the owner label is `you`. */
  needs: boolean
  /** A snooze holds the thread now. */
  snoozed: boolean
}

/**
 * The thread works: a turn runs, a task runs in the background, or its open
 * pull request merges by itself when the checks pass.
 */
function works({ summary, needs }: SectionInput): boolean {
  if (needs) return false
  return (
    summary.state === "running" ||
    (summary.tasks ?? []).length > 0 ||
    (summary.pullRequests ?? []).some(
      (pr) =>
        pr.state === "open" &&
        pr.mergeWhenGreen === true &&
        pullRequestStatus(pr) !== "failed",
    )
  )
}

/**
 * The section of a row: a thread (the first of `tree`) with its children. A
 * child that needs the owner brings the row to "active", so a snoozed or
 * working parent never hides it.
 */
export function sectionOf(
  tree: readonly [SectionInput, ...SectionInput[]],
): ThreadSection {
  if (tree.some((thread) => thread.needs && !thread.snoozed)) return "active"
  if (tree[0].snoozed) return "snoozed"
  return tree.some(works) ? "working" : "active"
}

/**
 * When a thread came to its place in its section, newest first. A need of the
 * owner counts from its start, and a thread that runs keeps its place while
 * it streams.
 */
export function sectionTimeOf({ summary, needs }: SectionInput): number {
  const { lastAt, state, stateSince } = summary
  if (state === "running") return stateSince ?? lastAt ?? 0
  return Math.max(lastAt ?? 0, needs ? (stateSince ?? 0) : 0)
}
