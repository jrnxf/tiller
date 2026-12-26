# The "Chats" group

Status: planned.

Wave 1. Spec: [threads with no folder](../spec.md), section 4.2.

## What

1. In `web/src/components/thin-sidebar.tsx`, the group with the key `""` reads "Chats" in each of its three labels, with a chat mark in place of the `RepoMark` letter.
2. In `web/src/components/palette.tsx`, a thread with no place reads "Chats".
3. Put the label in one shared helper, so the three places cannot differ.

## Why

The owner picked "Chats" in the review. It is the word Codex uses.

## Acceptance check

- A thread with no folder shows under "Chats", with the chat mark. Drag and fold work as before.
- `bun preflight` passes.

## Tests

None. A label change has no named bug, and the bar for a UI test is high (`docs/testing.md`).

## Dependencies

None.
