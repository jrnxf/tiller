# Change, find and start threads in one tool call

Status: built on the branch `thread-update-tool`.

Spec: [tools for threads](../spec.md), sections 5.5, 5.13 and 5.14.

## What

1. `thread.update` does one action on 1 to 50 threads of this runner, with no card: rename, archive, unarchive, settle, unsettle, snooze until a time, or wake.
2. `thread.delete` deletes 1 to 50 threads after the owner approves one card, in every mode.
3. `thread.search` searches the text of the threads, with the archived filter, and gives the id, the title and the snippet of each hit.
4. `thread.list` gives `settled` and `snoozedUntil` for each thread, so "archive the settled ones" needs no other read.
5. `thread.start` with `top: true` makes a top-level thread with no parent, in the caller's folder, another folder, or a new worktree from a base such as `origin/main`. Its mode is never wider than the caller's.
6. An archive, a snooze or a delete of the caller's own thread, or of a thread above it, is refused with a sentence.

## Why

An agent had to send a command to the runner socket by hand to archive a thread. The owner wants each change to the list to be one simple call.

## Acceptance check

- A delete in bypass mode waits for the card. A no deletes nothing.
- An archive of the caller's own thread, a snooze of its parent and a delete of its own thread are refused, and change nothing.
- A batch with one id that names no thread changes nothing, and the error names the id.
- A top-level thread with a mode wider than the caller's is refused. With no mode, it gets the caller's mode.
- `bun preflight` passes.
