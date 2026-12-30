// The search of log text of the fake runner (thread protocol 5.22): `GET
// /v1/search`, with the text rule and the snippet of the protocol. A plain
// search with no case stands in for the trigram index. The threads keep
// the list order, and the best entry of a thread is its latest match.
import {
  matchesArchived,
  readSearchQuery,
  SEARCH_THREADS_MAX,
  searchText,
  snippetOf,
  titleText,
  type SearchHit,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

export const searchModule: FakeModule = {
  name: "search",
  handle(request, url, store) {
    if (url.pathname !== "/v1/search" || request.method !== "GET") return null
    const query = readSearchQuery(url.searchParams)
    if (query === null) {
      return problem(
        400,
        "query_invalid",
        "q must have 3 to 200 characters and no control character, and archived must be exclude or only.",
      )
    }
    const words = query.q.toLowerCase()
    const hits: SearchHit[] = []
    for (const summary of store.summaries()) {
      if (!matchesArchived(summary, query.archived)) continue
      const entries = store.thread(summary.id)?.entries ?? []
      // The title row is the last title that the log set.
      const title = entries.findLast((entry) => {
        return titleText(entry.event) !== undefined
      })
      const found = entries.findLast((entry) => {
        const text =
          entry === title
            ? titleText(entry.event)
            : (searchText(entry.event) ?? undefined)
        return text?.toLowerCase().includes(words) === true
      })
      if (found === undefined) continue
      const text =
        (found === title ? titleText(found.event) : searchText(found.event)) ??
        ""
      hits.push({
        thread: summary.id,
        seq: found.seq,
        snippet: snippetOf(text, query.q),
      })
    }
    return Response.json({
      hits: hits.slice(0, SEARCH_THREADS_MAX),
      more: hits.length > SEARCH_THREADS_MAX,
    })
  },
}
