# The review on a phone

Status: not built.

Wave 4. Spec: [the review screen](../spec.md), section 3.9. Depends on: issues 04 and 05.

## What

1. The entry: a tap on a file row or on "Review" in the more sheet closes the sheet and opens the review. Add no second list.
2. The file list screen and the one-file screen on the push stack, with the bottom bar (previous, "Viewed", next).
3. Notes through the phone sheet of `diff-sheet.tsx`, and the one-row note dock that opens the composer sheet.
4. Unified only. A long line wraps. The page never scrolls sideways.
5. Each target is 44px or more. The safe areas of the phone hold the bars.

## Why

The phone is the web UI at phone width. The owner answers the agent from the phone, so a review that works only on the desktop is half a review.

## Acceptance check

- At 390px, with device emulation: open a file from the sheet, add a note on a line, send it.
- No part is wider than the screen, in light and dark.
- The check runs in an emulated phone. No manual phone pass is asked of the owner. Say plainly that no check on a real phone exists.
- `bun preflight` passes.

## Tests

None, unless a bug with a name shows up. A repeat of the desktop flow at another width scores under 60.

## Files

Changed: `web/src/components/review/`, `web/src/components/thread/thread-phone.tsx`, `web/src/components/thread/thread-view.tsx`.
