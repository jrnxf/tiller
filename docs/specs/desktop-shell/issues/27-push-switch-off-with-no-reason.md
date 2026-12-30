# The push switch is off with no reason when the key read fails

Status: built in PR 906. Found in the review of PR 857.

Spec: [the desktop shell](../spec.md), section 5.14, the settings screens (Notifications).

## What happens

The Notifications row reads the push key of the service first (`web/src/components/notifications-setting.tsx:125`). When that read fails:

- `blocked` stays null, because the key is undefined, not null (`notifications-setting.tsx:224-236`).
- The read of the subscription waits for the key, so it stays pending (`:127-131`).
- So `loading` is true (`:244`), and the switch is off and disabled (`:305-310`).
- The line under the title shows the normal text of what the switch does (`:301`).

So the owner sees a disabled switch, and no text says why. The review of PR 857 saw it, on main too.

## Why

The owner cannot turn on push, and does not know that the service did not answer.

## What to do

When the key read fails, show a reason in the line, such as "The service did not answer. Reload the page to try again.", as the row does for other failures.

## Acceptance check

- With a failed key read, the row shows a reason under the title.
- With a key read that works, the row works as today.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a browser test does not test copy or a label that shows.

## Dependencies

None.

<!--
Sources of each fact:
- The key, blocked, loading and the switch: read, web/src/components/notifications-setting.tsx:125-131, :224-301 and :305-310 on origin/main 78884c641.
- Seen on main: from the review of PR 857. Not measured here.
-->
