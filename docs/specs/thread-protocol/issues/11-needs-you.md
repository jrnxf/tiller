# The "needs you" mark of the summary

Status: built in PR 1029.

Wave 7. Spec: [thread protocol](../spec.md), section 5.18, and the owner's picks of 2026-12-21, second round (protocol question 7.8).

## What

1. `needsYouOf(summary, seen)`, a pure function in a new file `chat/protocol/needs-you.ts`. `seen` is the seen mark of the reader: the source passes its own `seenSeq`, and the app passes the larger of `seenSeq` and its local mark, as `ownerOf` does. It is true when one of these holds:
   - the state is `waiting`,
   - a cut turn waits: the `subtype` of `lastResult` is `runner_restart_approval`, `runner_restart_limit` or `runner_restart_setting`, and no turn runs,
   - a limit stopped the last turn and still holds: `limit` is not null, its `resetsAt` is null or after the time now, and no turn runs. The caller passes the time now with `seen`,
   - the last turn failed (`turnFailed` of `chat/protocol/failed-turn.ts`), and `seq` is past `seen`,
   - an open pull request has a failed check that no agent fixes, and the state is `idle` or `failed`. A running turn gives the agent (thread screens spec section 5.8). A last turn that ended with an error after a deny gives "Stopped" first, as the table of `ownerOf` says, so this case does not hold for it.
2. The part of the "who" rule of `ownerOf` (`chat/client/owner-label.ts`) that reads only the summary moves into `needsYouOf`. `ownerOf` calls it with the same mark, so for one mark the row label and the function agree. The mark on the wire can differ from a row whose app holds a larger local mark (spec section 5.18). The set of cut subtypes (`CUT_WAITS`) moves with it.
3. `summaryOf` in `runner/core/core.ts` sets `needsYou` with `needsYouOf`, in place of `state === "waiting" || state === "failed"`. A seen write that raises the mark (issue 09) sends the summary again, so `needsYou` turns false once the owner sees a failure. For the limit case, `summaryOf` needs the time now, and the runner sends the summary again at `resetsAt`, so `needsYou` turns false at the reset with no new entry.
4. Fixtures, in `chat/client/owner-label.fixtures.ts` and `chat/client/threads/summaries.fixtures.ts`: a cut turn that waits, a limit, a failure that the owner saw and a failure that the owner did not see. The summary fixtures in `tests/fixtures/protocol/` get the same four.

## The fields it reads

From [issue 10](10-summary-facts.md), the summary facts of section 5.17:

- `lastResult`: its `status`, its `subtype` and `cancelled`.
- `limit`: whether it is null.
- `lastCardAnswer`: its `answer`, which `turnFailed` reads for a denied card.

From [issue 09](09-seen-mark.md): `seenSeq`. The hub reads its own mark, so its push can differ from the Mac while the line is down (section 5.17).

From the summary of today: `state`, `seq` and `pullRequests` (the state of each, its checks and its fixer).

## Why

The owner picked the rule of the screens, on the summary alone (spec section 6, protocol question 7.8). Today the runner marks each failed thread as needing the owner, even after the owner saw it. It marks no cut turn and no limit. The push of the hub and a list on the hub run no `ownerOf`, so they need the mark on the wire to agree with the row. T3 Code derives its status from the same facts in one function (`resolveThreadStatusPill`).

## Acceptance check

- For each fixture summary, `needsYouOf(summary)` equals the "you" of `ownerOf(summary)` with no stream (spec section 5.24, item 6).
- A runner test fails a turn. `needsYou` is true. A seen write at the `seq` of the failure makes it false, and the list stream sends the new summary.
- A runner test ends a turn with a rejected limit. `needsYou` is true until a new turn runs or the reset time of the limit passes.
- A row with no stream shows "A cut turn waits", "Stopped" and "A limit stopped the turn" from the summary alone (spec section 5.24, item 5).
- `bun preflight` passes.

## Tests

1. "the runner marks a failure that the owner saw as needing the owner"
2. "the needs-you mark of the wire and the row label differ"

## Files

New: `chat/protocol/needs-you.ts`. Changed: `chat/protocol/index.ts`, `chat/client/owner-label.ts`, `chat/client/owner-label.fixtures.ts`, `chat/client/threads/summaries.fixtures.ts`, `runner/core/core.ts`, and the summary fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec:

- [Issue 10](10-summary-facts.md), the summary facts. This issue starts when it lands.
- Issue 09, the seen mark: `seenSeq`, and the summary that a seen write sends again.

Across specs:

- The thread screens spec, section 5.8: `ownerOf` stays its rule. Only its summary part moves.
- The hub copy spec, section 5.11: its push reads `needsYou` by this rule. That is a change to a hub copy issue that is not built yet.

## What it does not do

- The snooze of a thread. The app takes a snoozed thread out of its count (spec section 5.18).
- The parts of `ownerOf` that read the stream. They stay in `chat/client`.
