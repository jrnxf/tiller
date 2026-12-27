# Say before a start that the sandbox cannot start

Status: planned.

Wave 3. Spec: [threads with no folder](../spec.md), section 4.4.

## What

1. The runner checks once at start whether the sandbox of Claude Code can start on its host, and again after a start fails with `sandbox_required_unavailable`. It reports the result and its cause with the Claude provider.
2. On the new-thread page, when the picked agent is Claude and the sandbox cannot start, "No folder" is off, with the cause under it ("Host has no sandbox (bwrap is missing)").
3. When "No folder" is picked and the owner then picks a runner or agent where it cannot start, the chip goes back to the folder used last, and the line under the composer says why.
4. Open question 1 of the spec (an ACP agent with no folder) is decided before this issue starts. With answer (a), the same off state covers an ACP agent, with "This agent has no sandbox".

## Why

Today the owner types a message, sends it, and only then learns that the thread cannot start (spec fact 6).

## Acceptance check

- On a Linux runner host with no `bwrap`: "No folder" is off with its cause, and Send cannot start such a thread.
- On the Mac: "No folder" is on.
- `bun preflight` passes.

## Tests

1. "a runner with no sandbox offers a start with no folder" (the check must report off when Claude Code reports `sandbox_required_unavailable`).

## Dependencies

01. Open question 1 of the spec.
