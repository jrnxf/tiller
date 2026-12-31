# Live changes and the large diff

Status: Built on 2026-12-30 (PR #1225).

Wave 3. Spec: [the review screen](../spec.md), sections 3.4, 3.5 and 7. Depends on: issue 04.

## What

1. A shown file reads its diff again at each trigger of spec section 3.5, and compares its `key` with the last one. No timer.
2. The row at the top of the view keeps its place when a file changes its height. Prove it with a real scroll in a browser, not with `scrollTop` alone.
3. The "Updated" mark on a file whose `key` changed, until the owner scrolls to it.
4. An open popover, a picked range and a typed note stay through a change (spec section 3.5).
5. The fold rules of spec section 3.4: over 2,000 changed lines, deleted and generated files start folded.
6. Measure, at 4x CPU slowdown, on the 10,000-line fixture and on a view of 200 files: the time to open, the longest scroll frame, and the memory. The targets are in spec section 7. If the chunks of `diff-window.tsx` miss them, draw only the files near the view with `@tanstack/react-virtual`, which the app already has. Write the numbers in this file.

## What the build settled

- **The place of the page.** `keep-line.tsx` and `hold` in `use-review-scroll.ts` find the line under the header of the file before each change, and put it back before the frame draws. `diff-move.ts` finds the new row of that line. A line that the diff holds more than once goes to the copy with the same lines round it. When the line is gone, the nearest one that stays keeps its place. At the end of a page that got too short, the page can only go to its end. At the start of the page nothing is held, so a new line shows.
- **After a jump** (`file=`, `j` or `k`) the header of the file stays at the top while the diffs above it load. An edit that puts lines above the line at the top ends the jump, and the line stays. The review of the pull request found that the line moved here until the owner scrolled.
- **What reads again.** `use-live-reads.ts` turns a new list, the end of a tool step, the end of a turn and the focus of the window into the events of `staleFiles`. A file near the view reads at once. The others are marked, and read when they come near. A change that lands while a read runs gives one more read.
- **No flash.** A chunk of rows near the view stays drawn through a change (`useDrawnChunks`). Before, a change put the rows back to plain text. Issue 11 lets the changed chunks far from the view go back to it.
- **The "Updated" mark** goes 2.5s after its file reaches the top, and the time starts again at a new change. The dot in the rail is left of the name, away from the counts.
- **A refresh always ends.** A file that scrolls away, folds or leaves the list answers `left`, also during its first read. The icon turns after 300ms. With reduced motion it is dimmed and does not turn.
- **A link to a file** (`file=`) is used up by the first list. Before, a file that came into the list later moved the page by itself.
- **No virtual list.** The scroll was slow because the skeletons of 200 waiting files pulsed out of the view. They now pulse only in the view. The rows of each file have `content-visibility: auto`, so the browser skips them out of the view, and its find still reaches each row. A changed file is laid out once before the browser may skip it (`use-skip-out-of-view.ts`). Without that, the page jumped when the owner scrolled back to a file that changed above the view.
- **The filter and the marks** (issue 06). A filter, "Hide viewed" or a mark moves the page by the rules of issue 06. A change of the agent keeps the line, also when a viewed file above it loses its mark and opens.
- **Item 4, the popover, the picked range and the note,** is in issue 05, with the note code.
- **The fake source** edits a file for each path in a message with "fix", "edit" or "change". Three files at the end of the list fail: `tools/failed.ts`, `tools/gone.ts` and `tools/no-source.ts`.

## The numbers

Production build with the fake data, 4x CPU slowdown, headless Chromium with no GPU, 1440×900. "Before" is main with the notes (issue 05). "After" also has the viewed marks (issue 06). The machine ran other work at the same time (load 2 to 20), so each cell gives the range of the runs.

| | Before | After |
|---|---|---|
| 200 files: the time to the files | 1931 to 2786ms | 1054 to 1453ms |
| 200 files: the time to the first rows | 2277 to 3245ms | 1149 to 1615ms |
| 200 files, scroll: tasks over 50ms | 364 | 7 to 63 |
| 200 files, scroll: the longest task | 249 to 302ms | 59 to 82ms |
| 200 files: memory of the page | 31MB | 33MB |
| 10,000 lines: from "Show diff" to the rows | 332ms (one run) | 184 to 382ms |
| 10,000 lines: memory of the page | 68MB | 73MB |

- **Both targets are missed at 4x.** The 10,000 lines open in under 1s, but the view of 200 files takes 1.1 to 1.5s. With no slowdown it takes 0.25s. The scroll still has tasks over 50ms.
- **The scroll of one 10,000-line diff is not faster.** The review measured it on main and on this branch, and both gave the same: 50ms and 167ms. The runs of the build had shown a gain (366 tasks over 50ms on main, 19 to 35 after). The review did not see it, so do not count on it.
- Before the marks and the notes came in, the same change gave 0 to 5 tasks over 50ms in a scroll. Nobody measured which part of the two adds the rest.
- The notes made the first diff of a large view later: 0.2s with no slowdown, and 0.9s at 4x. The open has two forced layouts of the whole page, and one of them is the `clientWidth` read in `useWidth`. With `content-visibility` each one costs less, so the gap is closed. To read the width before the files mount gave no gain over the noise.

## What is left for speed

[Issue 11](11-large-diff-speed.md) measured the causes and took this on. The numbers here are from the review of the pull request, before that work.

- An edit of a 10,000-line diff that is open stops the page for about 0.2s with no slowdown, and for 0.8 to 1.2s at 4x. The runs of the build gave less (80 to 96ms, and 300 to 430ms at 4x). Such a diff starts folded.
- A view of 200 files at 4x shows its first rows after about 1.9s. The runs of the build gave 1.1 to 1.6s.
- The longest scroll frame of that view at 4x is 117 to 133ms. The runs of the build gave a longest task of 59 to 82ms.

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
