# The "No project" group

Status: built, in review.

Wave 1. Spec: [threads with no folder](../spec.md), section 4.2.

## What

1. In `web/src/components/thin-sidebar.tsx`, the group with the key `""` reads "No project" in each of its three labels, with a dashed square in place of the `RepoMark` letter.
2. In `web/src/components/palette.tsx`, a thread with no place reads "No project".
3. Put the label in one shared helper, so the three places cannot differ.

## Why

The owner picked "Chats" in the review, then changed it to "No project" with the dashed square of T3 Code on 2026-12-26.

## Acceptance check

- A thread with no folder shows under "No project", with the dashed square. Drag and fold work as before.
- `bun preflight` passes.

## Tests

None. A label change has no named bug, and the bar for a UI test is high (`docs/testing.md`).

## Dependencies

None.
