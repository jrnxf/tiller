# The saved copy and the outbox

Status: open.

Wave 7. Spec: [the native phone app](../spec.md).

## What

1. Write the store of `chat/client/saved` on SQLite.
2. Move the browser-only parts behind that seam.
3. Send the waiting messages at a new connection.

## Why

A phone loses its connection often.

## Acceptance check

- Home and an opened thread show with the runner off.
- A message sent with the runner off arrives one time after it returns, also after a restart of the app.
- A 401 clears both.

## Tests

- The present tests of the outbox run on both stores.

## Dependencies

Tasks 5 and 6.
