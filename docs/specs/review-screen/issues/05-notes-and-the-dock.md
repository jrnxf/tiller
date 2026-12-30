# Notes on lines, and the note dock

Status: not built.

Wave 3. Spec: [the review screen](../spec.md), sections 3.2 and 3.6, and the [notes spec](../../notes/spec.md), section 5.4. Depends on: issue 04.

## What

1. The gutter of a file of the review takes a note on a line or a range, as in a step diff. The anchor has `source: { commit }`, the `commit` of the diff answer.
2. Check `runner/notes/prompt.ts`: the text that the agent gets for a note with a `commit` source names the file, the lines and the copy. Fix it there if it reads only a `seq` source.
3. The note dock at the bottom of the review: the tray and the composer of the thread's draft, folded to one line until it has a note or focus. It is the same draft as the thread view, not a copy.
4. `mod+enter` sends (id `review-send`). The review stays open after a send, and the dock folds.
5. The bubble of a sent note with a `commit` source opens the review at its file. When the file is no longer in the list, the bubble shows the copy of the lines, as today.

## Why

Notes on lines that go to the agent in one send are what 4 of the 7 agent apps do (spec section 2.2), and the notes spec planned this anchor for the review.

## Acceptance check

- "**A note never needs its target to be read.**" (notes spec, rule 1): a note of the review reads whole after the file changed.
- A note made in the review shows in the tray of the thread view, and the other way round.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. Browser: "I open the review from a changed file, write a note on a line, send it, and the agent does not get the note". Score it first. Under 60, prove the send in the view model and the prompt text in the runner.
2. Runner, only if step 2 found a gap: "the agent gets a note of the review with no file and no lines".

## Files

Changed: `web/src/components/review/`, `web/src/components/notes/diff-gutter.tsx` (only where the source of the anchor is fixed to a step), `runner/notes/prompt.ts` if needed.
