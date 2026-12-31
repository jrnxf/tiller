# New thread

Status: done on 2026-12-31, except the parts that need a later task: a new thread that waits for its machine (the saved copy), and a file or a photo in the first message.

Wave 6. Spec: [the native phone app](../spec.md).

## What

1. Build the sheet with the machine, the project, the agent, the model and the message.
2. Read the choices from `GET /v1/new-thread`.
3. Open the new thread after Send.

## Why

It starts work away from the desk.

## Acceptance check

- The last used choices come back.
- A failed send keeps the text.

## Tests

- One press of Send makes one thread, also after a retry.

## Dependencies

Task 4.
