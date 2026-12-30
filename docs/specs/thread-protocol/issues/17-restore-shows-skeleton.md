# Show only the skeleton while the view opens at an older turn

Status: built in PR 1037.

Follow-up of issue 07 (the tail read and the history pages) and issue 14 (the log search). Spec: [thread protocol](../spec.md), sections 5.14 and 5.22. Decision 0013 (the scroll position of a long thread).

## What

1. While the thread view opens at a kept message or at a hit of the log search that is in a turn before the tail, it shows only the skeleton of the turns, in the shape of the view. It does not show the tail turns.
2. The turns show at the jump, in the frame that puts the kept turn at the top.
3. A wheel, touch, scrollbar drag or scroll key of the owner during the restore still cancels the jump. The turns then show at the place of the owner, as now.

## Why

A restore into an older turn loads the pages until that turn shows. Each page lands above the turns, and the view shows the tail, then the landed pages, then the kept turn. The view moves twice before the jump, and the owner sees turns that are not the place they left. The review of issue 07 found that main moves the view in the same way before its jump, so issue 07 leaves it as it is. The review also saw two flashes of one frame each, which the skeleton hides too: a frame at the place before the jump (c0, then c1), and a frame of the old view on a switch to another thread during a restore.

## Acceptance check

- A thread kept at turn 8 of 20, with a tail of 2 turns and pages that take 1s each, shows no turn until turn 8 shows at the top. No frame shows turn 18 or turn 13.
- A thread kept at a turn in the tail opens in the first frame, with no skeleton.
- A wheel during the restore shows the turns at once, and the jump does not come.

## Tests

1. "a restore into an older turn shows no tail turn before the jump" (hidden Electron check, frames of the view; score it first, as `docs/testing.md` says).

## What we found

Measured on 2026-12-26 in Chromium at 1280px, in each painted frame (sampled after paint), with a dev build whose fake source held a thread of 20 turns and served each page after 1s. The owner left the thread at turn 8, opened another screen, then came back.

- Before: the turns of the tail (turn 19) showed 114ms after the back, the first page (turns 17 to 19) at 1153ms, and turn 8 at the top at 3282ms.
- After: only the skeleton showed until 3250ms, and the first frame with turns had turn 8 at the top. The Latest button stays hidden with the turns.
- A thread kept at turn 19, in the tail, opens at it with no restore skeleton, as before.

The view keeps the turns in its layout and hides them, so the pages land and the jump finds its turn as before, and a wheel, touch, key or scrollbar drag still reaches the view. The jump and a cancel by the owner show them in the same task as the scroll.

## What it does not do

- A change to the page size or to the tail size.
