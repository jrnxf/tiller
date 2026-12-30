// The search over the summaries (desktop shell spec 5.11): the title, the
// repository, the branch, the provider and the model. It runs in the core,
// with no request. A search of the text in the logs is a gap (spec 5.24).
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
 * The threads whose fields hold each word of the query. The threads whose
 * title holds each word come first, so a word of a title finds its thread
 * at the top (desktop shell issue 08). Each part keeps the list order. An
 * empty query keeps each thread.
 */
export function searchThreads(
  threads: readonly ListThread[],
  query: string,
): ListThread[] {
  const words = wordsOf(query)
  if (words.length === 0) return [...threads]
  const byTitle: ListThread[] = []
  const byOther: ListThread[] = []
  for (const thread of threads) {
    const title = titleOf(thread.summary).toLowerCase()
    if (words.every((word) => title.includes(word))) {
      byTitle.push(thread)
      continue
    }
    const haystack = `${title}\n${restOf(thread.summary)}`
    if (words.every((word) => haystack.includes(word))) byOther.push(thread)
  }
  return [...byTitle, ...byOther]
}
