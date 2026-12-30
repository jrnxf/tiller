// The search of log text (thread protocol spec 5.22): `GET /v1/search`.
// The runner searches the text of the owner's messages, of the agent's
// text, of the questions and of the titles, and gives the best entry of each
// thread. A source with no such path answers `path_unknown`. The text rule
// and the snippet live here, so the runner and a fake source agree. The
// runner store fills its index of older entries with the same rule in SQL
// (runner/store/migrate.ts): a change here needs the same change there.
import { z } from "zod"

import { readArchived, type ArchivedFilter } from "./thread"
import { plainLinks } from "./thread-reference"

/**
 * The fewest characters of `q`, counted as code points: a trigram index
 * matches no shorter text.
 */
export const SEARCH_QUERY_MIN = 3
/** The most characters of `q`, counted as code points. */
export const SEARCH_QUERY_MAX = 200
/** The most threads of one answer. Past it, `more` is true. */
export const SEARCH_THREADS_MAX = 50
/** The most characters of a snippet. */
export const SEARCH_SNIPPET_MAX = 240

/** The query of a search: the words of the owner and the archived filter. */
export type SearchQuery = { q: string; archived: ArchivedFilter }

/**
 * The words of a search as the path takes them, with the white space of each
 * end cut off. Null for words of fewer than 3 or more than 200 characters,
 * or with a control character: SQLite refuses a NUL in a `MATCH` string, and
 * no word of a log needs one.
 */
export function searchWords(q: string): string | null {
  const words = q.trim()
  const size = [...words].length
  if (size < SEARCH_QUERY_MIN || size > SEARCH_QUERY_MAX) return null
  if (/\p{Cc}/u.test(words)) return null
  return words
}

/**
 * The query of `GET /v1/search`, or null for a value that the path does not
 * take (400 `query_invalid`): a `q` that is left out or that `searchWords`
 * refuses, or an `archived` that the list does not take.
 */
export function readSearchQuery(params: URLSearchParams): SearchQuery | null {
  const raw = params.get("q")
  if (raw === null) return null
  const q = searchWords(raw)
  if (q === null) return null
  const archived = readArchived(params.get("archived"))
  if (archived === null) return null
  return { q, archived }
}

type SearchFields = { type: string; [key: string]: unknown }

/**
 * The text to find of an entry other than the title: the owner's message,
 * the text of a text or thinking step, or the questions. Null for any other
 * entry, and for tool output.
 */
export function searchText(event: SearchFields): string | null {
  let text: unknown = null
  if (
    (event.type === "user.message" || event.type === "steer") &&
    typeof event.text === "string"
  ) {
    // The owner searches the words, not the ids of the links.
    text = plainLinks(event.text)
  }
  if (event.type === "step.end" && event.kind !== "tool") text = event.text
  if (event.type === "question" && Array.isArray(event.questions)) {
    const items: unknown[] = event.questions
    text = items
      .map((item) =>
        typeof item === "object" && item !== null && "question" in item
          ? item.question
          : null,
      )
      .filter((question) => typeof question === "string")
      .join("\n")
  }
  return typeof text === "string" && text !== "" ? text : null
}

/**
 * The title that an entry sets: a string for `thread.start` or
 * `thread.update` with a title (an empty one clears it), or undefined.
 */
export function titleText(event: SearchFields): string | undefined {
  if (event.type !== "thread.start" && event.type !== "thread.update") {
    return undefined
  }
  return typeof event.title === "string" ? event.title : undefined
}

/**
 * Up to 240 characters of the text around the first match of `q`, on one
 * line. A cut end has `…`. The trigram index has no case, so the match has
 * none either. With no match in the text (a case fold that changes the
 * length), the snippet is the start of the text.
 */
export function snippetOf(text: string, q: string): string {
  const line = text.replaceAll(/\s+/g, " ").trim()
  if (line.length <= SEARCH_SNIPPET_MAX) return line
  const words = q.replaceAll(/\s+/g, " ").trim()
  const at = Math.max(line.toLowerCase().indexOf(words.toLowerCase()), 0)
  // Two characters for the `…` of each end.
  const room = SEARCH_SNIPPET_MAX - 2
  let start = Math.max(at - Math.floor((room - words.length) / 2), 0)
  const end = Math.min(start + room, line.length)
  start = Math.max(end - room, 0)
  return (
    (start > 0 ? "…" : "") +
    cutPair(line.slice(start, end)) +
    (end < line.length ? "…" : "")
  )
}

/** A slice without a half of a surrogate pair at either end. */
function cutPair(slice: string): string {
  let out = slice
  if (/^[\uDC00-\uDFFF]/.test(out)) out = out.slice(1)
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1)
  return out
}

/** The best entry of one thread: its `seq` and the text around the match. */
export const searchHitSchema = z.looseObject({
  thread: z.string(),
  seq: z.number().int().nonnegative(),
  snippet: z.string().max(SEARCH_SNIPPET_MAX),
})
export type SearchHit = z.infer<typeof searchHitSchema>

/**
 * The answer of `GET /v1/search`: at most 50 hits, best first, one for each
 * thread. `more` is true when more than 50 threads match.
 */
export const searchAnswerSchema = z.looseObject({
  hits: z.array(searchHitSchema),
  more: z.boolean(),
})
export type SearchAnswer = z.infer<typeof searchAnswerSchema>
