// The search of log text of the fake runner (thread protocol 5.22): `GET
// /v1/search`, with the text rule and the snippet of the protocol. A plain
// search with no case stands in for the trigram index. The hit of a thread
// is its latest match, and the threads keep the list order.
import { matchThreads } from "@jrnxf/tiller/chat/client"
import {
  readSearchQuery,
  SEARCH_THREADS_MAX,
  searchTerms,
  searchText,
  snippetOf,
  type SearchAnswer,
  type SearchHit,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

export const searchModule: FakeModule = {
  name: "search",
  handle(request, url, store) {
    if (url.pathname !== "/v1/search" || request.method !== "GET") return null
    const q = readSearchQuery(url.searchParams)
    if (q === null) {
      return problem(
        400,
        "query_invalid",
        "q must have 1 to 200 characters and no control character.",
      )
    }
    const { long, short } = searchTerms(q.toLowerCase())
    const summaries = store.summaries()
    const hits: SearchHit[] = []
    for (const summary of long.length === 0 ? [] : summaries) {
      const entries = store.thread(summary.id)?.entries ?? []
      const found = entries.findLast((entry) => {
        const text = searchText(entry.event)?.toLowerCase()
        return [...long, ...short].every((word) => text?.includes(word))
      })
      if (found === undefined) continue
      hits.push({
        thread: summary.id,
        seq: found.seq,
        at: found.at,
        snippet: snippetOf(searchText(found.event) ?? "", q),
      })
    }
    const named = new Set(hits.map((hit) => hit.thread))
    const gone = summaries.filter((summary) => summary.archived)
    const byTitle = new Set(matchThreads(gone, q).map((summary) => summary.id))
    return Response.json({
      hits: hits.slice(0, SEARCH_THREADS_MAX),
      more: hits.length > SEARCH_THREADS_MAX,
      archived: gone.filter(({ id }) => named.has(id) || byTitle.has(id)),
    } satisfies SearchAnswer)
  },
}
