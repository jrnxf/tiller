# Start a thread with no folder

Status: built, in review.

Wave 1. Spec: [threads with no folder](../spec.md), section 4.1.

## What

1. Add "No project" as the first item of the folder menu in `web/src/components/thread/new-thread-chips.tsx`, with the line "An empty sandboxed folder", a dashed square and a separator under it. The search keeps it.
2. In `web/src/routes/protocol-new-thread.tsx`, let the pick be "no folder". `submit()` then sends `thread.create` with a place that has no `folder` and no `repository`, and skips the trust step and the setup step.
3. Add `new-thread-no-folder` on `⌥⌘N` to `web/src/lib/keys.ts`. It opens the new-thread page with "No project" picked. `⌘N` keeps the folder used last.
4. Add "New thread with no project" to the palette, with the same key.

## Why

The runner runs such a thread already (spec facts 2 to 4). Only the page blocks it.

## Acceptance check

- In the real app on the Mac: `⌥⌘N`, a message and Enter start a thread. Its `thread.start` has a place with no folder, and the first turn answers.
- `⌘N` still opens with the folder used last.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a start with no folder sends no folder and asks for no trust" (a unit test of the send path: a regression here sends a stale folder or opens the trust dialog with an empty path).

## Dependencies

None.
