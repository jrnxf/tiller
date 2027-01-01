# Thread

Status: done on 2026-12-31, except the parts that need a later task: a message that waits for a connection (the saved copy), and a file or a photo in a message. Colors in code, math and a larger view of a diagram are not here yet. No one measured the scroll on a real iPhone.

Wave 5. Spec: [the native phone app](../spec.md).

## What

1. Show the messages, the steps and the state of sub-work.
2. Answer an approval and a question. Send, queue and stop.
3. Keep the draft and the scroll position. Show diagrams in a web view.

## Why

Read, answer, steer and approve all happen here.

## Acceptance check

- A long thread opens at its last message, and a new message does not move the text that the owner reads.
- An approval with no connection fails and says so.
- The composer stays above the keyboard.

## Tests

- An approval never enters the outbox.

## Dependencies

Task 4.
