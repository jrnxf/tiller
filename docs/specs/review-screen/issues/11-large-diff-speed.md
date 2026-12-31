# The speed of a large diff

Status: Built on 2026-12-30 (PR #1248).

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
- **After an edit, only the changed chunks near the view draw at once.** They are found at their old place and at the new place of each of their lines (`newPlaces` in `diff-move.ts`), with the chunks that one view of rows can reach on each side. The other changed chunks go back to plain text, and draw when they come near or when the page is idle, as at the first open.
- **A diff that grows past 100 rows was drawn whole and has no chunks.** So each of its old lines counts as near the view. To draw every new chunk stopped the page for 1.4 to 1.6s at 4x when a file grew from 90 to 10,000 rows. The chunks round the old lines stop it for 183 to 233ms, as before this change (167 to 250ms).
- **A trade: a very fast scroll right after an edit shows plain text.** At 1500px a frame, plain rows showed for up to about 1.5s in one check and 2.4s in another. At 100px a frame, none showed. Before this change, none showed at 1500px a frame either, as the edit drew each row.
- **A selection stays.** While the owner selects text or holds the pointer down, each chunk stays drawn. Such an edit is as slow as before.
- **The hidden + has no box**, and its icon is one shared element. The number button is a flex row in place of a subgrid. Pictures of the rows in the unified, split and wrapped views are the same to the pixel.

## The numbers

Production build with the fake data, headless Chromium with no GPU, 1440×900, 5 to 20 runs of each case. Each cell is the median, then the worst. Other work ran on the machine (load 2 to 14), so small differences are noise.

| At 4x CPU slowdown | Before | After |
|---|---|---|
| Edit at the top: the longest stop | 499 / 605ms | 268 / 387ms |
| Edit in the view: the longest stop | 495 / 610ms | 260 / 375ms |
| Edit in the middle: the longest stop | 418 / 465ms | 216 / 243ms |
| Edit at the end: the longest stop | 477 / 613ms | 191 / 306ms |
| Edit at the top: from the edit to the new text | 717 / 805ms | 544 / 620ms |
| Open 10,000 lines: to the first rows | 291 / 328ms | 284 / 386ms |
| Open 10,000 lines: until each row is drawn | 707 / 1100ms | 680 / 1186ms |
| Scroll 10,000 lines, 100px a frame: tasks over 50ms, of 300 frames | 28 / 35 | 5 / 12 |
| The same scroll: the longest task | 82 / 185ms | 61 / 79ms |
| Scroll 10,000 lines, 300px a frame: tasks over 50ms, of 300 frames | 37 / 59 | 7 / 57 |
| The same scroll: the longest task | 79 / 119ms | 69 / 245ms |

Three cases were measured on the first version of this change only: an edit at the top with no slowdown (131 / 182ms, then 70 / 78ms), the first rows of 200 files (622 / 654ms, then 523 / 544ms), and the longest frame of the scroll of 200 files (33 / 50ms, both).

- **The time to open holds its target**, and this change does not make it shorter.
- **The scroll of 200 files holds its target.**
- **The scroll of one 10,000-line diff misses its target at 4x.** The layout of one chunk, with the paint of its frame, takes more than 50ms.

### The line under the eye

Each frame after an edit was checked for the place of the line and for plain rows in the view. The cases, in Chromium and in WebKit, at 390px and 1440px, unified and split, with and without wrap (split at 390px only with wrap):

- 95 to 155 rows, above the line and in the view. 60 to 240 rows. 90 to 10,000 rows. Six edits of 4 lines in a file of 90 rows.
- In 10,000 lines: 450 lines above and 450 below, far from the line and 40 lines from it. 500 lines above it go away.

No frame showed a plain row. The line moved 0.5px at most, but for two older faults that the version before this change also has. [Issue 10](./10-detail-pass.md) has them: point 18 is fixed there, and the cause of point 19 is known.

The fixes of issue 10 keep the speed. The longest stop at 4x, 21 runs of each case, the median then the worst:

| Case | This change | With the fixes of issue 10 |
|---|---|---|
| Edit at the top | 321 / 401ms | 328 / 692ms |
| Edit in the view | 215 / 282ms | 215 / 274ms |
| Edit at the end | 109 / 152ms | 114 / 145ms |
| Scroll, 100px a frame | 63 / 146ms | 54 / 136ms |

The 692ms is one run of the 21, and the next worst is 423ms. Its cause was not found.

The last version of these fixes had 7 runs of each case: 343 / 378ms at the top (320 / 348ms for this change in the same series), 232 / 307ms in the view (206 / 229ms) and 112 / 170ms at the end (113 / 161ms). So an edit in the view can cost about 25ms more at 4x.

In the speed runs, with 4 new lines, the line moved 1px at most. In one of 19 edits at the end, one frame had no row at the place of the line. It did not happen in 19 runs before this change, and its cause was not found.

## Options for what is left

Not built.

| Option | Numbers at 4x | |
|---|---|---|
| Keep it as it is | First version of this change, in the same series as the next row. Edit: 219 to 289ms. Scroll at 100px a frame: longest task 59 to 93ms. Memory: 74MB | **The pick** |
| Draw no far chunk while the page is idle | Edit: 177ms. Scroll: longest task 84ms. Memory: 34MB | The scroll already misses its target, and this did not make it better |
| Chunks of 25 rows | One traced run. Scroll at 300px a frame: 156 tasks over 50ms, from 101. Edit: 614ms, from 315ms | Slower: the browser checks each chunk in each frame |
| Lay out each chunk before the scroll | One traced run. Scroll at 300px a frame: 90 tasks over 50ms, from 88 | No gain |
| A virtual list | Not measured | It takes rows out of the page, so the browser cannot find a word in them (spec section 6.1, item 19) |

## Why

The agent works while the owner reads. A page that stops for half a second at each edit is a page that the owner closes.

## Acceptance check

- Five runs or more of each case on a production build, before and after, are in this file.
- The line under the eye moves 1px at most in each case above, but for point 19 of issue 10.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

Three, in `diff-window.test.ts`. No test measures time.

- A chunk keeps its rows only when its text and its line numbers are the same.
- Each line in the view draws at once when the diff grows: from a diff that was drawn whole, and from chunks with a change between their lines.
- The rows that take the place of rewritten lines in the view draw at once.

## Files

Changed: `web/src/components/notes/diff-window.tsx`, `diff-gutter.tsx` and `diff-move.ts`. New: `diff-window.test.ts`.
