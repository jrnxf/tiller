# The notes of a draft, the tray and the queue row

Status: built in PR 567.

Wave 2. Spec: [notes on any output](../spec.md), section 5.7 (before the send, in the queue), decisions 6 items 4, 5 and 8, the owner's pick 7.3, and spec section 1, item 3.

## What

1. The composer model in `chat/client/composer.ts` holds the notes of the draft: add, edit, remove. A draft with notes and no text can send.
2. The drafts store moves to `tiller.thread.drafts.v2` in `chat/client/drafts.ts`, with `{ text, notes }` for each thread. It reads a v1 entry as text with no notes. The rename of the keys to `tiller` removed that read and its test, because nothing writes a v1 entry under the new name.
3. The tray: a row of chips above the field in `web/src/components/thread/thread-composer.tsx`. A chip shows its note number, an icon of its kind, the place (`main.ts:12-18`, "Answer, turn 3", `#pricing h2`), and the first words of the comment, or of the copy when the comment is empty. A click on the chip opens its popover to edit (the popover comes with issue 04). An × removes it. The tray wraps to a second row, then scrolls.
4. Notes do not go in the text (the owner's pick 7.3).
5. The queue row in `web/src/components/chat/composer-queue.tsx` shows "+ 2 notes" after its text.
6. The app checks the limits of spec section 5.2 before the send, and shows the reason of a refusal of the runner.

## Why

The owner adds several notes before one send (decision 0013, item 4). A lost set of notes costs more than a lost sentence, so the notes stay with the draft across a reload (decision 6 item 5). Each chip shows its number, so the owner can write "do note 2 first" in plain text.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The text of a message stays as the owner wrote it.** The runner makes the prompt text of the notes at the hand-off to the driver. It stores none of it."

Checks:

- A note survives a reload and the queue, with no change to its text or its anchor. (Spec section 1, item 3.)
- A v1 draft entry loads as text with no notes.
- A draft with notes and no text sends.
- The text field holds no note marker after a note is added.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a reload drops the notes of a draft"
2. "a v1 draft entry fails to load after the move to v2"

## Files

Changed: `chat/client/composer.ts`, `chat/client/drafts.ts`, `web/src/components/thread/thread-composer.tsx`, `web/src/components/chat/composer-queue.tsx`. New: `web/src/components/notes/note-tray.tsx`.

The thread tools issues 03 and 10 change `thread-composer.tsx` and `composer.ts` too. Merge the base before review.

## Dependencies

Issue 01. Issue 04 builds on this one: its popover adds to this tray.
