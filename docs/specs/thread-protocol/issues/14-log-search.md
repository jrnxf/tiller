# A search of log text

Status: built in the pull request of the branch `feat/protocol-log-search`. The branch `t3/search-all-threads` changed the order, the words, the archive and the palette. This text says what holds now.

Wave 6. Spec: [thread protocol](../spec.md), section 5.22. Reversible: a new path, and the index is a cache that the runner can drop and build again. A runner of version 9 refuses a store of version 10, so a step back to it first runs `DROP TABLE search_index; DROP TABLE search_rows; DROP TABLE search_trash; DROP TABLE search_threads; PRAGMA user_version = 9;` on the store.

## What

1. The protocol, in a new file `chat/protocol/search.ts`:
   - The query: `q`, 1 to 200 characters. The search covers archived threads too. The path cuts the white space of each end and counts code points. A `q` of another length, or with a control character such as a NUL, answers 400 `query_invalid`. The check is `\p{Cc}`, so it refuses a tab and a newline too: an API client sends the words on one line. There is no cursor (spec section 5.22).
   - The answer: `{ hits, archived, more }`. A hit is `{ thread, seq, at, snippet }`. `archived` holds the summaries of the archived threads of the answer: each one that a hit names, and at most 50 that the words find by a title. `snippet` is at most 240 characters. `more` is true when more than 50 threads match, or when the read stopped at its limit. So `more` can come with no hit, and the palette then says "Refine your search" and not "No match."
2. The index of the runner store:
   - In the next schema version of `runner/store/migrate.ts`: the table `search_rows` holds the text to find, one row for each entry, with the id `(key << 32) | seq`. The key of the thread is in `search_threads`, and `AUTOINCREMENT` never gives a key twice. An FTS5 table with the trigram tokenizer reads its text from `search_rows` (external content), and triggers on `search_rows` keep the index in step. So a delete always gives FTS5 the text that it indexed. The snippet reads the text of each hit from `search_rows`, at most 50 reads.
   - The design needs no SQLite feature after 3.34.0 (the trigram tokenizer). A contentless table with `contentless_delete` (3.43.0) would keep the text out of the store, but macOS 13 gives 3.39.5 (see "SQLite floor").
   - The text is that of `user.message`, of `steer`, of the text of `step.end`, of `question` and of the title. Tool output and thinking are not in it. A later step takes the thinking of before out of the index, and builds the FTS5 table again.
   - The store (`runner/store/store.ts`) adds the rows of an entry in the same transaction as the entry. A title change replaces the row of the title.
   - The migration fills the table from the entries that the store holds already.
   - A `thread.delete` takes the key of its thread out of `search_threads` in its transaction, so no search finds the thread from then on. The key goes to `search_trash`. The store then removes the rows of the thread in batches of 100, one batch for each turn of the event loop, each in a short transaction of its own. A failed batch runs again after 1s, up to 5 times in a row. After that, the store logs the error and waits for the next delete or open. A store that closes first goes on at the next open.
3. The query. The store quotes each word of `q` as an FTS5 string, so a quote mark or an operator in `q` is text. An entry must hold each word, in any order. A word of 1 or 2 characters filters what the longer words found, as plain text. The store reads at most 50,000 matches with no rank, from the thread that started last, keeps the newest hit of each thread, and gives at most 50 threads. When that read stops at 50,000, the store reads `q` a second time as one phrase, which finds the words side by side in older entries too. The agent tool can filter by `archived` on the `threads` table and finds titles too. The runner cuts the snippet of 240 characters around the match itself. Drizzle cannot write a `MATCH` query, so the query is one `sql` template through `orm.all()`, with each value a bound parameter. The `tiller/no-raw-sql` rule flags only a `.query()` call, so the query carries no disable comment (an unused one fails lint).
4. `GET /v1/search` in `runner/server/server.ts`.
5. The palette:
   - `chat/client/threads/wire.ts` calls the path. A source that answers `path_unknown` gets only the search of the summaries, as today (`chat/client/threads/search.ts`).
   - The palette (`web/src/components/palette-view.ts`, `web/src/components/palette.tsx`) shows the group "Messages" after the threads. A row has the title of the thread and the line of the message with the words marked. The line is plain text in React, never HTML. A hit opens its thread at its message: the part of the turn that holds it, not only the turn. When the words stand under the first screen of a long part, it opens at the first match of them.
   - The archived threads of the answer join the group "Threads" for a query. An archived thread has a label in both groups. A message hit of a thread that shows by its title is left out.
   - The answer of each machine shows when it comes. A late answer keeps the marked row and the rows above it in place (`holdPlace`).
   - A machine that fails, or gives no answer in 5s, has a line below the hits: "<machine> did not answer." With no hit, the line stands in the place of "No match."
   - With `more`, the group ends with "Refine your search", inside the group, so it scrolls with the hits.
   - An answer keeps its words. While the search of new words waits or runs, the group shows only the hits whose snippet or title holds the new words, so Enter cannot open a thread that they do not find. With no such hit, it shows skeleton rows. Words under 3 characters have no message search, so they show no group and no skeleton.
   - Before the first answer, the group shows skeleton rows in the shape of a hit. It shows no "Loading" text. After it, the last answer stays while the next one runs.
   - Base UI draws no group with no items, so the group of hits is the last one. With no hit, its skeleton or "Refine your search" rows sit just below the list.

