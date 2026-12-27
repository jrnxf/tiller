# Say before a start that the sandbox cannot start

Status: built in PR 1108. Changed from the plan:

- The check starts Claude Code with the sandbox settings of such a thread and sends no message, so no model runs. On a Linux host with no `bwrap` it refused in about 1s, and on a Mac it started in about 0.6s.
- The cause names each missing tool: "Host has no sandbox (bwrap and socat are missing)".
- With "No project" off, no start can fail and check again. So a read of the providers checks again when the answer is older than 60s, and an install of the tools needs no restart of the runner.
- The app has one runner to pick, so only a change of the agent can move the chip back.
- Open question 1 took answer (a).

Wave 3. Spec: [threads with no folder](../spec.md), section 4.4.

## What

1. The runner checks once at start whether the sandbox of Claude Code can start on its host, and again after a start fails with `sandbox_required_unavailable`. It reports the result and its cause with the Claude provider.
2. On the new-thread page, when the picked agent is Claude and the sandbox cannot start, "No project" is off, with the cause under it ("Host has no sandbox (bwrap is missing)").
3. When "No project" is picked and the owner then picks a runner or agent where it cannot start, the chip goes back to the folder used last, and the line under the composer says why.
4. Open question 1 of the spec (an ACP agent with no folder) is decided before this issue starts. With answer (a), the same off state covers an ACP agent, with "This agent has no sandbox".

## Why

Today the owner types a message, sends it, and only then learns that the thread cannot start (spec fact 6).

## Acceptance check

- On a Linux runner host with no `bwrap`: "No project" is off with its cause, and Send cannot start such a thread.
- On the Mac: "No project" is on.
- `bun preflight` passes.

## Tests

1. "a runner with no sandbox offers a start with no folder" (the check must report off when Claude Code reports `sandbox_required_unavailable`).

## Dependencies

01. Open question 1 of the spec.
