// The query of the log search (thread protocol 5.22). The table `search_rows`
// holds the text of each entry that has text to find (`searchText` and
// `titleText` of `chat/protocol`), and its id names the thread and the entry
// (`searchRowid`). The FTS5 table `search_index` (./migrate.ts) indexes that
// text with the trigram tokenizer. The store writes the rows in the
// transaction of the entry.
import {
  SEARCH_THREADS_MAX,
  snippetOf,
  type SearchAnswer,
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
 * The words of the owner as one FTS5 string, so a quote mark, a `NEAR(`
 * or another operator is text: a double quote inside it doubles.
 */
export function matchText(q: string): string {
  return `"${q.replaceAll('"', '""')}"`
}

/**
 * The threads whose text matches, best first by `bm25`, with the best entry
 * of each. At most 50 threads, and `more` when more match. The archived
 * filter reads the `threads` table. The snippet reads the text of each hit
 * from `search_rows`.
 */
export function searchLog(
  orm: BunSQLiteDatabase,
  query: SearchQuery,
): SearchAnswer {
  const archived = query.archived === "only" ? 1 : 0
  // Drizzle has no builder for an FTS5 `MATCH` or `bm25()`, so the query
  // is one `sql` template, with each value a bound parameter. A window
  // keeps the best row of each thread: the best rank, then the latest entry.
  const rows = run(() =>
    orm.all<{ thread: string; seq: number; text: string }>(sql`
      SELECT best.thread, best.seq, search_rows.text FROM (
        SELECT id, thread, seq, rank FROM (
          SELECT id, thread, seq, rank, row_number() OVER (
            PARTITION BY thread ORDER BY rank, seq DESC
          ) AS place
          FROM (
            SELECT search_index.rowid AS id,
              search_threads.thread,
              search_index.rowid & 4294967295 AS seq,
              bm25(search_index) AS rank
            FROM search_index
            JOIN search_threads ON search_threads.id = search_index.rowid >> 32
            JOIN threads ON threads.id = search_threads.thread
            WHERE search_index MATCH ${matchText(query.q)}
              AND threads.archived = ${archived}
          )
        )
        WHERE place = 1
        ORDER BY rank, seq DESC
        LIMIT ${SEARCH_THREADS_MAX + 1}
      ) AS best
      JOIN search_rows ON search_rows.id = best.id
      ORDER BY best.rank, best.seq DESC
    `),
  )
  return {
    hits: rows.slice(0, SEARCH_THREADS_MAX).map((row) => ({
      thread: row.thread,
      seq: row.seq,
      snippet: snippetOf(row.text, query.q),
    })),
    more: rows.length > SEARCH_THREADS_MAX,
  }
}
