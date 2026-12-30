# A failed restart after a good start writes no new restart.failed entry

Status: done in PR 954. The row ends only at a stored mark that is not `failed` and is newer than the last `restart.failed` entry, so a lost mark write does not push "Failed" twice. The first acceptance item has no test, for the reason under Tests. A thread whose agent is unavailable keeps the mark `failed` through a good start, so for it the row goes on, as for a thread whose last turn failed. The line numbers below are from before PR 954: the code is `markCheckFailed` in `runner/thread/host.ts`.

Spec: [the runner](../spec.md).

## What happens

When the restart check of a thread fails, the host writes one `restart.failed` entry (`markCheckFailed`, `runner/thread/host.ts:1440-1472`). It writes none when the newest entry that is not a `thread.update` is a `restart.failed` already (`host.ts:1458`). So a row of failed starts writes one entry, and the hub pushes "Failed" once.

The guard does not ask whether a good start came between two failed starts. Take this order:

1. A start fails the check. The host writes the entry R, and the hub pushes "Failed" with the key `entry:<log id>:<seq of R>`.
2. The next start passes the check, and it writes no entry.
3. A later start fails the check again.

At step 3 the newest entry is still R, so the host writes no entry. The hub then keys the push on R, which it claimed at step 1, so the phone gets no push, and the transcript shows no new line.

## Why

A failed start after a good one is a new fact, so the owner must see it. The guard only makes sense for a row of failed starts with nothing between them.

## What to do

Write the entry again unless the stored mark before this check was `failed`. A good start of an idle thread stores the mark `idle` (`stateSince`, `host.ts:1289-1299`), so that start ends the row. Two lines in `markCheckFailed`:

1. As its first line: `const wasFailed = stateMark?.name === "failed"`.
2. The guard at `host.ts:1458` becomes `if (last === undefined || (wasFailed && last.event.type === "restart.failed")) return`.

A thread whose last turn failed keeps the mark `failed` through a good start, so step 3 writes no entry for it. That thread was failed the whole time, and the line of step 1 still shows.

## Acceptance check

- The order above writes a second `restart.failed` entry at step 3, and the hub pushes "Failed" with its key.
- A row of failed starts with no good start between them still writes one entry (`runner/core/core.test.ts:3826`).
- `bun preflight` passes.

## Tests

None yet. No real path is known in which step 2 writes no entry:

- A good start after a cut turn writes its `result`, or resumes it, which writes entries too. The newest entry is then no longer R, and step 3 writes an entry today.
- For an idle thread, step 2 would need a kept process group that fails to end at step 3, with no turn between them.

A test that reaches step 3 today needs a store fake that fails the check without failing the commit. It would test the fake more than the product, so it scores under 60 (`docs/testing.md`). Add the test with the fix once a real path is known.

## Dependencies

None. Runner issue 49 covers other points of `markCheckFailed` (its comment, a dead guard and 2 untested cases). Do it before or after this one.

<!--
Sources of each fact:
- markCheckFailed and its guard: read, runner/thread/host.ts:1440-1472 on feat/restart-failed-entry after the merge of origin/main 3d7c3d4b5.
- A good start stores the mark of its state: read, stateSince at host.ts:1289-1299 on the same tree.
- The hub keys the push on the restart.failed entry: read, platform/notify/thread-push.ts on the same tree.
- A good start after a cut turn writes its result or resumes it: read, recover at host.ts:2533-2560 on the same tree.
- Score under 60: the bar of docs/testing.md, and the review of PR 875.
-->
