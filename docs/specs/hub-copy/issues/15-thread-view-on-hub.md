# The thread view reads the hub

Status: built in PR 982. Added after the plan of issue 06 found that no issue opens a thread of the hub.

Wave 3, with issue 06 and before issue 08. Spec: [the hub copy and the mailbox](../spec.md), section 5.12. It needs issue 05 (the copy routes) and issue 06 (the hub source).

## What

1. The thread view gets a hub client. A row of the kind `hub` opens its thread from `GET /v1/threads/:thread/events?tail=1`, with the cursors of issue 05, as a row of the kind `runner` does from the runner.
2. `web/src/api/protocol-source.ts` gives a client for the hub source in the browser too, not only in the shell and in a dev build.
3. `protocol-thread.tsx` and `thread-view.tsx` keep rows of the kind `hub` as well as `runner`.
4. A thread of a Mac that is off shows its copy as read only, with the state of the hub source. The composer waits for issue 07 (the mailbox).

## Why

After issue 06, the list shows the threads of the hub, but a tap on a hub row opens the run page, which says that no thread has this id. Issue 08 shows waiting commands in the thread, so it needs this view first. Happy serves the messages of a session from its own server with a sequence cursor, so a phone reads a session without the machine (its plan "reliable HTTP messages API").

The work is not in issue 06, because it changes files that PR 550 and PR 609 hold, and issue 06 can then start as soon as PR 673 merges.

## Acceptance check

- On a phone paired with a hub, a tap on a hub row opens its thread with the last turn, and a scroll up loads earlier pages.
- With the Mac off, the thread opens from the copy and says that the Mac is off.
- `bun preflight` passes.

## Tests

1. "a tap on a hub row opens its thread from the copy"

## What the build decided

1. The composer sends to the mailbox of the hub. Issue 07 merged before this issue, and the composer already shows a `waiting` answer (thread screens issue 07). So a thread of a Mac that is off is not read only: a message waits for the Mac, as decision 0007 asks.
2. The runner of this Mac wins over the copy for a thread that it holds, as in the list (`chat/client/threads/join.ts`). A row of the list opens its own source with no read of the lists.
3. The place pill and "Runs on" of the panel name the Mac by `owner.name` (spec 5.12), such as "Studio Mac".
4. A line above the composer says that the Mac is off, with the time that the hub last heard it. A hub that refused this device says "Pair again" there. A hub that does not answer, with no entry to show, shows a notice in place of the skeleton.
5. The buttons of a hub row in the list send to the mailbox of the hub too, not to the runner of this Mac.

## Known gaps

1. A Mac that goes off while the thread is open: the stream of the copy sends a new `session` frame only at a write, so the line shows at the next write or open (issue 13 item 6).
2. A cold load of a thread link reads the first page of the hub list (200 threads). A thread past it opens the run page on a cold load. A tap on its row opens it.
3. The rest of the waiting commands on screen (their age in the list and in the thread) stays with issue 08.
