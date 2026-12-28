// When a thread settles by itself (thread sections spec 4.6): one pure rule.
// The loop of `loop.ts` gathers its input and sends the settle.
import {
  isSettled,
  isSnoozeHeld,
  sectionOf,
  sectionTimeOf,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

/** One thread of the tree, as the rule reads it. */
export type SettleThread = {
  summary: Pick<
    ThreadSummary,
    | "archived"
    | "lastAt"
    | "lastResult"
    | "needsYou"
    | "newsSeq"
    | "parent"
    | "pullRequests"
    | "returnedAt"
    | "seq"
    | "settled"
    | "snooze"
    | "startedBy"
    | "state"
    | "stateSince"
    | "tasks"
  >
  /** The `newsSeq` when the owner took the thread back, or null. */
  keptSeq: number | null
  /** A message waits in the queue. */
  queued: boolean
  /** Each linked pull request, with the time it ended, or null while open. */
  pullRequests: readonly { endedAt: number | null }[]
  /** The time of the last message of the owner in the thread, or null. */
  ownerMessageAt: () => number | null
}

/** The settings of the owner that the rule reads. */
export type SettleSettings = {
  /** "Settle after no activity", in days, or null for off. */
  settleAfterDays: number | null
  /** "Settle when the pull request ends". */
  settleOnPullRequestEnd: boolean
  /** "Keep threads with an open pull request". */
  keepOpenPullRequests: boolean
}

const DAY = 24 * 60 * 60_000

/** The thread runs, waits for the owner, or holds a message to run. */
function busy({ summary, queued }: SettleThread, now: number): boolean {
  if (queued || summary.needsYou) return true
  // The marks go first: a snooze or a settle would hide the work.
  const { settled: _settled, snooze: _snooze, ...bare } = summary
  return sectionOf([{ summary: bare, needs: false }], now) === "working"
}

/**
 * The time to settle a thread with, or null to leave it. `tree` holds the
 * thread first, then its children: they settle with it, so the work, the
 * pull requests and the messages of a child count as those of the thread.
 * The time is the last activity, so the Settled list keeps a true order.
 */
export function autoSettleAt(
  tree: readonly [SettleThread, ...SettleThread[]],
  settings: SettleSettings,
  now: number,
): number | null {
  const [{ summary, keptSeq }] = tree
  if (summary.archived || summary.parent !== undefined) return null
  if (isSettled(summary)) return null
  // The owner took it back, and nothing new came since.
  if (keptSeq !== null && (summary.newsSeq ?? summary.seq) === keptSeq) {
    return null
  }
  if (tree.some((thread) => busy(thread, now))) return null

  const activity = Math.max(
    ...tree.map((thread) =>
      sectionTimeOf({ summary: thread.summary, needs: false }, now),
    ),
  )
  const pulls = tree.flatMap((thread) => thread.pullRequests)
  const ends = pulls.flatMap(({ endedAt }) => endedAt ?? [])
  const openPull = ends.length < pulls.length

  if (settings.settleOnPullRequestEnd && ends.length > 0 && !openPull) {
    const asked = Math.max(...tree.map((one) => one.ownerMessageAt() ?? 0))
    if (Math.max(...ends) >= asked) return activity
  }

  if (settings.settleAfterDays === null) return null
  const quietAutomation =
    summary.startedBy !== undefined &&
    summary.lastResult != null &&
    summary.newsSeq === 0
  if (quietAutomation && !openPull) return activity
  if (openPull && settings.keepOpenPullRequests) return null
  if (isSnoozeHeld(summary, now)) return null
  return now - activity >= settings.settleAfterDays * DAY ? activity : null
}
