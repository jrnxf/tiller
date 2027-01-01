// The set of threads that need you (desktop shell spec 5.10): each thread
// for which `ownerOf` gives `you`, less a snoozed or a
// settled one. The rule lives in the
// owner label (thread screens spec 5.8, `countsAsNeedsYou`); this file only
// gathers its input from the summary, the open card and the local marks.
import { isSettled, isSnoozeHeld } from "../../protocol"
import { countsAsNeedsYou, ownerOf, type OwnerInput } from "../owner-label"
import { sectionsOf, threadsOfTree } from "./sections"

import type { OpenCard } from "../open-card"
import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"
import type { LocalMarks } from "./marks"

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
  return Math.max(
    summary.seenSeq ?? 0,
    marks.seen[summary.id] ?? 0,
    marks.looked?.[summary.id] ?? 0,
  )
}

/**
 * The input of `ownerOf` for a row: the summary with its gap fields, the
 * seen mark, and the open card when the row has a tail stream. A row with
 * no stream gives the summary only, and `ownerOf` gives its fallback.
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
    ...(summary.pullRequests === undefined
      ? {}
      : { pullRequests: summary.pullRequests }),
    ...(summary.gitWork === undefined ? {} : { gitWork: summary.gitWork }),
    ...(more.now === undefined ? {} : { now: more.now }),
  }
}

/** Whether a thread is snoozed now, from its summary. */
export function isSnoozed(thread: ListThread, now: number): boolean {
  return isSnoozeHeld(thread.summary, now)
}

/** Whether a thread itself is snoozed now or settled, so it is not open. */
export function isOver(thread: ListThread, now: number): boolean {
  return isSnoozed(thread, now) || isSettled(thread.summary)
}

/** The ids of the threads that need you, from the visible threads. */
export function needsYouSet(
  threads: readonly ListThread[],
  context: ThreadContext,
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const thread of threads) {
    const { summary } = thread
    const owner = ownerOf(
      ownerInputOf(summary, {
        seenSeq: seenSeqOf(summary, context.marks),
        openCard: context.openCards?.get(summary.id) ?? null,
        now: context.now,
      }),
    )
    if (countsAsNeedsYou(owner, isOver(thread, context.now)))
      ids.add(summary.id)
  }
  return ids
}

/**
 * The open threads: the ones that the list shows above its "Snoozed" and
 * "Settled" sections, each with its child threads. A snoozed or a settled
 * child is not open under an open parent either. An archived thread is not in
 * `visible`.
 */
export function openThreadsOf(
  visible: readonly ListThread[],
  context: { needsYou: ReadonlySet<string>; now: number },
): ListThread[] {
  const { active, working } = sectionsOf(visible, context)
  return [...active, ...working]
    .flatMap(threadsOfTree)
    .filter((thread) => !isOver(thread, context.now))
}

/**
 * The counts of the count line of the full list (spec 5.8): open, need you
 * and working, of the threads that the list shows. "New" waits on the seen
 * mark in the summary (spec 5.24). `needYou` of all the threads is the one
 * count of spec 5.10. `working` counts the open threads only, as `open` does.
 */
export type ThreadCounts = { open: number; needYou: number; working: number }

export function countsOf(
  visible: readonly ListThread[],
  context: { needsYou: ReadonlySet<string>; now: number },
): ThreadCounts {
  const { needsYou } = context
  const open = openThreadsOf(visible, context)
  return {
    open: open.length,
    needYou: visible.filter((thread) => needsYou.has(thread.summary.id)).length,
    working: open.filter((thread) => thread.summary.state === "running").length,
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
