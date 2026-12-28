# The saved copy on the device

Status: built in PR 1171. Changed from the plan:

- Only a page from the door of a runner has a copy. The Mac app sits on the machine itself, and the hub is a copy already.
- The copy of a thread is a tail of its log, plus the earlier turns that the owner loaded. `chat/protocol/copy.ts` now follows a tail too.
- The bound is 50 MiB of entries. No data exists for this number. The thread used last always stays.
- A thread that is archived or deleted leaves the copy, because the list of the machine cannot tell the two apart.
- The phone home shows the saved list while the machine is away. With no copy, it says that the machine does not answer.
- A new version of the stores drops the copy. The commands that wait (issue 09) exist only on the device, so they must not go in that step. An older page never deletes the database of a newer one: it works with no copy.
- A stream of the door with no byte for 45 s (three keepalives) is lost. The page then says that the machine does not answer, also when no one closed the connection.

Wave 2. Spec: [tiller with no server](../spec.md), section 5.5.

## What

1. A module in `chat/client/` with a small interface: read a thread, follow it, forget it. Behind it, IndexedDB holds the list, each opened thread and the newest 50 of the list, by the copy rules of `chat/protocol/copy.ts`.
2. The page draws from the copy at once and catches up from its cursor. A thread that shows only from the copy says when it was last in step.
3. A bound on the size, with the oldest threads out first. A sign-out or a removed credential clears the copy.
4. A browser that refuses IndexedDB works as today, with no copy.

## Why

A thread is readable while the machine is off.

## Acceptance check

- An opened thread shows its entries with the door closed.
- It catches up with no gap and no repeat after the door opens.

## Tests

- "a message shows two times after my phone was offline"
- "an answer is missing after my phone was offline"
- "a phone that I removed still shows my threads"

## Dependencies

07.
