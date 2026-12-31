# The review on a phone

Status: Built on 2026-12-30 (PR #1231).

Wave 4. Spec: [the review screen](../spec.md), section 3.9. Depends on: issues 04 and 05.

## What

1. The entry: a tap on a file row or on "Review" in the more sheet closes the sheet and opens the review. Add no second list.
2. The file list screen and the one-file screen on the push stack, with the bottom bar (previous, "Viewed", next).
3. Notes through the phone sheet of `diff-sheet.tsx`, and the one-row note dock that opens the composer sheet.
4. Unified only. A long line wraps. The page never scrolls sideways.
5. Each target is 44px or more. The safe areas of the phone hold the bars.

## What the build settled

- **One state, two forms.** `review-screen.tsx` holds the state of the desktop and the phone. `phone.tsx` has the parts that only the phone draws. The list stays mounted under the open file, so it keeps its scroll place and its viewed marks stay checked.
- **The history.** A tap on a row adds an entry. Previous, next and "Viewed" replace it. A link that opens a file first gets a list under it.
- **"Viewed"** marks the file and opens the next one that is not viewed. The filter holds here too. After the last file it goes on from the first one, and to the list when none is left (spec section 6.1, rows 21 to 23).
- **The path** stands over the diff and scrolls with it, because the header has the name. There is one column of line numbers.
- **A change of the agent.** The line under the header stays. A renamed file takes its new path into the address. A file that leaves the list keeps its screen with a word about it, and the steps go on from its place.
- **An open note** waits in the row over the dock when the owner goes to another file or to the list. "Continue" opens its file and the field. The row has the file name on its first line and the words on the next one, so the name is whole at 360px.
- **The focus** goes to the field after "Add a note", back to that button after "Cancel", and to the line after "Add note".
- **The targets.** The back button of each phone header is 44px now, also in the thread. The controls inside the composer keep the size that they have in the thread.
- **No bar hides a field.** The bottom bar goes while the composer is open, and the note sheet lies over it.
- **The large file.** From the tap to the first rows, a diff of 10,000 lines takes 96 to 108ms, and 278 to 325ms at 4x CPU slowdown (production build, three runs each, headless Chromium).

No check ran on a real phone. The checks ran in Chromium with the size and the touch of a phone, and a short view stood for the keyboard.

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

New: `web/src/components/review/phone.tsx`. Changed: `web/src/components/review/`, `web/src/components/notes/diff-gutter.tsx`, `web/src/components/notes/diff-sheet.tsx`, `web/src/components/thread/thread-phone.tsx`, `web/src/lib/review-route.ts`, `web/src/routes/review.tsx`.
