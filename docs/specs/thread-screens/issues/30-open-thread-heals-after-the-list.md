# After a clock jump, the list can heal before the open thread

Status: built in PR 966. The row status reads the page clock (`useClockValue`), not the wake of the store, so the open thread reads that clock too. With no other reader, the clock reads the time at the first read, so a reset that passed shows as passed in the first frame.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation (the limit line).

## What happens

A limit line shows until its reset time. After it, the thread list and the open thread change with no new entry. Each side checks the time on its own:

- The list arms a timer chain that checks at most each 1s and wakes once the reset time passed (`armWake`, `chat/client/threads/store.ts:373-387`).
- The open thread arms its own timer, and a `setInterval` that checks each 1s (`useRunnerNow`, `web/src/components/thread/thread-view.tsx:148-180`).

After a clock jump with no timer fire, the two checks run at different times within the second. So the list can change about 0.4s before the open thread. Both change within 1s. The review of PR 860 measured the gap.

## Why

For a moment the list and the open thread disagree on the state of the same thread.

## What to do

Have the open thread read the wake of the store, so both change in the same tick. Or have both read one shared clock.

## Acceptance check

- After a clock jump past a reset time, the list row and the open thread change in the same frame.
- `bun preflight` passes.

## Tests

No new test. The gap is under 1s, and a test of it waits on timer timing.

## Dependencies

None.

<!--
Sources of each fact:
- armWake: read, chat/client/threads/store.ts:369-387 on origin/main 78884c641.
- useRunnerNow and its interval: read, web/src/components/thread/thread-view.tsx:148-180 on origin/main 78884c641.
- The 0.4s gap: measured in the review of PR 860. Not measured here.
-->
