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
5. **A new note does not open the dock.** The count and the chip show it. A send folds the dock. The row says "Sending…" when the receipt takes more than 300ms. It says "Sent." or "Queued for the next turn." only when the runner accepts. A message that waits on the device shows as "1 message waits to send". A refusal opens the dock. The newest result shows, and an older refusal comes back after it.
6. **A question of the agent** takes the place of the message, so the dock then shows "Answer in the thread". Nothing sends then: `mod+enter` does nothing, and "adds and sends" in a note field only adds the note.
7. **One open field for each review**, over all its files. Its words and its lines stay above the file boxes (`web/src/components/notes/open-note.ts`), so a new layout, a new width, the other view, a close of the review and a switch of the thread keep them. They live as long as the page: a reload drops them. A press on another line takes the words there.
8. **The lines of an open note are found again after each new diff**, by a diff of the old rows and the new rows of that side. A line that moved to another place in the order counts as gone. With the lines gone, the field keeps its words, says "These lines are not in the diff now. Pick a line for the note.", and adds nothing until a line is picked. When the file has no such rows any more (a commit, a binary file), the note goes on the lines as they were picked.
9. **A note whose field has no place waits in a row over the dock**: "Note not added", its place and its words. "Continue" opens the field again. When its file left the list or has no rows, "Add note" adds it with the copy of its lines, as a note of the draft keeps its copy after its lines change. "Discard" drops it. The row also shows after a fold of the file, after Escape outside the field, and after a press on a chip.
10. **A changed note of a chip saves** on a press outside, and when the chip goes. Escape in the field and Cancel drop the change.
11. **Chips show at each desktop width**, with the first words of the note. They scroll sideways. A phone shows the count alone.

## Acceptance check

- "**A note never needs its target to be read.**" (notes spec, rule 1): a note of the review reads whole after the file changed.
- A note made in the review shows in the tray of the thread view, and the other way round.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. Browser: "I open the review from a changed file, write a note on a line, send it, and the agent does not get the note". Scored 72 and added: `e2e/review-notes.spec.ts`, on a real runner with a scripted agent.
2. Unit: "the agent adds lines at the top of the file, and my open note moves to other code" (`diff-anchor.test.ts`).
3. Unit: "the agent changes the file, and the mark of my note shows on code that the note is not about" (`diff-anchor.test.ts`).

## Files

Changed: `web/src/components/review/`, `web/src/components/notes/` (`diff-gutter.tsx`, `diff-anchor.ts`, `open-note.ts` (new), `note-popover.tsx`, `diff-sheet.tsx`, `note-tray.tsx`), `note-list.tsx` (the bubble of item 5), `web/src/components/thread/composer-dock.ts` (new), `thread-view.tsx` and `thread-composer.tsx` (the box that the dock borrows).
