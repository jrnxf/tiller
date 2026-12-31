# Home

Status: done on 2026-12-31, except the parts that need a later task: the New thread button, the page of a thread (its title shows now), the web pages in the top menu, and the saved copy after a restart. No one measured the scroll on a real iPhone yet.

Wave 4. Spec: [the native phone app](../spec.md).

## What

1. Show the threads of all machines in the sections of `chat/protocol/sections.ts`.
2. Follow the list stream of each machine, and stop in the background.
3. Add the long press menu, with settle and snooze.

## Why

Home answers the first question of the phone: what needs me?

## Acceptance check

- A change on the runner shows on Home with no refresh.
- One machine that is off does not hide the threads of the others.
- A skeleton in the shape of the list shows before the first data. No layout shift.

## Tests

- Two machines with the same thread id stay apart.

## Dependencies

Task 3.
