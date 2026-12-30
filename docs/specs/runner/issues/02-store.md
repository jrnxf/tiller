# The store

Status: built in PR 439. The store is in `runner/store/`.

Wave 2. Spec: [the runner](../spec.md), sections 4 and 5.2. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.1 and 5.5.

## What

1. A module in `runner/store/` that opens one SQLite database through `bun:sqlite`. Set WAL mode, `synchronous=FULL`, `fullfsync=ON` and `checkpoint_fullfsync=ON` through `exec` (spec section 5.2, durability). Write each query with Drizzle and its `bun-sqlite` driver. Its folder comes from an argument. The runner gives it the data folder of spec section 5.2. A test gives it a temporary folder.
2. The tables of spec section 5.2: `threads`, `entries`, `receipts`, `queued` and `driver`. The `driver` table keeps the process group id with the start time of that process. A schema version in the database, and a step that creates the tables of version 1.
3. One write for one step (spec rule 2). A step is a command, the end of a turn, or a restart outcome. A function takes the entries, the receipt, the new queue and the driver data of one step. It writes them in one transaction. The append stages an entry and writes nothing. It gives the entry its `seq`: the last `seq` of the lane plus one, staged or committed, with no gap. The commit writes the staged entries. A failed commit stops the thread host, which starts again from the store. One exception to one write: the count of restart recoveries before a resume (spec rule 2). All writes of one thread come through one serial lane in the thread host: the queue's entries and the driver's events (spec rule 3).
4. The reads: the entries after a cursor, the whole log, and the kept receipts of a thread. Also the queue and the driver data of a thread, and the list of threads with their last `seq`.
5. `thread.delete`: one transaction that removes each row of the thread.
6. A script in the repository that measures an append of 5,000 entries and a read after a cursor on them. The entries have the sizes in `tests/fixtures/protocol`. Run it on the Bun version that the repository needs. Put the numbers in the pull request. The numbers of spec section 2 came from Bun 1.4.3 and a script outside the repository, so this run replaces them.
7. The lint rules of the queries for `runner/**`. These changes are outside `docs/specs/runner/`, so the builder of this issue makes them:
   - Add `runner/**/*.ts` to the block of `tiller/no-raw-sql` in `.oxlintrc.json`.
   - Give `runner/store` its own `run()`, or make the message of `tiller/drizzle-run` in `scripts/lint/tiller-plugin.ts` fit both helpers. Today it names `run()` from `platform/db/pool`, the Postgres helper.
   - Change the Database line of `AGENTS.md` to say "`platform/db/` for the service, `runner/store/` for the runner".
   - A PRAGMA through `exec` does not trip either rule.

## Why

Rule 1 of the protocol says that only the runner writes the log. Rule 6 says that the runner keeps each receipt for the life of the thread. The store keeps both on the Mac. One transaction for each command means that a crash never leaves entries with no receipt, so a retry never runs a command two times.

## Acceptance check

- An entry that the store gives back passes `entrySchema` of `chat/protocol/thread.ts`.
- Fill a log with 5,000 entries. A read after each cursor gives the same entries as the whole log cut there (spec section 9, item 5).
- A transaction that does not commit leaves no entry, no receipt and no queue change (spec section 9, item 2).
- `bun preflight` passes.

## Tests

1. "a crash in the middle of a command keeps its entries and loses its receipt"
2. "two commands of one thread give the same seq"
3. "a read after a cursor of another log gives entries in place of a reset"
4. "a deleted thread leaves its receipts behind"

## Dependencies

PR 436, the fixes of the queue (an append that owns `seq`). This store gives that append.
