// The joined list (desktop shell spec 5.4 and 5.22, protocol 5.8): the
// summaries of each source, joined by thread id. For a thread of a runner
// that the app reads, the runner wins over the copy of the hub, also when the
// runner has dropped it: once the list of that runner is loaded, a hub copy of
// a thread of it that the runner does not list stays out (the copy is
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
  /** The id of the runner of a `runner` source, or null before its info. */
  runner?: string | null
}

function placeOf(
  summary: ThreadRow,
  ownRunner: string | null,
): ThreadPlaceKind {
  if (ownRunner !== null && summary.runner === ownRunner) return "mac"
  return "remote"
}

/**
 * Which of two summaries of one thread the list shows. A runner wins over a
 * copy of a hub, so a message goes to the machine itself. Of two hubs, the one
 * with the newer last entry wins.
 */
function wins(next: ListThread, held: ListThread): boolean {
  if (next.sourceKind !== held.sourceKind) return next.sourceKind === "runner"
  // A thread lives on one runner. A second runner that names the same id gets
  // no message for the first one, so the first source keeps it.
  if (next.sourceKind === "runner") return false
  return next.summary.seq > held.summary.seq
}

/** The newest last entry first. A thread with no entry goes last. */
function byNewest(a: ListThread, b: ListThread): number {
  return (
    (b.summary.lastAt ?? Number.NEGATIVE_INFINITY) -
    (a.summary.lastAt ?? Number.NEGATIVE_INFINITY)
  )
}

/** The ids of the threads that each loaded runner lists, by its id. */
function listedIds(lists: readonly (SourceList & { rows: ThreadRow[] })[]) {
  return new Map(
    lists.flatMap(({ kind, loaded, runner, rows }) =>
      kind === "runner" && loaded && runner !== null && runner !== undefined
        ? [[runner, new Set(rows.map((row) => row.id))] as const]
        : [],
    ),
  )
}

/**
 * Each thread of the lists once, newest first, archived and ended ones too.
 * `ownRunner` is the id of the runner of this Mac (its `GET /v1/info`), or
 * null when the app has no runner. A hub row of a thread of a runner that the
 * app reads stays out when the loaded list of that runner does not hold the
 * thread: the owner deleted it there, and the copy has not caught up.
 */
export function joinLists(
  lists: readonly SourceList[],
  ownRunner: string | null,
): ListThread[] {
  const read = lists.map((list) => ({ ...list, rows: [...list.summaries] }))
  const listed = listedIds(read)
  const byId = new Map<string, ListThread>()
  for (const list of read) {
    for (const summary of list.rows) {
      if (
        list.kind === "hub" &&
        listed.get(summary.runner)?.has(summary.id) === false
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
