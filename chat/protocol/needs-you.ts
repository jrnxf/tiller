// The "needs you" mark of a summary (spec 5.18): the part of the owner label
// (thread screens spec 5.8) that reads the summary alone. The runner sets
// `needsYou` with it, and `ownerOf` of the app calls it for its "you" rows,
// so for one seen mark the wire and the row agree.
import { turnFailed } from "./failed-turn"
import { landedAfter } from "./landed"

import type { SessionState } from "./session"
import type {
  LastResult,
  LimitStop,
  PullRequestView,
  SummaryCardAnswer,
  ThreadGitWork,
} from "./thread"

/** The cut turns that wait for the owner to type (thread screens spec 5.9). */
export const CUT_WAITS: ReadonlySet<string> = new Set([
  "runner_restart_approval",
  "runner_restart_limit",
  "runner_restart_setting",
])

/**
 * Whether a limit still holds at `now` (thread screens spec 5.8): until its
 * reset time. A limit with no reset time, or a reader with no time, holds.
 */
export function limitHolds(
  limit: Pick<LimitStop, "resetsAt">,
  now: number | undefined,
): boolean {
  return limit.resetsAt === null || now === undefined
    ? true
    : now < limit.resetsAt * 1000
}

/** The state of a pull request, from its checks: the worst one wins. */
export function pullRequestStatus(
  pr: Pick<PullRequestView, "checks">,
): "failed" | "running" | "ready" {
  if (pr.checks.some((check) => check.state === "failed")) return "failed"
  if (pr.checks.some((check) => check.state === "running")) return "running"
  return "ready"
}

/** What the mark reads of a summary. Each field but the state is optional. */
export type NeedsYouSummary = {
  state: SessionState
  /** The last `seq` of the thread. Absent: 0. */
  seq?: number
  /** The last `seq` with no reminder after it. Absent: `seq`. */
  workSeq?: number
  lastResult?:
    | (Pick<LastResult, "status" | "subtype" | "cancelled"> &
        Partial<Pick<LastResult, "at" | "cutAt">>)
    | null
  limit?: Pick<LimitStop, "resetsAt"> | null
  /** An answer that this version does not know reads as no answer. */
  lastCardAnswer?: Pick<SummaryCardAnswer, "answer"> | null
  /** The pull requests of the thread, also a closed or merged one. */
  pullRequests?: readonly Pick<
    PullRequestView,
    "state" | "checks" | "fixer" | "endedAt"
  >[]
  /** What the thread left in its folder. Absent: nobody knows. */
  gitWork?: ThreadGitWork
}

/**
 * The seen mark of the reader and the time now. The source passes its own
 * `seenSeq`. The app passes the larger of `seenSeq` and its local mark.
 */
export type NeedsYouSeen = {
  seenSeq: number
  /** The time now, in ms, for the end of a limit. Absent: a limit holds. */
  now?: number
}

/** The row of the table of thread screens spec 5.8 that gives `you`. */
export type NeedsYouCase =
  | "waiting"
  | "cut-turn"
  | "limit"
  | "failed-unseen"
  | "failed-check"

/**
 * Whether the last turn failed, by thread screens spec 5.8 at `now`: the
 * state `failed`, or, while no turn runs, a failed last `result`. A cut turn
 * that waits and a limit that holds never count as failed.
 */
export function summaryTurnFailed(
  summary: NeedsYouSummary,
  now: number | undefined,
): boolean {
  const { state } = summary
  const result = summary.lastResult ?? null
  const noTurnRuns = state === "idle" || state === "failed"
  if (!noTurnRuns) return false
  if (result !== null && CUT_WAITS.has(result.subtype)) return false
  if (summary.limit != null && limitHolds(summary.limit, now)) return false
  if (state === "failed") return true
  // A cancel or a deny of an older turn never hides a real `failed` state.
  return (
    result !== null &&
    turnFailed({
      status: result.status,
      subtype: result.subtype,
      cancelled: result.cancelled === true,
      denied: deniedOf(summary),
      // The limit is checked above.
      limited: false,
    })
  )
}

/** The last turn ended with an error after the owner denied its card. */
function deniedOf(summary: NeedsYouSummary): boolean {
  return (
    summary.lastCardAnswer?.answer === "deny" &&
    summary.lastResult?.status === "error"
  )
}

/**
 * The row of the table that gives `you` for a summary, or null when the
 * thread waits on no one or on the agent. A card of the stream gives its own
 * rows before these: they are `waiting` here.
 */
export function needsYouCaseOf(
  summary: NeedsYouSummary,
  seen: NeedsYouSeen,
): NeedsYouCase | null {
  const { state } = summary
  if (state === "waiting") return "waiting"
  const noTurnRuns = state === "idle" || state === "failed"
  if (!noTurnRuns) return null
  const result = summary.lastResult ?? null
  // A cut turn waits for the owner until a merge after the cut landed its
  // work: the merge did what the cut card asked, so nothing is left.
  if (
    result !== null &&
    CUT_WAITS.has(result.subtype) &&
    !landedAfter(summary, result.cutAt ?? result.at ?? Infinity)
  ) {
    return "cut-turn"
  }
  if (summary.limit != null && limitHolds(summary.limit, seen.now)) {
    return "limit"
  }
  if (
    summaryTurnFailed(summary, seen.now) &&
    (summary.workSeq ?? summary.seq ?? 0) > seen.seenSeq
  ) {
    return "failed-unseen"
  }
  // A failed check that no agent fixes. "Stopped", the deny of a card,
  // comes first (thread screens spec 5.8).
  const stuck = (summary.pullRequests ?? []).some(
    (pr) =>
      pr.state === "open" &&
      pr.fixer !== "agent" &&
      pullRequestStatus(pr) === "failed",
  )
  if (stuck && !deniedOf(summary)) return "failed-check"
  return null
}

/**
 * Whether a thread needs the owner (spec 5.18): `ownerOf` of the summary
 * alone gives `you`. With no `seen`, the mark of the summary and no time.
 */
export function needsYouOf(
  summary: NeedsYouSummary & { seenSeq?: number },
  seen: NeedsYouSeen = { seenSeq: summary.seenSeq ?? 0 },
): boolean {
  return needsYouCaseOf(summary, seen) !== null
}
