// The joined list (desktop shell spec 5.4 and 5.22, protocol 5.8): the
// summaries of each source, joined by thread id. An archived thread
// and a thread in the state `ended` leave the visible list. The default
// list of a source leaves out archived threads (protocol 5.21), and the
// Archived view joins the list of `archived=only` with the same rules.
import type { ThreadRow } from "./gaps"

/**
 * Where a thread runs, for the place name of a row: `mac` for the runner of
 * this Mac ("Mac" in a row, "This Mac" elsewhere), `remote` for a thread of
 * another machine that the owner added.
 */
export type ThreadPlaceKind = "mac" | "remote"

/** One thread of the joined list. */
export type ListThread = {
  /** The key of the source that gave the summary. */
  source: string
  place: ThreadPlaceKind
  summary: ThreadRow
}

/** The summaries of one source. */
export type SourceList = {
  source: string
  summaries: Iterable<ThreadRow>
}

function placeOf(
  summary: ThreadRow,
  ownRunner: string | null,
): ThreadPlaceKind {
  if (ownRunner !== null && summary.runner === ownRunner) return "mac"
  return "remote"
}

/** The newest last entry first. A thread with no entry goes last. */
function byNewest(a: ListThread, b: ListThread): number {
  return (
    (b.summary.lastAt ?? Number.NEGATIVE_INFINITY) -
    (a.summary.lastAt ?? Number.NEGATIVE_INFINITY)
  )
}

/**
 * Each thread of the lists once, newest first, archived and ended ones too.
 * `ownRunner` is the id of the runner of this Mac (its `GET /v1/info`), or
 * null when the app has no runner. A thread lives on one runner. A second
 * runner that names the same id gets no message for the first one, so the
 * first source keeps it.
 */
export function joinLists(
  lists: readonly SourceList[],
  ownRunner: string | null,
): ListThread[] {
  const byId = new Map<string, ListThread>()
  for (const { source, summaries } of lists) {
    for (const summary of summaries) {
      if (byId.has(summary.id)) continue
      byId.set(summary.id, {
        source,
        place: placeOf(summary, ownRunner),
        summary,
      })
    }
  }
  return [...byId.values()].toSorted(byNewest)
}

/** A thread that shows in the list: not archived, and not `ended`. */
export function isVisible(thread: ListThread): boolean {
  return !thread.summary.archived && thread.summary.state !== "ended"
}

/**
 * The archived threads, newest first, for the Archived view (spec 5.17).
 * The store gives it the joined list of `archived=only` (protocol 5.21),
 * not the default list. A source of before the filter can send each
 * thread, so it keeps only the archived ones.
 */
export function archivedThreads(threads: readonly ListThread[]): ListThread[] {
  return threads
    .filter((thread) => thread.summary.archived)
    .toSorted((a, b) => (b.summary.lastAt ?? 0) - (a.summary.lastAt ?? 0))
}

/** The child threads of each thread, by the id of the parent. */
export function childCounts(
  threads: readonly ListThread[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const thread of threads) {
    const { parent } = thread.summary
    if (parent !== undefined) counts.set(parent, (counts.get(parent) ?? 0) + 1)
  }
  return counts
}
