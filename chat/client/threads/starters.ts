import { isSettled, pullRequestStatus, plainTitle } from "../../protocol"
// The starters of the new thread page: up to three threads of the picked
// repository whose next step is the owner's. A failed check that no agent
// fixes comes first, then a thread that needs you, then a pull request
// whose checks pass. They read the owner label of each row, as the sidebar
// does, so a card and its row always agree. A card opens its thread.
import { ownerOf, countsAsNeedsYou } from "../owner-label"
import { shortAge } from "./band"
import {
  isSnoozed,
  ownerInputOf,
  seenSeqOf,
  type ThreadContext,
} from "./needs-you"

import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"

export type Starter = {
  thread: string
  kind: "fix" | "you" | "review"
  /** "Fix the check on #1049", the title of the thread, or "Review #1057". */
  title: string
  /** What waits, then the age of the last event: "2 of 6 checks failed · 12m". */
  line: string
}

const ORDER: Record<Starter["kind"], number> = { fix: 0, you: 1, review: 2 }

/** The most cards the page shows. */
export const STARTER_LIMIT = 3

function withAge(text: string, summary: ThreadRow, now: number): string {
  return summary.lastAt == null
    ? text
    : `${text} · ${shortAge(now - summary.lastAt)}`
}

/** The starter of one thread, or null when its next step is not the owner's. */
function starterOf(thread: ListThread, context: ThreadContext): Starter | null {
  const { summary } = thread
  if (isSnoozed(thread, context.now)) return null
  if (isSettled(summary)) return null
  const owner = ownerOf(
    ownerInputOf(summary, {
      seenSeq: seenSeqOf(summary, context.marks),
      openCard: context.openCards?.get(summary.id) ?? null,
      now: context.now,
    }),
  )
  const open = (summary.pullRequests ?? []).filter((pr) => pr.state === "open")
  if (countsAsNeedsYou(owner, false)) {
    const stuck = open.find(
      (pr) => pr.fixer !== "agent" && pullRequestStatus(pr) === "failed",
    )
    const fix =
      owner.case === "failed-check" || owner.case === "failed-check-unseen"
    if (fix && stuck !== undefined) {
      const failed = stuck.checks.filter((c) => c.state === "failed").length
      return {
        thread: summary.id,
        kind: "fix",
        title: `Fix the check on #${stuck.number}`,
        line: withAge(
          `${failed} of ${stuck.checks.length} checks failed`,
          summary,
          context.now,
        ),
      }
    }
    return {
      thread: summary.id,
      kind: "you",
      title: plainTitle(summary.title) ?? "Untitled thread",
      line: withAge(owner.text, summary, context.now),
    }
  }
  if (owner.who === "ready") {
    const ready = open.find(
      (pr) => pr.draft !== true && pullRequestStatus(pr) === "ready",
    )
    if (ready === undefined) return null
    return {
      thread: summary.id,
      kind: "review",
      title: `Review #${ready.number}`,
      line: withAge(ready.title, summary, context.now),
    }
  }
  return null
}

/**
 * The starters of the threads that `inScope` keeps, by kind, then newest
 * first, at most `STARTER_LIMIT`.
 */
export function startersOf(
  threads: readonly ListThread[],
  context: ThreadContext,
  inScope: (summary: ThreadRow) => boolean,
): Starter[] {
  const found: { starter: Starter; at: number }[] = []
  for (const thread of threads) {
    if (!inScope(thread.summary)) continue
    const starter = starterOf(thread, context)
    if (starter !== null) {
      found.push({ starter, at: thread.summary.lastAt ?? 0 })
    }
  }
  return found
    .toSorted(
      (a, b) => ORDER[a.starter.kind] - ORDER[b.starter.kind] || b.at - a.at,
    )
    .slice(0, STARTER_LIMIT)
    .map((one) => one.starter)
}