## Why

Today the palette searches only the title and the facts of the summary. The owner cannot find a thread by what was said in it. T3 Code and Codex search the text on the server and give a snippet. OpenCode has an FTS search of messages (spec section 5.12).

The trigram tokenizer matches a part of a word, as in a file name or a branch name. It matches no text with fewer than 3 characters ([SQLite FTS5](https://www.sqlite.org/fts5.html)), so a search of messages starts at 3.

## Acceptance check

- A runner test appends messages to three threads. A search for a part of a word in one of them gives that thread, with the `seq` and a snippet around the match.
- A search for `"` or `NEAR(` answers 200 and treats it as text.
- A search after a `thread.delete` does not give the deleted thread.
- A search that 60 threads match gives 50 hits and `more: true`.
- A word of an archived thread finds it, and the answer holds its summary.
- After the migration, a search finds a message that the runner wrote before the index existed.
- The palette shows the text hits after the summary hits, and a hit opens the thread at its entry.
- `bun preflight` passes.

## Tests

The name of each test says what it asserts. The bug that it guards is in parentheses.

1. `runner/server/server.test.ts`: "a query with a quote mark answers 200 and reads it as text, and one with a NUL answers 400" (a quote mark or `NEAR(` answers 500, a NUL reaches SQLite and answers 500, and a blank or 2-emoji `q` runs a search that cannot match).
2. `runner/store/store.test.ts`: "a deleted thread leaves the search at once, and all its rows leave the index after the delete, also across a reopen" (a delete leaves the rows of the thread, which the join hides, the removal stops after one batch or at a close, or the index and `search_rows` differ: FTS5 `integrity-check`).
3. `runner/store/store.test.ts`: "a search leaves out archived threads unless it asks for only them, and gives at most 50 threads" (the agent tool gives archived threads that it did not ask for).
4. `runner/store/store.test.ts`: "a search finds a message that the runner wrote before the index existed" (the migration leaves old messages out of the index, or joins the questions in another order than the store).
5. `runner/store/store.test.ts`: "a search finds part of a word in one of three threads, with its seq and the text around the match" (a search finds tool output, or gives a snippet with no match in it).
6. `runner/store/store.test.ts`: "a renamed thread shows under its new title and not under its old one" (an old title still finds a renamed thread).
7. `runner/store/store.test.ts`: "a thread with two matches gives one hit, at its newest entry" (a thread shows twice, or opens at an old message).
8. `web/src/components/palette-view.test.ts`: "the text hits come last, once for each thread, from a little before the match" (a text hit repeats a thread row, or cuts the match off the row).
9. `web/src/components/palette-view.test.ts`: "while the search of new words runs, Enter cannot open a hit of the last words that the new ones do not find" (after "test", then "te", then "tez", the hits of "test" show for about 475ms, and Enter opens one).
10. `runner/store/store.test.ts`: "a SQLite under 3.37.0 cannot hold the store, and 3.4.0 counts as older" (a runner on an old SQLite fails in a step with a syntax error, or a compare of the version as text lets 3.4.0 in).
11. `runner/store/store.test.ts`: "a message holds each word in any order, and a sign of the query is text" (two words with text between them find nothing, or a `%` finds each thread).
12. `runner/server/server.test.ts`: "the answer carries each archived thread that a title or a message finds" (an archived thread is not found by its own title).
13. `web/src/components/palette-view.test.ts`: "a late answer does not move the marked row" (Enter opens another thread, because an answer came between the look and the key).
14. `runner/store/store.test.ts`: "a common word does not hide an old message, and a search that stopped early says so" ("the qz" says "No match." for a message that exists, because more than 50,000 newer entries hold "the").
15. `chat/client/threads/list.test.ts`: "a search names the machine that did not answer, beside the hits of the others" (the palette says "No match." for a machine that is off).

## Measured cost

A bench store of 100,000 entries over 500 threads, written through the store API, on a Mac (Bun 1.4.3, SQLite 3.51.0). It holds 197.1MB without the search tables. About 35% of its entries are tool steps of 300 words, which the index leaves out.

- The search tables add 116.6MB: the FTS5 index 88MB, and the text in `search_rows` 27.2MB. The contentless design added 89.6MB, and the first design 105.3MB.
- A search for a word in almost every entry ("the") takes a median of 97ms (max 161ms). A rare word takes 2ms. "check the" takes 36ms.
- The migration fills the index of the 100,000 entries in 3.6s, once, when the runner opens the store.
- The delete of a thread with 3,000 rows, beside 100 threads of 300 rows, 8 runs: 6.6ms to 53ms. The contentless design took 7.7ms to 668ms on the same bench, and 1,627ms in one run. After the delete, the store removes the rows in 32 batches: a median of 1.8ms each, at most 85ms (one batch with a WAL checkpoint), and about 100ms of work in all.

The numbers above are from the first design, with a rank. The numbers of today are from a store with 1,000 threads, a third of them archived, and 200,000 text entries of 50.8MB, of which 30% are thinking. Each is the median and the maximum in the store call, on Linux (Bun 1.4.5).

| Search | With the rank | Today |
| --- | --- | --- |
| 1 or 2 letters | no search | under 0.1ms |
| "the" | 231ms / 259ms | 29ms / 31ms |
| A word in each entry | 326ms / 354ms | 43ms / 45ms |
| A rare word | 0.5ms / 1.0ms | 0.5ms / 1.1ms |
| Two words, one of them of 2 letters | not found | 59ms / 80ms |
| Six words | not found | 60ms / 94ms |
| "the qz", a phrase in an entry past the cap | not measured | 35ms / 43ms |
| "qz the", the same words in another order | not measured | 34ms / 40ms |

- The step that takes the thinking out runs once, for 8.9s on this store. The FTS5 index goes from 166.5MB to 120.1MB, and its text from 50.8MB to 35.5MB. The store file keeps its size and uses the free pages again.
- The time grows with the matches up to the cap of 50,000. Past the cap, an older entry counts only when it holds the words side by side, and `more` is true. No cheap read finds the words apart there: the index has to read each entry of the common word.


## SQLite floor

On macOS, Bun loads the SQLite of the system. On Linux, it carries its own.

- The desktop app runs Electron 45.7.0 (`desktop/package.json`). The `Info.plist` of its `Electron.app` sets `LSMinimumSystemVersion` to 13.0, and the desktop build does not change it. So the oldest Mac is macOS 13.
- macOS 13 gives SQLite 3.39.5 in `/usr/lib/libsqlite3.dylib` ([macOSdb, macOS 13.2.1](https://macosdb.com/macos/release/13.2.1-22D68/), [macOSdb, macOS 13.4](https://macosdb.com/macos/release/13.4-22F66/)).
- The store needs 3.37.0: version 1 makes `STRICT` tables. This step needs 3.34.0. `migrate()` reads `sqlite_version()` before any step and refuses an older SQLite with "The store needs SQLite 3.37.0 or later, and this runner loaded SQLite X."
- Checked: the store and server tests pass on SQLite 3.39.4, built from the sqlite.org amalgamation and loaded with `Database.setCustomSQLite`. On 3.36.0, the open fails with the message above. The contentless design fails on 3.39.4.
- A search does not find "café" by "cafe". The trigram tokenizer has `remove_diacritics` only from SQLite 3.45.0. Checked: 3.39.4 and 3.43.2 refuse the table with "error in tokenizer constructor", and 3.45.0 takes it. macOS 13 to 15 have an older SQLite, so the runner would not start there. A fix needs its own folded copy of the text in the index, and the same fold in the filter of the short words, in the marks and in the search of titles.

## Files

New: `chat/protocol/search.ts`, `runner/store/search.ts`, `web/src/api/fake-source/search.ts`, `tests/fixtures/protocol/search.valid.jsonl`, `tests/fixtures/protocol/search.invalid.jsonl`.

Changed: `chat/protocol/index.ts`, `runner/store/migrate.ts`, `runner/store/schema.ts`, `runner/store/store.ts`, `runner/store/store.test.ts`, `runner/core/core.ts`, `runner/server/server.ts`, `runner/server/server.test.ts`, `chat/client/threads/wire.ts`, `chat/client/threads/store.ts`, `web/src/api/fake-source/index.ts`, `web/src/components/palette-view.ts`, `web/src/components/palette-view.test.ts`, `web/src/components/palette.tsx`, `web/src/components/thread/thread-view.tsx`, `web/src/routes/protocol-thread.tsx`, `web/src/router.tsx`, `tests/protocol-fixtures.test.ts`, `tests/fixtures/protocol/README.md`.

The store version of the index is the next free step of `runner/store/migrate.ts` when this lands. Other open branches claim versions too, so the step renumbers at the merge. Each statement of the step can run again (`IF NOT EXISTS`, `INSERT OR IGNORE`), so a dev store that ran it under an earlier number does not fail.

To step back to a runner of version 9, run this on the store first: `DROP TABLE search_index; DROP TABLE search_rows; DROP TABLE search_trash; DROP TABLE search_threads; PRAGMA user_version = 9;`.

## Dependencies

Inside this spec: issue 12, for the parser of `archived` and `query_invalid`.

Across specs:

- The end of the "tools for threads" build. Its open issues edit `chat/protocol/` and `runner/server/server.ts`. This issue starts when that build ends.
- The hub copy spec: the search index of the hub. Until it lands, a search from the phone through the hub answers `path_unknown`, and the palette searches the summaries.
- The desktop shell spec, section 5.11: the palette.

## What it does not do

- A search of tool output.
- The index of the hub.
- A search with filters other than `archived`, such as by repository or by date.
