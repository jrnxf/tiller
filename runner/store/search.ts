// The query of the log search (thread protocol 5.22). The table `search_rows`
// holds the text of each entry that has text to find (`searchText` and
// `titleText` of `chat/protocol`), and its id names the thread and the entry
// (`searchRowid`). The FTS5 table `search_index` (./migrate.ts) indexes that
// text with the trigram tokenizer. The store writes the rows in the
// transaction of the entry.
import {
  SEARCH_THREADS_MAX,
  searchTerms,
  snippetOf,
  type SearchHits,
  type SearchQuery,
} from "@jrnxf/tiller/chat/protocol"
import { sql } from "drizzle-orm"

import { run } from "./run"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/**
 * The id of an entry in `search_rows`: the key of its thread in
 * `search_threads` in the high bits, and the `seq` in the low 32 bits. A
 * key under 2^31 keeps the id under 2^63, the largest rowid of SQLite.
 */
export function searchRowid(key: number, seq: number): bigint {
  if (!Number.isInteger(seq) || seq < 0 || seq >= 2 ** 32) {
    throw new RangeError(`The seq ${seq} does not fit in 32 bits.`)
  }
  if (!Number.isInteger(key) || key < 1 || key >= 2 ** 31) {
    throw new RangeError(`The search key ${key} does not fit in 31 bits.`)
  }
  return (BigInt(key) << 32n) | BigInt(seq)
}

/**
 * A text of the owner as one FTS5 string, so a quote mark, a `NEAR(` or
 * another operator is text: a double quote inside it doubles.
 */
function matchText(text: string): string {
  return `"${text.replaceAll('"', '""')}"`
}

/** A text of the owner as a `LIKE` pattern with `\\` as its escape. */
function likeText(text: string): string {
  return `%${text.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`
}

/**
 * The most words that the index looks for. Each one costs a read of its
 * trigrams, and a pasted sentence has many: the longest ones find the entry,
 * and the others filter.
 */
const INDEX_WORDS = 8

/**
 * The most entries that one search reads, the newest threads first. A word
 * that more entries hold ("the") gives no thread past them, and says `more`.
 * The runner is one process, so no search may hold it for long: 50,000
 * entries of 200,000 take about 50ms.
 */
const READ_MAX = 50_000

/**
 * The threads with an entry that holds each word, by the time of that entry,
 * newest first. At most 50 threads. It has no rank by `bm25`: that reads each
 * entry of a common word, and took 230ms for "the" in 200,000 entries.
 */
export function searchLog(
  orm: BunSQLiteDatabase,
  query: SearchQuery,
): SearchHits {
  const { long, short } = searchTerms(query.q)
  if (long.length === 0) return { hits: [], more: false }
  const words = long.toSorted((a, b) => b.length - a.length)
  const match = words.slice(0, INDEX_WORDS).map(matchText).join(" AND ")
  const filters = [...words.slice(INDEX_WORDS), ...short].map(
    (word) => sql`AND search_rows.text LIKE ${likeText(word)} ESCAPE '\\'`,
  )
  const titles =
    query.titles === true
      ? sql``
      : sql`AND (found.id & 4294967295) IS NOT search_threads.title_seq`
  const archived =
    query.archived === undefined
      ? sql``
      : sql`AND threads.archived = ${query.archived === "only" ? 1 : 0}`
  // Drizzle has no builder for an FTS5 `MATCH`, so the query is one `sql`
  // template, with each value a bound parameter. The id holds the `seq` in
  // its low bits, so the largest id of a thread is its newest entry.
  const rows = run(() =>
    orm.all<{
      thread: string
      seq: number
      at: number | null
      text: string
      full: number
    }>(sql`
      WITH found AS MATERIALIZED (
        SELECT rowid AS id FROM search_index
        WHERE search_index MATCH ${match}
        ORDER BY rowid DESC
        LIMIT ${READ_MAX}
      ),
      best AS (
        SELECT max(found.id) AS id, search_threads.thread
        FROM found
        JOIN search_threads ON search_threads.id = found.id >> 32
        JOIN threads ON threads.id = search_threads.thread
        ${filters.length > 0 ? sql`JOIN search_rows ON search_rows.id = found.id` : sql``}
        WHERE true ${titles} ${archived} ${sql.join(filters, sql` `)}
        GROUP BY search_threads.id
      ),
      newest AS (
        SELECT best.id, best.thread, entries.seq,
          json_extract(entries.body, '$.at') AS at
        FROM best
        JOIN entries ON entries.thread = best.thread
          AND entries.seq = best.id & 4294967295
        ORDER BY at DESC, best.id DESC
        LIMIT ${SEARCH_THREADS_MAX + 1}
      )
      SELECT newest.thread, newest.seq, newest.at, search_rows.text,
        (SELECT count(*) FROM found) AS full
      FROM newest
      JOIN search_rows ON search_rows.id = newest.id
      ORDER BY newest.at DESC, newest.id DESC
    `),
  )
  return {
    hits: rows.slice(0, SEARCH_THREADS_MAX).map((row) => ({
      thread: row.thread,
      seq: row.seq,
      ...(row.at === null ? {} : { at: row.at }),
      snippet: snippetOf(row.text, query.q),
    })),
    more: rows.length > SEARCH_THREADS_MAX || rows[0]?.full === READ_MAX,
  }
}
