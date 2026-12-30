// The search of log text (thread protocol spec 5.22): `GET /v1/search`.
// The runner searches the text of the owner's messages, of the agent's
// answers and of the questions, and gives the newest entry of each thread
// that holds the words. The answer covers the archived threads too, and
// carries their summaries. A source with no such path answers
// `path_unknown`. The text rule and the snippet live here, so the runner and
// a fake source agree. The runner store fills its index of older entries
// with the same rule in SQL (runner/store/migrate.ts): a change here needs a
// step there.
import { z } from "zod"

import { threadSummarySchema, type ArchivedFilter } from "./thread"
import { plainLinks } from "./thread-reference"

/**
 * The fewest characters of a word that the log search takes, counted as code
 * points: a trigram index matches no shorter text. A shorter `q` finds only
 * the titles of archived threads.
 */
export const SEARCH_QUERY_MIN = 3
/** The most characters of `q`, counted as code points. */
export const SEARCH_QUERY_MAX = 200
/** The most threads of one answer. Past it, `more` is true. */
export const SEARCH_THREADS_MAX = 50
/** The most characters of a snippet. */
export const SEARCH_SNIPPET_MAX = 240

/** The query of a search of the log text. */
export type SearchQuery = {
  q: string
  /** Left out: each thread, archived or not. */
  archived?: ArchivedFilter
  /** Finds a thread by its title too, at the entry that set it. */
  titles?: true
}

const sizeOf = (text: string) => [...text].length

/**
 * The words of a search as the path takes them, with the white space of each
 * end cut off, and each accent as one character with its letter, as a
 * keyboard writes it. Null for words of fewer than `min` or more than 200
 * characters, or with a control character: SQLite refuses a NUL in a `MATCH`
 * string, and no word of a log needs one.
 */
export function searchWords(q: string, min = SEARCH_QUERY_MIN): string | null {
  const words = q.trim().normalize("NFC")
  const size = sizeOf(words)
  if (size < min || size > SEARCH_QUERY_MAX) return null
  if (/\p{Cc}/u.test(words)) return null
  return words
}

/**
 * The query of `GET /v1/search`, or null for a `q` that the path does not take
 * (400 `query_invalid`): one that is left out, that is empty or too long, or
 * that holds a control character.
 */
export function readSearchQuery(params: URLSearchParams): string | null {
  return searchWords(params.get("q") ?? "", 1)
}

/**
 * The words that an entry must hold, each of them, in any order. The index
 * finds the `long` ones, and the `short` ones only filter what it found. With
 * no long word, the whole `q` is one text to find ("a b"), or nothing when it
 * is too short.
 */
export function searchTerms(q: string): { long: string[]; short: string[] } {
  const words = [...new Set(q.split(/\s+/).filter(Boolean))]
  const long = words.filter((word) => sizeOf(word) >= SEARCH_QUERY_MIN)
  if (long.length > 0) {
    const short = words.filter((word) => !long.includes(word))
    return { long, short }
  }
  return { long: sizeOf(q) >= SEARCH_QUERY_MIN ? [q] : [], short: [] }
}

/** A pattern of any of the texts, each one as plain text, with no case. */
function patternOf(texts: readonly string[]): RegExp {
  // The longest first, so "threads" is not cut at "thread".
  const plain = texts
    .toSorted((a, b) => b.length - a.length)
    .map((text) => text.replaceAll(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`))
  return new RegExp(plain.join("|"), "giu")
}

/**
 * The text in parts, with each word that the search found marked. The parts
 * are plain text: a view draws them as text, never as HTML.
 */
export function markedParts(
  text: string,
  q: string,
): { text: string; marked: boolean }[] {
  const { long } = searchTerms(q)
  if (long.length === 0) return [{ text, marked: false }]
  const parts: { text: string; marked: boolean }[] = []
  let from = 0
  for (const match of text.matchAll(patternOf(long))) {
    if (match.index > from) {
      parts.push({ text: text.slice(from, match.index), marked: false })
    }
    parts.push({ text: match[0], marked: true })
    from = match.index + match[0].length
  }
  if (from < text.length) parts.push({ text: text.slice(from), marked: false })
  return parts
}

/**
 * Where a line shows what the search found: at the whole `q`, else at its
 * longest word. Minus 1 when the line holds neither.
 */
export function matchIndex(line: string, q: string): number {
  const at = line.search(patternOf([q]))
  if (at !== -1) return at
  const [first] = searchTerms(q).long.toSorted((a, b) => b.length - a.length)
  return first === undefined ? -1 : line.search(patternOf([first]))
}

type SearchFields = { type: string; [key: string]: unknown }

/**
 * The text to find of an entry other than the title: the owner's message, an
 * answer of the agent, or its questions. Null for any other entry, for tool
 * output and for thinking.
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
  if (event.type === "step.end" && event.kind === "text") text = event.text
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
 * Up to 240 characters of the text around the match of `q` (`matchIndex`), on
 * one line. A cut end has `…`. With no match in the line (the words stand on
 * two lines, or a case fold that the pattern lacks), the snippet is the start
 * of the text.
 */
export function snippetOf(text: string, q: string): string {
  const line = text.replaceAll(/\s+/g, " ").trim()
  if (line.length <= SEARCH_SNIPPET_MAX) return line
  const at = Math.max(matchIndex(line, q), 0)
  // Two characters for the `…` of each end.
  const room = SEARCH_SNIPPET_MAX - 2
  let start = Math.max(at - Math.floor((room - q.length) / 2), 0)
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

/**
 * The newest entry of one thread that holds the words: its `seq`, its time and
 * the text around the match.
 */
export const searchHitSchema = z.looseObject({
  thread: z.string(),
  seq: z.number().int().nonnegative(),
  /** The time of the entry, in ms. An older source sends none. */
  at: z.number().optional(),
  snippet: z.string().max(SEARCH_SNIPPET_MAX),
})
export type SearchHit = z.infer<typeof searchHitSchema>

/**
 * The hits of a search: at most 50, newest first, one for each thread. `more`
 * is true when more threads can match.
 */
export type SearchHits = { hits: SearchHit[]; more: boolean }

/**
 * The answer of `GET /v1/search`. The default list of a source leaves out the
 * archived threads, so `archived` holds the summary of each one that a hit
 * names, and of at most 50 whose title or place holds the words, newest
 * first. An older source sends none.
 */
export const searchAnswerSchema = z.looseObject({
  hits: z.array(searchHitSchema),
  more: z.boolean(),
  archived: z.array(threadSummarySchema).optional(),
})
export type SearchAnswer = z.infer<typeof searchAnswerSchema>
