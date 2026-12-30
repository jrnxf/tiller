# The copy tables and the copy store

Status: built in PR 552. PR 673 fills the gap fields (`foldGaps` in `platform/db/copy-reads.ts`).

Wave 1. Spec: [the hub copy and the mailbox](../spec.md), sections 5.5 and 5.6, rule 1, and the owner's pick 6.1.2.

## What

1. A migration in `platform/db/migrations/` with the six tables of spec section 5.5: `hub_runners`, `thread_copies`, `thread_entries`, `mailbox_commands`, `thread_seen` and `hub_files`. The tables go in `platform/db/schema.ts` too. One sequence gives `change`.
2. `platform/db/copy.ts`: the copy store, with Drizzle through `run()` of `platform/db/pool`.
   - It applies `followIndex`, `followEntries` and `nextBatch` of `chat/protocol/copy.ts`.
   - An `entries` frame is one transaction: insert the entries, set `seq`, set the gap fields, bump `change`.
   - A `reset` of a log deletes the rows of that thread and takes the log from 1, in one transaction.
   - `gone` sets `gone_at`, deletes the entries and keeps the copy row 30 days.
   - A `state` with a lower `seq` than the one held is dropped.
   - The gap fields: `latestEvent`, `lastResult`, `lastCardAnswer` and `limit`, worked out with `summaryFacts` of `chat/protocol` (protocol section 5.17, issue 10). `stateSince` is the `since` of the last `state` frame.
3. `platform/db/mailbox.ts`: the mailbox rows, moved by `moveMailbox` of `chat/protocol/mailbox.ts`. Issue 07 uses it.
4. The contract test of the protocol (`chat/protocol/copy.contract.test.ts`) runs against the real store with Postgres.
5. Measure the size in Postgres of 100 recorded turns, and write the number in the pull request (spec section 5.5).

## What the build changed

- **The gap fields came in a later PR.** PR 552 left the `gaps` column null, because protocol issue 10 had not landed yet. PR 673 fills it: `copyEntries` of `platform/db/copy.ts` calls `foldGaps` at each batch that changes the copy.
- **The contract test moved** to `platform/db/copy.contract.test.ts`. A file under `chat/` cannot import `platform/` (the `tiller/chat-wall` lint rule). One scenario runs on two targets: the pure rules in memory, with no Postgres, and the copy store and the mailbox store on Postgres, in their own describe. Protocol issue 09 names the old path.
- **`thread_entries` has one more column, `extra`** (json, null when empty): the fields of an entry that the hub does not know, from a newer runner (protocol rule 7). Without it, a repeated entry with such a field would differ from the copy and drop it.
- **A gone row goes after 30 days** in the next `gone` write of any thread. No timer is needed.
- **The 30-day purge picks its rows with `FOR UPDATE SKIP LOCKED`**, so two `gone` frames at once never deadlock. A row that one purge skips goes in the next one.
- **A removed gone row leaves its `change`:** the same transaction raises the one row of `thread_copy_purged` to the highest removed `change`, and a list cursor lower than it gets `reset` (`readPurgedChange`, for issue 03). A reader reads the rows after its cursor first, then this value, so a purge that commits between the two reads still gives `reset`.
- **Writes commit in `change` order.** Each write takes one advisory lock (`pg_advisory_xact_lock`) just before its `nextval`, so a list reader can always continue.
- **A reset drops the old log whole:** the entries, the gap fields and the `thread_seen` row of the thread.
- **`mailbox_commands.device_id` is a `uuid`**, the id of the device in the sign-in spec, with no reference to the sign-in tables.
- **`at` stays a `bigint`, as it came.** A rounded `at` would differ from the log, and the next batch that repeats the entry would drop the copy. A fraction fails the insert, and the copy keeps its `seq`. The runner writes `Date.now()`.
- **`raiseSeen`** is in `platform/db/copy.ts` for issue 03. A mark that grows bumps `change`. A `seq` past the last entry is lowered to it (protocol spec 5.16).
- **References:** `thread_copies.runner_id` and `mailbox_commands.runner_id` reference `hub_runners`, so the line server (issue 03) writes the runner row at `hello`. `thread_entries` and `thread_seen` reference `thread_copies` and go with it. `mailbox_commands.thread_id` has no reference: a `thread.create` names a thread with no copy yet.
- **`hub_runners` and `hub_files` are tables only.** Their store comes with issues 03 and 10.
- **The size of 100 turns:** 680 KiB in Postgres (416 KiB rows, 224 KiB indexes, 8 KiB TOAST) for 1,736 entries and 355 KiB of entry JSON. The turns are the 27 SDK recordings of `tests/fixtures/sdk`, mapped to events, one after another. Their tool outputs are short, so a real turn with long outputs is larger.

## Why

One row for each entry lets `tail`, `history` and the cursor read a range of one index (spec section 6.1.2). The backup of the database covers it. The hub follows the same pure rules that the contract test proves, so the copy never leads (protocol rule 2).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The rules of the protocol hold.** One writer, the copy never leads, a reader can always continue, a sender can always retry (protocol section 4)."

Checks:

- The contract test passes against the real store.
- A write of a batch is one transaction. A test kills the write half way and the copy holds the old `seq`.
- Each query uses Drizzle. `bun run lint` finds no raw `.query()`.
- The migration name sorts after every migration on main at merge time. node-pg-migrate refuses one that sorts before an applied migration.
- `bun preflight` passes.

## Tests

1. "a batch that fails half way leaves a copy that leads the log"
2. "a reset of a log keeps the entries of the old log"
3. "an old state frame replaces a newer state"
4. "a list reader misses a copy change that commits after a later one"
5. "a cursor older than a removed gone row gets no reset"

## Files

New: a migration in `platform/db/migrations/`, `platform/db/copy.ts`, `platform/db/mailbox.ts`. Changed: `platform/db/schema.ts`. Moved: `chat/protocol/copy.contract.test.ts` to `platform/db/copy.contract.test.ts`, with a second target: the real store. New test file: `platform/db/copy.test.ts`.

The sign-in issue 01 adds a migration too. Whichever merges second renumbers its migration.

## Dependencies

None in this spec. The sign-in issues need not land first: the store has no route yet.
