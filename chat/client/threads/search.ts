// The search over the summaries (desktop shell spec 5.11): the title, the
// repository, the branch, the provider and the model. It runs in the core,
// with no request. The runner searches its archived threads with the same rule
// (thread protocol 5.22).
import { plainTitle } from "../../protocol"

import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"

/** The title of a summary, or "New thread" for one with none (thread screens 5.2). */
export function titleOf(summary: ThreadRow): string {
  return plainTitle(summary.title) ?? "New thread"
}

/** The fields of a summary after its title, lowercase. */
function restOf(summary: ThreadRow): string {
  return [
    summary.place.repository ?? "",
    summary.place.folder ?? "",
    summary.place.branch ?? "",
    summary.provider,
    summary.model,
  ]
    .join("\n")
    .toLowerCase()
}

/** The words of a query, lowercase. The palette splits its query with it too. */
export function wordsOf(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/**
 * The summaries whose fields hold each word of the query. The threads whose
 * title holds each word come first, so a word of a title finds its thread
 * at the top (desktop shell issue 08). Each part keeps the list order. An
 * empty query keeps each thread.
 */
export function matchThreads<Row extends ThreadRow>(
  rows: readonly Row[],
  query: string,
): Row[] {
  const words = wordsOf(query)
  if (words.length === 0) return [...rows]
  const byTitle: Row[] = []
  const byOther: Row[] = []
  for (const row of rows) {
    if (titleHolds(row, words)) {
      byTitle.push(row)
      continue
    }
    const haystack = `${titleOf(row).toLowerCase()}\n${restOf(row)}`
    if (words.every((word) => haystack.includes(word))) byOther.push(row)
  }
  return [...byTitle, ...byOther]
}

/** True when the title that shows holds each word of `wordsOf`. */
export function titleHolds(
  summary: ThreadRow,
  words: readonly string[],
): boolean {
  const title = titleOf(summary).toLowerCase()
  return words.every((word) => title.includes(word))
}

/** `matchThreads` over the rows of a list. */
export function searchThreads(
  threads: readonly ListThread[],
  query: string,
): ListThread[] {
  const byRow = new Map(threads.map((thread) => [thread.summary, thread]))
  return matchThreads([...byRow.keys()], query).flatMap(
    (summary) => byRow.get(summary) ?? [],
  )
}
