# Live changes and the large diff

Status: not built.

Wave 3. Spec: [the review screen](../spec.md), sections 3.4, 3.5 and 7. Depends on: issue 04.

## What

1. A shown file reads its diff again at each trigger of spec section 3.5, and compares its `key` with the last one. No timer.
2. The row at the top of the view keeps its place when a file changes its height. Prove it with a real scroll in a browser, not with `scrollTop` alone.
3. The "Updated" mark on a file whose `key` changed, until the owner scrolls to it.
4. An open popover, a picked range and a typed note stay through a change (spec section 3.5).
5. The fold rules of spec section 3.4: over 2,000 changed lines, deleted and generated files start folded.
6. Measure, at 4x CPU slowdown, on the 10,000-line fixture and on a view of 200 files: the time to open, the longest scroll frame, and the memory. The targets are in spec section 7. If the chunks of `diff-window.tsx` miss them, draw only the files near the view with `@tanstack/react-virtual`, which the app already has. Write the numbers in this file.

## Why

The agent works while the owner reads. Warp and Zed follow the files (spec section 2.2). A page that jumps under the reader is the failure that this issue exists to prevent.

## Acceptance check

- While a scripted agent edits a file above the view, the line under the pointer does not move.
- The targets of spec section 7, item 5, hold. The pull request gives the numbers before and after.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. View model: "a file list that changes moves me to another file" (issue 02 holds it).
2. One more only for a bug with a name.

## Files

Changed: `web/src/components/review/`, `web/src/api/review.ts`.
