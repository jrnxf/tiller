// The joined list (desktop shell spec 5.4 and 5.22, protocol 5.8): the
// summaries of each source, joined by thread id. For a thread of the runner
// of this Mac, the runner wins over the copy of the hub, also when the
// runner has dropped it: once the runner list is loaded, a hub copy of a
// thread of this Mac that the runner does not list stays out (the copy is
// never ahead of the log, hub copy spec rule 1). An archived thread
// and a thread in the state `ended` leave the visible list. The default
// list of a source leaves out archived threads (protocol 5.21), and the
// Archived view joins the list of `archived=only` with the same rules.
import type { ThreadRow } from "./gaps"
import type { SourceKind } from "./sources"

/**
 * Where a thread runs, for the place name of a row: `mac` for the runner of
 * this Mac ("Mac" in a row, "This Mac" elsewhere), `remote` for a thread of
 * another runner that a hub copies.
 */
export type ThreadPlaceKind = "mac" | "remote"

/** One thread of the joined list. */
export type ListThread = {
  /** The key of the source that gave the summary. */
  source: string
  sourceKind: SourceKind
  place: ThreadPlaceKind
  summary: ThreadRow
}

/** The summaries of one source. */
export type SourceList = {
  source: string
  kind: SourceKind
  summaries: Iterable<ThreadRow>
  /** The source gave its whole list once. */
  loaded: boolean
}

function placeOf(
  summary: ThreadRow,
  ownRunner: string | null,
): ThreadPlaceKind {
  if (ownRunner !== null && summary.runner === ownRunner) return "mac"
  return "remote"
}

/**
 * Which of two summaries of one thread the list shows. The runner of this
 * Mac wins for its own thread. Else the one with the newer last entry wins,
 * so a copy that is behind never hides a newer one.
 */
function wins(next: ListThread, held: ListThread): boolean {
  const own = (thread: ListThread) =>
    thread.sourceKind === "runner" && thread.place === "mac"
  if (own(next) !== own(held)) return own(next)
  // A thread lives on one runner. A second runner that names the same id gets
  // no message for the first one, so the first source keeps it.
  if (next.sourceKind === "runner" && held.sourceKind === "runner") return false
  return next.summary.seq > held.summary.seq
}

/** The newest last entry first. A thread with no entry goes last. */
function byNewest(a: ListThread, b: ListThread): number {
  return (
    (b.summary.lastAt ?? Number.NEGATIVE_INFINITY) -
    (a.summary.lastAt ?? Number.NEGATIVE_INFINITY)
  )
}

/**
 * The ids of the threads that the runner of this Mac lists, or null while
 * no runner list is loaded.
 */
function ownIds(lists: readonly (SourceList & { rows: ThreadRow[] })[]) {
  const loaded = lists.filter((list) => list.kind === "runner" && list.loaded)
  if (loaded.length === 0) return null
  return new Set(loaded.flatMap((list) => list.rows.map((row) => row.id)))
}

/**
 * Each thread of the lists once, newest first, archived and ended ones too.
 * `ownRunner` is the id of the runner of this Mac (its `GET /v1/info`), or
 * null when the app has no runner. A hub row of a thread of this Mac stays
 * out when the loaded runner list does not hold the thread: the owner
 * deleted it on this Mac, and the copy has not caught up.
 */
export function joinLists(
  lists: readonly SourceList[],
  ownRunner: string | null,
): ListThread[] {
  const read = lists.map((list) => ({ ...list, rows: [...list.summaries] }))
  const own = ownRunner === null ? null : ownIds(read)
  const byId = new Map<string, ListThread>()
  for (const list of read) {
    for (const summary of list.rows) {
      if (
        list.kind === "hub" &&
        own !== null &&
        summary.runner === ownRunner &&
        !own.has(summary.id)
      ) {
        continue
      }
      const next: ListThread = {
        source: list.source,
        sourceKind: list.kind,
        place: placeOf(summary, ownRunner),
        summary,
      }
      const held = byId.get(summary.id)
      if (held === undefined || wins(next, held)) byId.set(summary.id, next)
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
