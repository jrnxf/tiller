# The Needs you filter

Status: built in PR 488.

Note: a row now shows an approval and opens the thread for the answer, so it has no Approve and Deny. It answers only a question. The empty view says "Nothing needs you", with the button "Show all threads" under it. The [spec](../spec.md) holds the rules of today.

The filter reads the whole log to show a card. The runner has no `tail=` read yet.

Wave 6. Spec: [the desktop shell](../spec.md), sections 5.10 and 5.23.

## What

1. A click on "Needs you" (or ⌘⌥A) filters the thin sidebar and the full list to the threads that need you (the set of issue 04). A second click, or Esc, clears it. The empty view says "Nothing needs you. To leave this filter, press the Needs you button below." This issue binds ⌘⌥A itself. Issue 11 takes it into the key table.
2. For each thread in the state `waiting`, the shared core opens `GET /v1/threads/:thread/events?tail=0`, which reads the last turn. It reads the open approval, its id and its options. The filter and the full list both use these streams.
3. At most 5 thread streams are open at once for each source, the stream of the open thread included. So the tail streams are the 5 threads with the newest last entry, or 4 of them while a thread is open. Another row opens its stream when it scrolls into view, and the oldest stream out of view closes. A stream closes when its thread leaves the state `waiting`. A failed thread gets no tail stream.
4. Until a source has the tail read (protocol section 5.13, issue 07), the core reads the log of that thread with no cursor.
5. Part 3 shows the output of `ownerOf` for every case of the owner label table and of its fallback table (thread screens spec, section 5.8). This issue hides no case. An approval shows Approve and Deny. A click sends `approval.answer` with a new command id, and shows the receipt. A refusal shows its reason in the row.
6. A failed turn with no failed check shows "The run failed" with "Retry". A click sends `turn.retry` to the thread.
7. A question from the agent is a gap. With a real source no question card exists, so `ownerOf` gives the next case that holds.
8. The buttons that need a gap ("Ask to fix #n", "Merge #n", "Merge when green") do not show with a real source, because their case of `ownerOf` does not hold.
9. The count of the row and the count line of the full list come from the one count of issue 04. Issue 12 draws the Dock badge from the same count.
10. The fake runner of issue 02 gets what the checks below need. It serves `GET /v1/threads/:thread/events` as SSE, with and without `tail=0`. Its fixture threads hold approval entries, and one thread in the state `failed`, which the real runner does not set yet (spec section 5.24). An `approval.answer` moves its thread to `running` and writes the new summary on `GET /v1/threads/events`. A thread moves into `waiting` through the script of summaries of issue 12 (its item 8). A mode with no tail read answers `tail=0` with the whole log. The fake logs the open and the close of each tail stream.

## Why

The owner's main job in the app is to answer what blocks an agent. The filter puts those threads in one place, with the answer one click away. A stream for each of many rows would use up the 6 connections that a browser opens to one origin over HTTP/1.1, so the streams have a cap. The cap counts the stream of the open thread. Over HTTP/1.1, 5 thread streams and the list stream use all 6 connections, so a hub must serve HTTP/2 (spec section 8).

## Acceptance check

- With the fake runner of issue 02 and item 10, a thread with an approval shows Approve and Deny in the filter. A click sends one `approval.answer` with the approval id. The fake runner logs one command.
- With the filter off, the same thread shows Approve and Deny in its band of the full list.
- A second click on Approve before the receipt sends no second command.
- After the answer, the thread leaves the state `waiting`, the row leaves the filter, and the fake runner logs the close of its stream.
- With 8 threads in the state `waiting`, the fake runner logs 5 open tail streams. A scroll to the oldest row opens its stream and closes one out of view.
- With 8 threads in the state `waiting` and one thread open, the fake runner logs 4 open tail streams and the stream of the open thread.
- A fake runner with no tail read gets one read with no cursor for each thread in the state `waiting`.
- A fixture thread in the state `failed` that needs you opens no tail stream.
- The same thread shows "Retry". A click sends one `turn.retry`.
- No row shows "Merge" or "Ask to fix #n" with a real source.
- For each case of the owner label table and of its fallback table (thread screens spec, section 5.8), a row with that input in the fake source of the thread screens shows the output of `ownerOf` in part 3. A case that reads the last `result` (a cut turn that waits, a failed turn in the state `idle`, "Stopped") gets it, with the `run.cancel` and the last card answer of its turn, from the summary field of the gap row of spec section 5.24, which issue 05 adds to the fixture summaries. With that field absent, the row shows the fallback of a row with no stream.
- With no thread that needs you, the filter says "Nothing needs you. To leave this filter, press the Needs you button below."
- `bun preflight` passes.

## Tests

1. "an approval is answered twice from a double click"
2. "the filter count differs from the count line"
3. "a stream stays open for a thread that no longer waits"
4. "more than 5 tail streams open at once"

## Dependencies

Issues 02, 05, 06 and 12 (the script of summaries), and the thread screens issues `04-owner-label.md` and 05 (the list paths of the fake source).
