# The draft rows in the thread list

Status: built, in review.

Wave 2. Spec: [draft threads](../spec.md), section 6.

## What

1. A component for the group, in the sidebar and in the phone list, next to `WaitingThreads`.
2. The X, the row menu, the toast with "Undo", and stable ids for the command and the group.
3. The empty text of the list ("No threads yet.") does not show over a list that has only drafts.

## Why

The owner finds a new thread that they left.

## Acceptance check

In the real app, with drafts in the store: section 6 holds on the desktop and at the phone width, in light and dark. `bun preflight` and `bun run test:desktop` pass.

## Tests

None. The end-to-end check opens, discards and restores a row.

## Dependencies

The store.
