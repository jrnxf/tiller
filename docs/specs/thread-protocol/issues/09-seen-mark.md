# The seen mark on the runner and the line

Status: built in PR 579.

Wave 5. Spec: [thread protocol](../spec.md), sections 5.8 and 5.16, and the owner's picks of 2026-12-21, second round (protocol question 7.5).

## What

1. The protocol additions, in `chat/protocol/`:
   - The body and the answer of the seen path: `{ seq }`, a whole number from 0.
   - `seenSeq`, an optional field of `threadSummarySchema` in `chat/protocol/thread.ts`. A reader of today keeps the field and ignores it (rule 7).
   - The `seen` frame of the line, `{ type, thread, seq }`, in `chat/protocol/line.ts`. It joins both `runnerFrameSchema` and `hubFrameSchema`.
   - `raiseSeen(held, wanted, lastSeq)`: a pure function. It gives the larger of the two marks, no higher than the last entry. The runner, the hub and the contract test all call it.
2. The runner store: a `seen_seq` column on the `threads` table (`runner/store/schema.ts`), 0 by default, with the next schema version in `runner/store/migrate.ts`. The store writes it with Drizzle.
3. `PUT /v1/threads/:thread/seen` in `runner/server/server.ts`. A body that does not parse answers 400 `body_invalid`. An unknown thread answers 404 `thread_unknown`. The answer is 200 with `{ seq }`, the mark after the write.
4. The summary. `summaryOf` in `runner/core/core.ts` sets `seenSeq`. A write that raises the mark sets the summary again in the thread list (`runner/core/list.ts`), so the list stream sends it to each app of the source. A write that does not raise it sends nothing.
5. The owner's own message. When the thread host (`runner/thread/host.ts`) appends a `user.message` with no `from`, or with the `from` of a device, it raises the mark to the `seq` of that message.
6. The line rule. The `seen` frame and its rule go in the contract test (`platform/db/copy.contract.test.ts`), with no socket: each side sends `seen` when its mark grows, the `index` carries `seenSeq`, and the larger mark wins. The runner side of the socket is hub copy issues 03 to 05.
7. The app:
   - The runner source sets `seenPath: true` in `chat/client/threads/sources.ts`. `writeSeen` in `chat/client/threads/wire.ts` exists already.
   - `useMarkSeen` in `web/src/components/shell.tsx` writes the mark only when the view is open, the window has focus and the last entry is in view. It writes at most once each 2s for each thread.
   - The store (`chat/client/threads/store.ts`) keeps the local mark as a fallback and takes the larger of it and `seenSeq` (`seenSeqOf` in `chat/client/threads/needs-you.ts`).
   - The comments that name protocol question 7.5 name section 5.16 in its place.
8. Fixtures in `tests/fixtures/protocol/`: a summary with `seenSeq`, and a `seen` frame each way, valid and invalid.

`seenSeq` is a flat field of the summary, as the table of section 5.17 shows it. It is state of the reader, not a fact of the log, so `summaryFacts` of issue 10 does not make it. The rule of section 5.17:

- The runner puts its own `seen_seq`. The hub puts its `thread_seen` row. With the line open, the two are equal at most one frame later.
- While the line is down, the two can differ: the runner holds the marks of the Mac, the hub those of the phone. An app takes the larger of `seenSeq` and its local mark.
- 0 means nothing seen. The mark is never past `seq`. A source with no seen path leaves the field out.

## Why

The owner picked one mark that the runner and the hub keep in step (spec section 6, protocol question 7.5). Today the mark lives only in each app. A thread that the owner read on the Mac shows as new on the phone. The push of the hub (hub copy spec section 5.11) and the "needs you" mark of a failure (issue 11) need the mark on the source. Codex keeps its mark on the server, in `ThreadReadState`.

## Acceptance check

- A `PUT` of the seen path raises the mark, and the list stream sends the summary again with the new `seenSeq`.
- A `PUT` with a smaller `seq` keeps the larger mark and answers it. A `seq` past the last entry is lowered to the last entry.
- A restart of the runner keeps the mark.
- The owner sends a message on the Mac. The mark of the thread is the `seq` of that message, and the row does not show the thread as new.
- The contract test sends `seen` frames both ways, with a drop and a repeat, in any order. Both sides end with the larger mark (spec section 5.24, item 4).
- An app with the thread open in a window in the background writes no mark.
- `bun preflight` passes.

## Tests

1. "a seen mark goes back"
2. "a seen mark from the phone is lost when the line drops"
3. "the owner's own message shows as new"
4. "a seen mark is lost at a restart of the runner"

## Files

Changed: `chat/protocol/thread.ts`, `chat/protocol/line.ts`, `platform/db/copy.contract.test.ts`, `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/store/store.ts`, `runner/server/server.ts`, `runner/core/core.ts`, `runner/core/list.ts`, `runner/thread/host.ts`, `chat/client/threads/sources.ts`, `chat/client/threads/store.ts`, `chat/client/threads/needs-you.ts`, `web/src/components/shell.tsx`, and the fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec: none. Issue 10 puts the other facts on the summary beside `seenSeq`. Issue 11 reads `seenSeq` from this issue.

Across specs:

- Hub copy issues 03 to 05 send and take the `seen` frame on the socket, and keep the mark in `thread_seen`. This issue gives them the frame and the rule.
- Follow-up for hub copy issues 03 to 05: a `seen` frame or an `index` mark of the runner goes through `takeSeen`, not through `raiseSeen` of `platform/db/copy.ts`. That function limits the mark by the last `seq` of the copy, which is right only for a write of the phone. The copy can lag the log of the runner.
- The desktop shell spec (its section 5.24) and the thread screens spec (its section 5.14) close their gap of the seen mark when this issue lands.

## Rollback

The step adds store version 7. To go back to an older build of the runner:

1. Stop the runner. The store uses WAL, so a write while it runs can be lost.
2. Run `sqlite3 <runner data folder>/store.db "ALTER TABLE threads DROP COLUMN seen_seq; PRAGMA user_version = 6;"`. The data folder is `~/Library/Application Support/tiller/runner` on macOS (runner spec section 5.2), or the folder of `TILLER_RUNNER_DATA`.
3. Start the older build.

The marks of the runner are lost, and the app falls back to its local marks. When a later step merges after version 7, this rollback first undoes that step, so the numbers move.

## What it does not do

- A mark that goes back ("Mark as unread"). It is out of scope (spec section 10).
- The snooze of a thread. It stays with the app.
- An exact mark for a queued message of the owner. The runner raises the mark to the `seq` of the `user.message` when the turn takes it, not to the last `seq` when the owner sent it. So the entries of the turn that ran meanwhile count as seen. The queued row would need the last `seq` at the send. It is a follow-up.
