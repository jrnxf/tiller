# The review screen

Status: built on 2026-12-30 in PR 1215.

Wave 2. Spec: [the review screen](../spec.md), sections 3.1, 3.2, 3.4, 3.10, 3.11 and 3.12. Depends on: issues 01, 02 and 03.

## What

1. The child route `/threads/$threadId/review` with the search fields `changes` and `file`, drawn in a slot of `ThreadView` as `slots.family` is, in the layout that issue 03 picked. The composer stays mounted.
2. The entries of spec section 3.1: a click on a file row of the Changes section, the "Review" button in its head, and the palette command. The key comes in issue 06. Focus returns to the entry at close. The slot name `thread-panel-review` belongs to "Open PR", so the new button is `thread-panel-open-review`.
3. The header, the rail with its tree and its drag edge, and the files with their headers and the rows of `DiffRows`. Pass `windowed` and the scroll box of the review to `DiffRows`.
4. A file asks for its diff when it comes near the view, at most 4 at one time, through tanstack query.
5. Each state of spec section 3.4, with a skeleton in the shape of the final layout (spec section 6.1, item 15, says why there is no Suspense boundary). No "Loading..." text. No part moves when its data comes.
6. The layout toggle of `diff-card.tsx` and `WrapToggle` of `web/src/components/chat/wrap-toggle.tsx`, shared and not copied. One wrap state holds for the whole review.
7. The stable ids of spec section 3.12.
8. The motion rules of spec section 3.10 for the parts that this issue builds.

## Why

It is the screen itself. The later issues add notes, marks, live changes and the phone.

## Acceptance check

- A click on the third file of the Changes section opens the review with that file at the top.
- Back returns to the thread at the scroll place it had.
- Each state of spec section 3.4 shows on the fake source, in light and dark.
- With a slow network (throttled in the browser), no part shifts when a diff comes. Record the layout shift score in the pull request.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

The one browser test of spec section 4 lands with issue 05. This issue adds none, unless a bug with a name shows up.

## Files

New: `web/src/routes/review.tsx`, `web/src/components/review/` (the screen, the rail, the file box, the states). Changed: `web/src/router.tsx`, `web/src/components/thread/thread-panel.tsx` (`FileRow`, `Changes`), `web/src/components/palette-view.ts`, `web/src/components/palette.tsx`, `web/src/components/shell.tsx`, `web/src/routes/protocol-thread.tsx`, `web/src/components/thread/thread-view.tsx`.

`thread-panel.tsx` is a large file that other work touches. Keep the change there small: the click, the button and the focus return.

## What the build settled

- The folder `web/src/components/review/` has one file for each part, so that the next issues can run side by side:
  - `review-screen.tsx`: the frame. It holds the state that the parts share.
  - `header.tsx`, `rail.tsx`, `file-box.tsx`, `file-states.tsx`, `skeleton.tsx`, `parts.tsx`: what shows.
  - `use-review-reads.ts` and `read-queue.ts`: which diff to read, and when.
  - `use-review-scroll.ts`: the jump to a file, the current file and the hold of the place.
  - `use-folds.ts`: which files are open.
- Issue 05 owns `file-box.tsx` (the `place` of `DiffRows`) and a new `dock.tsx`. Issue 06 owns `rail.tsx`, `header.tsx` and `use-folds.ts`. Issue 07 owns `use-review-reads.ts`, `read-queue.ts` and `use-review-scroll.ts`. A comment in the code marks each place.
- The scroll to the clicked file holds its header at the top while the diffs above it load. It lets go when the owner scrolls.
- A file that starts folded asks for its diff only after "Show diff".
- The split view needs 700px for the diff. A narrower review shows the unified view and keeps the choice.
- A refresh answers `same`, `changed`, `failed` or `left` (the view changed first, so it says nothing). It waits for the first read of a file too. Only `same` shows the check mark. One failed read near the view gives `failed`: the button shows nothing, the box of the file has the reason and "Try again", and a screen reader hears "Some changes could not be read".
- When the file rail lies over the diffs and closes, by a pick or by Escape, the diffs take the focus.
