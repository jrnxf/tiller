# The speed of a large diff

Status: Built on 2026-12-30 (PR #0000).

A follow-up of wave 3. Spec: [the review screen](../spec.md), section 7, item 5. Depends on: issue 07.

## What

1. Measure where the time goes when the agent edits a diff of 10,000 lines that is open, when that diff opens, when it scrolls, and when a view of 200 files opens and scrolls. Use a production build and a CPU profile.
2. Remove the causes in the order of their gain. The owner sees no change: the line under the eye, the notes, the marks and the look stay.
3. Write down a change that costs more as an option, with its numbers and a pick.

The targets: a diff of 10,000 lines opens in under 1s at 4x CPU slowdown, and no scroll frame is over 50ms. The spec has no number for an edit or for the 200 files.

## The causes

Each one comes from a CPU profile or a trace at 4x.

- **An edit drew each row again.** React drew all 10,000 rows in one step, also those with the same text. Each chunk of rows compared the whole diff, which is a new object at each read. The reading of the diff text and the search for the line that stays are not in the top of the profile.
- **A scroll pays for the layout of each chunk of 50 rows that comes into the view**, 25 to 35ms each. Without the button of the line numbers the same layout takes 13ms. The hidden + of each row was a part of it: it was drawn with no opacity, so each row paid for its layout and its layer.
- **The 200 files wait for the fake data, not for the review.** On a load of the page, 2.6s of a 6.7s profile (on a busy machine) went to one long test log that the fake source writes. From the thread to the review, the first rows come after 0.5 to 0.7s. The "1.9s" of issue 07 holds the start of the app and of the fake source.

## What the build settled

- **A chunk with the same lines keeps its rows** (`keepChunks` in `diff-window.tsx`). The same means the same text, kind and line numbers.
- **After an edit, only the changed chunks near the view draw at once.** They are found at their old place and at the new place of their lines, so no plain text shows. The other changed chunks go back to plain text, and draw when they come near or when the page is idle, as at the first open.
- **A selection stays.** While the owner selects text or holds the pointer down, each chunk stays drawn. Such an edit is as slow as before.
- **The hidden + has no box**, and its icon is one shared element. The number button is a flex row in place of a subgrid. Pictures of the rows in the unified, split and wrapped views are the same to the pixel.

## The numbers

Production build with the fake data, headless Chromium with no GPU, 1440×900, five runs of each case, main and this change by turns. Each cell is the median, then the worst. Other work ran on the machine (load 5 to 19), so small differences are noise.

| | Before | After |
|---|---|---|
| Edit at the top, no slowdown: the longest stop | 131 / 182ms | 70 / 78ms |
| Edit at the top, 4x: the longest stop | 481 / 562ms | 240 / 294ms |
| Edit in the middle, 4x: the longest stop | 464 / 532ms | 252 / 307ms |
| Edit at the end, 4x: the longest stop | 531 / 656ms | 194 / 218ms |
| Edit at the top, 4x: from the edit to the new text | 728 / 811ms | 555 / 591ms |
| Open 10,000 lines, 4x: to the first rows | 306 / 378ms | 327 / 395ms |
| Open 10,000 lines, 4x: until each row is drawn | 1034 / 1168ms | 697 / 829ms |
| Scroll 10,000 lines, 100px a frame, 4x: tasks over 50ms, of 300 frames | 27 / 30 | 10 / 15 |
| The same scroll: the longest task | 86 / 119ms | 66 / 105ms |
| Scroll 10,000 lines, 300px a frame, 4x: tasks over 50ms, of 300 frames | 85 / 93 | 48 / 56 |
| The same scroll: the longest task | 124 / 172ms | 96 / 192ms |
| 200 files, from the thread, 4x: to the first rows | 622 / 654ms | 523 / 544ms |
| 200 files, scroll, 4x: the longest frame | 33 / 50ms | 33 / 50ms |

The line under the eye moved 0px at 4x and 1px with no slowdown, before and after. No frame showed plain text at that line.

- **The time to open holds its target.**
- **The scroll of 200 files holds its target.**
- **The scroll of one 10,000-line diff misses its target at 4x.** The layout of one chunk, with the paint of its frame, takes more than 50ms.

## Options for what is left

Not built.

| Option | Numbers at 4x | |
|---|---|---|
| Keep it as it is | Edit: 219 to 289ms. Scroll at 100px a frame: longest task 59 to 93ms. Memory: 74MB | **The pick** |
| Draw no far chunk while the page is idle | Edit: 177ms. Scroll: longest task 84ms. Memory: 34MB | The scroll already misses its target, and this did not make it better |
| Chunks of 25 rows | One traced run. Scroll at 300px a frame: 156 tasks over 50ms, from 101. Edit: 614ms, from 315ms | Slower: the browser checks each chunk in each frame |
| Lay out each chunk before the scroll | One traced run. Scroll at 300px a frame: 90 tasks over 50ms, from 88 | No gain |
| A virtual list | Not measured | It takes rows out of the page, so the browser cannot find a word in them (spec section 6.1, item 19) |

## Why

The agent works while the owner reads. A page that stops for half a second at each edit is a page that the owner closes.

## Acceptance check

- Five runs of each case on a production build, before and after, are in this file.
- The line under the eye moves 1px at most in an edit at the top, in the middle and at the end, and at the top also in the split, wrapped and phone views.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

One: "a line further down keeps its old number after an edit above it" (`diff-window.test.ts`). No test measures time.

## Files

Changed: `web/src/components/notes/diff-window.tsx` and `diff-gutter.tsx`. New: `diff-window.test.ts`.
