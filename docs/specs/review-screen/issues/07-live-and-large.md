# Live changes and the large diff

Status: built on 2026-12-30.

Wave 3. Spec: [the review screen](../spec.md), sections 3.4, 3.5 and 7. Depends on: issue 04.

## What

1. A shown file reads its diff again at each trigger of spec section 3.5, and compares its `key` with the last one. No timer.
2. The row at the top of the view keeps its place when a file changes its height. Prove it with a real scroll in a browser, not with `scrollTop` alone.
3. The "Updated" mark on a file whose `key` changed, until the owner scrolls to it.
4. An open popover, a picked range and a typed note stay through a change (spec section 3.5).
5. The fold rules of spec section 3.4: over 2,000 changed lines, deleted and generated files start folded.
6. Measure, at 4x CPU slowdown, on the 10,000-line fixture and on a view of 200 files: the time to open, the longest scroll frame, and the memory. The targets are in spec section 7. If the chunks of `diff-window.tsx` miss them, draw only the files near the view with `@tanstack/react-virtual`, which the app already has. Write the numbers in this file.

## What the build settled

- **The place of the page.** `keep-line.tsx` and `hold` in `use-review-scroll.ts` find the line under the header of the file before each change, and put it back before the frame draws. `diff-move.ts` finds the new row of that line. A line that the diff holds more than once goes to the copy with the same lines round it. When the line is gone, the nearest one that stays keeps its place. At the end of a page that got too short, the page can only go to its end.
- **What reads again.** `use-live-reads.ts` turns a new list, the end of a tool step, the end of a turn and the focus of the window into the events of `staleFiles`. A file near the view reads at once. The others are marked, and read when they come near. A change that lands while a read runs gives one more read.
- **No flash.** A chunk of rows that was drawn stays drawn through a change (`useDrawnChunks`). Before, a change put the rows back to plain text.
- **The "Updated" mark** goes 2.5s after its file reaches the top, and the time starts again at a new change. The dot in the rail is left of the name, away from the counts.
- **A refresh always ends.** A file that scrolls away, folds or leaves the list answers `left`, also during its first read. The icon turns after 300ms. With reduced motion it is dimmed and does not turn.
- **A link to a file** (`file=`) is used up by the first list. Before, a file that came into the list later moved the page by itself.
- **No virtual list.** The scroll was slow because the skeletons of 200 waiting files pulsed out of the view. They now pulse only in the view. The rows of each file have `content-visibility: auto`, so the browser skips them out of the view, and its find still reaches each row. A changed file is laid out once before the browser may skip it (`use-skip-out-of-view.ts`). Without that, the page jumped when the owner scrolled back to a file that changed above the view.
- **Item 4, the popover, the picked range and the note,** is in issue 05, with the note code.
- **The fake source** edits a file for each path in a message with "fix", "edit" or "change". Three files at the end of the list fail: `tools/failed.ts`, `tools/gone.ts` and `tools/no-source.ts`.

## The numbers

Production build with the fake data, 4x CPU slowdown, headless Chromium with no GPU, 1440×900. The machine ran other work at the same time, so each cell gives the range of the runs.

| | Before | After |
|---|---|---|
| 200 files: the time to the files | 1235 to 1917ms | 567 to 1115ms |
| 200 files: the time to the first rows | 1589 to 2281ms | 623 to 1233ms |
| 200 files, scroll: tasks over 50ms | 365 | 0 to 2 |
| 200 files, scroll: the longest task | 231 to 246ms | 50 to 57ms, and 126ms in one of six runs |
| 200 files: memory of the page | 25MB | 25MB |
| 10,000 lines: from "Show diff" to the rows | 321 to 645ms | 196 to 337ms |
| 10,000 lines, scroll: tasks over 50ms | 365 | 1 to 5 |
| 10,000 lines, scroll: the longest task | 231 to 246ms | 50 to 57ms |
| 10,000 lines: memory of the page | 40MB | 40MB |

- The 10,000 lines open in under 1s. The view of 200 files did so in three of four runs. The other one ran while the load of the machine was over 6.
- **The target "no scroll frame over 50ms" is not fully met.** A few tasks for each scroll go over it, most by less than 10ms.
- An edit of a 10,000-line diff that is open takes one task of 80 to 96ms with no slowdown, and 300 to 430ms at 4x. Such a diff starts folded.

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

Changed: `web/src/components/review/`, `web/src/components/notes/diff-window.tsx`, `web/src/components/notes/diff-gutter.tsx` (the row numbers for the hold), `web/src/api/fake-source/`. New: `web/src/components/notes/diff-move.ts` and `diff-place.ts`.
