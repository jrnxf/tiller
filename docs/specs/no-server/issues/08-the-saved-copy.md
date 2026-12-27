# The saved copy on the device

Status: not started.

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
