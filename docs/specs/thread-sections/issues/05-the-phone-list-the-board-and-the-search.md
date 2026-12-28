# The phone list, the board and the search

Status: not started.

Wave 3. Spec: [thread sections](../spec.md), section 4.10. Needs: task 2.

## What

1. `phoneGroupsOf` calls `sectionOf`. The phone list shows, from the top: the cards of "Needs you", the other Active rows, then Working, Snoozed and Settled. Settled shows 10 rows, then "Show more".
2. The menu of a phone row offers the same settle and snooze actions as the row menu.
3. The board leaves out each settled and each snoozed thread.
4. A search result of a settled or a snoozed thread shows that word.
5. The full list is the sidebar at full width. Check that its bands and its keyboard mark work with the section headers.
6. The skeleton of each list keeps the shape of the list with sections.

## Why

One rule on each screen. A thread that is settled on the Mac must not sit in "Recent" on the phone or in "Landed" on the board.

## Files

- `chat/client/threads/phone.ts`, `web/src/components/phone-home.tsx`.
- `web/src/components/board/columns.ts`, `chat/client/threads/search.ts`, `web/src/components/full-list.tsx`.

## Acceptance check

- At phone width, a settled thread is under "Settled", and a running one under "Working".
- A thread of a machine that was removed stays a plain row, as today.
- The board shows no settled and no snoozed thread. Its count of "Needs you" equals the count of the sidebar.
- The search finds a settled thread, with the word "Settled" on its result.
- No phone task for the owner: the check runs in a browser at phone width.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

- `phoneGroupsOf`: "I settled a thread on the Mac, and the phone still listed it under Recent."
- `columnOf` or its caller: "The board and the sidebar showed two different counts of Needs you."

No browser test.
