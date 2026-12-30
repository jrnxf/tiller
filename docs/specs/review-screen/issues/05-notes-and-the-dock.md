# Notes on lines, and the note dock

Status: built on 2026-12-30 in PR 1217.

Wave 3. Spec: [the review screen](../spec.md), sections 3.2 and 3.6, and the [notes spec](../../notes/spec.md), section 5.4. Depends on: issue 04.

## What

1. The gutter of a file of the review takes a note on a line or a range, as in a step diff. The anchor has `source: { commit }`, the `commit` of the diff answer.
2. `runner/notes/prompt.ts` needs no change: it writes the file, the side, the lines and the copy, and never reads `source`.
3. The note dock at the bottom of the review: the tray and the composer of the thread's draft, folded to one line until it has a note or focus. It is the same draft as the thread view, not a copy. Mount one composer only: the dock shows the composer of the thread page and does not make a second one.
4. `mod+enter` sends (id `review-send`). The review stays open after a send, and the dock folds.
5. The bubble of a sent note with a `commit` source opens the review at its file. When the file is no longer in the list, the bubble shows the copy of the lines, as today.

## Why

Notes on lines that go to the agent in one send are what 4 of the 7 agent apps do (spec section 2.2), and the notes spec planned this anchor for the review.

## What the build settled

1. **One composer, which the dock borrows.** The composer draws into a box of its own through a portal (`web/src/components/thread/composer-dock.ts`). The review moves that box into its dock and gives it back when it closes. The composer never unmounts, so its draft files and its waiting messages stay.
2. **A press on a line number opens the note field at once** in the review. In a step diff the press still only picks the line. A letter typed after a bare pick would reach the shortcuts of the app.
3. **A context line takes a note on the new file**, also when the press is on the left side of the split view. The agent then gets a number of the file as it is now.
4. **A mark needs the same lines.** A note marks its rows only while they read as the copy in the note. After a change of the file the chip still reads whole, and no other code takes the mark.
5. **A new note does not open the dock.** The count and the chip show it. A send folds the dock, and the row says "Sent." or "Queued for the next turn."
6. **A question of the agent** takes the place of the message, so the dock then shows "Answer in the thread".

## Acceptance check

- "**A note never needs its target to be read.**" (notes spec, rule 1): a note of the review reads whole after the file changed.
- A note made in the review shows in the tray of the thread view, and the other way round.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. Browser: "I open the review from a changed file, write a note on a line, send it, and the agent does not get the note". Scored 72 and added: `e2e/review-notes.spec.ts`, on a real runner with a scripted agent.
2. Unit: "the agent changes the file, and the mark of my note shows on code that the note is not about" (`diff-anchor.test.ts`).

## Files

Changed: `web/src/components/review/`, `web/src/components/notes/diff-gutter.tsx` (only where the source of the anchor is fixed to a step), `web/src/components/notes/note-list.tsx` (the bubble of item 5), `web/src/components/thread/composer-dock.ts` (new), `thread-view.tsx` and `thread-composer.tsx` (the box that the dock borrows).
