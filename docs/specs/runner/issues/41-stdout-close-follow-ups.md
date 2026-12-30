# Two follow-ups of the stdout close fix

Status: done in PR 950. Item 1: the wait loop has a 10s deadline, and a mutation of the EPIPE line now fails with "The log has no ... line" and the log text, not a timeout. Item 2, measured with Bun 1.4.5 on macOS 26 and Linux 7.0, a child in a pseudo terminal whose terminal closes: SIGHUP ends it first (signal 1). With SIGHUP ignored, the next write gives EIO. The runner now stops cleanly on SIGHUP, as on SIGTERM (measured: exit 0, with "The runner stops on SIGHUP." and "The runner stopped" in the log), and the comment of `useLog` says so.

Spec: [the runner](../spec.md). No section states the stdout copy. The code is `useLog` in `runner/main.ts`.

Both items are small, and they touch the same fix. One pull request can fix both.

## 1. The EPIPE test has no deadline of its own

### What happens

The test "a runner whose stdout closes goes on, and stops cleanly" (`runner/server/server.test.ts:404-430`) waits in a loop for the EPIPE line in the log (`runner/server/server.test.ts:419`). The loop stops only when the line comes or the runner exits. Only the test limit of 20s ends it (`runner/server/server.test.ts:430`).

If a later Bun stops giving EPIPE when the reader cancels, the test fails with a plain timeout. The failure then does not say what was missing.

### What to do

Give the loop its own deadline, under the test limit, with `performance.now()`. Past it, fail with a message that names the missing line and shows the log text.

## 2. The comment on a closed terminal names EIO with no measure

### What happens

The comment of `useLog` says: "a closed pipe gives EPIPE, a closed terminal EIO" (`runner/main.ts:94-95`). The test measures EPIPE only. No measure of EIO on a closed terminal is in the pull request or in the code.

### What to do

Measure it. Start the runner in a pseudo terminal, close the terminal, and read the log line `stdout failed (<code>)`. Do it on Linux and on macOS. Then write the code that each one gave into the comment. If a measure is not possible, change the comment to say that EIO is likely and not measured.

## Acceptance check

- With the EPIPE line removed by a mutation, the test fails with the new message, not with a timeout.
- The comment of `useLog` names only codes that a measure gave, or says "not measured".
- `bun preflight` passes.

## Tests

No new test. Item 1 changes a test. Item 2 changes a comment.

## Dependencies

No shared code: runner issue 39 adds a stdout error listener to `runRemote`, in another file.

<!--
Sources of each fact:
- The EPIPE test, its wait loop and its 20s limit: read, runner/server/server.test.ts:404-430, the loop at :419 on origin/main 16bfeec55.
- The comment names EIO for a closed terminal: read, runner/main.ts:94-95 on origin/main 16bfeec55.
- No EIO measure: read, the commit message of PR 836 (35e3a3153) and the test file. It names only the EPIPE test.
- A later Bun change can stop the EPIPE: the review of PR 836. Not measured.
-->
