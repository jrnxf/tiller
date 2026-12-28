// The section of a thread in the list (thread sections spec 4.3 to 4.5): one
// pure rule, so each list gives the same answer. "Active" shows no name.
import { pullRequestStatus } from "./needs-you"

import type { ThreadSummary } from "./thread"

export type ThreadSection = "active" | "working" | "snoozed" | "settled"

type SectionSummary = Pick<
  ThreadSummary,
  | "state"
  | "tasks"
  | "pullRequests"
  | "lastAt"
  | "stateSince"
  | "seq"
  | "newsSeq"
  | "settled"
  | "returnedAt"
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
 * Whether a settle holds: the thread has no news since. The runner drops an
 * old settle at a later write, so the rule reads the news itself. A quiet run
 * of an automation, a rename and a task of the agent are no news.
 */
export function isSettled({
  settled,
  newsSeq,
  seq,
}: Pick<ThreadSummary, "settled" | "newsSeq" | "seq">): boolean {
  return settled !== undefined && (newsSeq ?? seq) <= settled.seq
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
 * child that needs the owner brings the row to "active", so a snoozed,
 * settled or working parent never hides it. A snooze or a settle of the
 * child itself holds its need.
 */
export function sectionOf(
  tree: readonly [SectionInput, ...SectionInput[]],
): ThreadSection {
  const held = (thread: SectionInput) =>
    thread.snoozed || isSettled(thread.summary)
  if (tree.some((thread) => thread.needs && !held(thread))) return "active"
  if (tree[0].snoozed) return "snoozed"
  if (isSettled(tree[0].summary)) return "settled"
  return tree.some(works) ? "working" : "active"
}

/**
 * When a thread came to its place in its section, newest first. A need of the
 * owner counts from its start, a return by hand from its time, and a thread
 * that runs keeps its place while it streams.
 */
export function sectionTimeOf({ summary, needs }: SectionInput): number {
  const { lastAt, returnedAt, state, stateSince } = summary
  if (state === "running") return stateSince ?? lastAt ?? 0
  return Math.max(lastAt ?? 0, returnedAt ?? 0, needs ? (stateSince ?? 0) : 0)
}
