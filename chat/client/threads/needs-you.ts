// The set of threads that need you (desktop shell spec 5.10): each thread
// for which `ownerOf` gives `you`, less a snoozed one. The rule lives in the
// owner label (thread screens spec 5.8, `countsAsNeedsYou`); this file only
// gathers its input from the summary, the open card and the local marks.
import { HOST_RUNNER } from "../../protocol"
import { countsAsNeedsYou, ownerOf, type OwnerInput } from "../owner-label"
import { snoozeHolds, type LocalMarks } from "./marks"

import type { OpenCard } from "../open-card"
import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"

/** What the list knows of a thread past its summary. */
export type ThreadContext = {
  marks: LocalMarks
  /** The open card of each thread with a tail stream, by id (spec 5.10). */
  openCards?: ReadonlyMap<string, OpenCard>
  now: number
}

/**
 * The seen mark of a thread: the larger of the mark of its source and the
 * local mark of this device (protocol 5.8).
 */
export function seenSeqOf(summary: ThreadRow, marks: LocalMarks): number {
  return Math.max(summary.seenSeq ?? 0, marks.seen[summary.id] ?? 0)
}

/**
 * The input of `ownerOf` for a row: the summary with its gap fields, the
 * seen mark, and the open card when the row has a tail stream. A row with
 * no stream gives the summary only, and `ownerOf` gives its fallback. The
 * pull requests of a host thread stay out: the host stores no checks, and
 * an empty check list would read "Checks pass" (hub copy spec 5.14).
 */
export function ownerInputOf(
  summary: ThreadRow,
  more: { seenSeq: number; openCard?: OpenCard | null; now?: number },
): OwnerInput {
  return {
    state: summary.state,
    lastSeq: summary.workSeq ?? summary.seq,
    seenSeq: more.seenSeq,
    ...(more.openCard == null ? {} : { openCard: more.openCard }),
    ...(summary.lastResult === undefined
      ? {}
      : { lastResult: summary.lastResult }),
    ...(summary.limit === undefined ? {} : { limit: summary.limit }),
    ...(summary.lastCardAnswer === undefined
      ? {}
      : { lastCardAnswer: summary.lastCardAnswer }),
    ...(summary.pullRequests === undefined || summary.runner === HOST_RUNNER
      ? {}
      : { pullRequests: summary.pullRequests }),
    ...(more.now === undefined ? {} : { now: more.now }),
  }
}

/**
 * Whether a thread is snoozed now. A host thread has its snooze from the
 * host API, and a Mac thread from the local marks (spec 5.17).
 */
export function isSnoozed(
  thread: ListThread,
  marks: LocalMarks,
  now: number,
): boolean {
  const { summary } = thread
  if (thread.place === "host") {
    return summary.snoozedUntil != null && summary.snoozedUntil > now
  }
  return snoozeHolds(marks.snoozes[summary.id], now)
}

/** The ids of the threads that need you, from the visible threads. */
export function needsYouSet(
  threads: readonly ListThread[],
  context: ThreadContext,
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const thread of threads) {
    const { summary } = thread
    // The Mac of a removed runner answers nothing, so its thread waits on
    // no one (hub copy spec 5.9).
    if (summary.owner?.removed === true) continue
    const owner = ownerOf(
      ownerInputOf(summary, {
        seenSeq: seenSeqOf(summary, context.marks),
        openCard: context.openCards?.get(summary.id) ?? null,
        now: context.now,
      }),
    )
    const snoozed = isSnoozed(thread, context.marks, context.now)
    if (countsAsNeedsYou(owner, snoozed)) ids.add(summary.id)
  }
  return ids
}

/**
 * The counts of the count line of the full list (spec 5.8): open, need you
 * and working. "New" waits on the seen mark in the summary (spec 5.24).
 * `needYou` is the one count of spec 5.10: the threads that need you and
 * the run profiles that wait for your approval.
 */
export type ThreadCounts = { open: number; needYou: number; working: number }

export function countsOf(
  visible: readonly ListThread[],
  needsYou: ReadonlySet<string>,
  profileWaits: number,
): ThreadCounts {
  return {
    open: visible.length,
    needYou: needsYou.size + profileWaits,
    working: visible.filter((thread) => thread.summary.state === "running")
      .length,
  }
}

/**
 * The groups of the "Needs you" filter (spec 5.10): each group with only
 * its threads that need you, and no empty group. The filter shows the
 * threads of the one count, so its rows and the count line agree.
 */
export function needsYouGroups<G extends { threads: readonly ListThread[] }>(
  groups: readonly G[],
  needsYou: ReadonlySet<string>,
): (G & { count: number })[] {
  return groups
    .map((group) => {
      const threads = group.threads.filter((thread) =>
        needsYou.has(thread.summary.id),
      )
      return { ...group, threads, count: threads.length }
    })
    .filter((group) => group.count > 0)
}
