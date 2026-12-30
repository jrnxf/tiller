# The note between runs

Status: built in PR 1068. Changed from the plan:

- The tool is `note` on the tool server `run`, which only a turn of an automation gets. An empty note is refused, and the note before it stays.
- The tracker stores the note when the run ends, not while it works. A run ends once, so a second copy of its entries never stores the note again. A run that failed leaves its note too.
- Migration 0094 adds `note_cleared_at` to `automations`. A Mac that was away can send a note from before the clear, and the hub drops it by that time. The API does not give the column.
- The clear compares the clock of the service with the clock of the Mac. A Mac whose clock is ahead can bring back a note that it wrote just before the clear.
- A turn that a background task starts after the run still has the tool. So has a retry of the owner. The tool refuses their note, because the tracker no longer reads it.
- A fire can be the first to see that the run before it ended. It reads the automation again after that check, so its message holds the note.
- The route `DELETE /v1/automations/:id/note` was there from the API (issue 03). It now also keeps the time of the clear. A runner can clear the note of its own automation only.
- A command that waits for its Mac holds the note of its due time. A clear after that does not reach it.
- A Codex process with a command in the background, and each ACP process, keeps the tools that it started with (issue 07). The tool `note` can be missing there. The run then ends as normal with no note, and the note before it stays.
- A run can leave a note and then call `quiet`. The hub stores the note, and the run is quiet. A run of an automation that is not quiet gets only `note`.
- An older runner has no such tool, so its runs leave no note, and they still read one. No new name in `RUNNER_FEATURES`: no command, frame or field of the hub is new. An older hub keeps the entry and skips it.
- The thread view shows only the tool step. The note itself is for the detail view (issue 14).

Wave 2. Spec: [automations](../spec.md), section 5.8.

## What

1. The tool `note` (a text of at most 4,096 bytes), served in a turn that an automation started. A larger text fails with an error that names the size and the cap.
2. The runner writes an `automation.note` entry. The run tracker stores the text and its time on the automation.
3. The first message of the next run gets the block of spec section 5.8, after the prompt. With no note, no block.
4. `DELETE /v1/automations/:id/note` clears it.

## Why

A run with a fresh session has no memory. The note lets it report only what changed.

## Acceptance check

- The bug tests below pass.
- `bun preflight` passes.

## Tests

1. "the next run does not see the note"
2. "a cleared note comes back in the next run"
3. "a note of 5,000 bytes is cut with no error"

## Dependencies

The run on a runner.
