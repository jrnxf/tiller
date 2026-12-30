# The Claude driver

Status: built in PR 440.

Wave 2. Spec: [the runner](../spec.md), section 5.3.

## What

1. The sink of spec section 5.3 as a type in `runner/queue/types.ts` or next to it: `event`, `live`, `ended`, `approval`, `saved` and `process`. Add `modes` and `resume(turn, data, note)` to the type of a driver.
2. A fake driver that plays a script of events, for the tests of the runner.
3. The Claude driver in `runner/drivers/claude/`, over `@anthropic-ai/claude-agent-sdk`:
   - One `query()` in streaming input mode for each live turn. `steer` pushes a user message with priority `next`. `stop` calls `Query.interrupt()`.
   - The events come from `createEventMapper` of `@jrnxf/tiller/chat/server`. The driver imports nothing from `platform/` and passes no `costWeight`, so each weight is 0 (spec section 5.3).
   - The session id goes out through `saved`. A later turn and `resume` start on that session.
   - The permission mode of the thread goes in the options when the owner set one. Else no mode goes in, and Claude decides (spec rule 5).
   - `settingSources` holds `user`, `project` and `local`, the default of the SDK (spec section 5.3). The trust step belongs to the spec of the thread screens.
   - The effort goes on each query.
   - `canUseTool` sends each question through `approval` and waits for the answer to that approval id.
   - `spawnClaudeCodeProcess` starts the Claude Code process in a process group of its own. The driver gives the process group id out through `process` (spec section 5.3). A reversible pick of the coordinator. The owner may change it.
   - `modes` lists the permission modes of the pinned SDK, and its default.
4. One contract file for the `Driver`, as `platform/runtime/runner-contract.ts` does for the host. The fake driver and the Claude driver both pass it. The Claude driver runs on the recordings of `tests/fixtures/sdk` through a fake SDK.

## Why

Claude is the first provider (decision 0014, decision 2). The host drives Claude through the same SDK today, so the facts of `platform/runtime/sdk-runner.ts` hold. The contract file keeps the fake driver and the real one from drifting apart, and the thread host tests run on the fake.

## Acceptance check

- The contract test passes for both drivers.
- Each recording under `tests/fixtures/sdk` that the driver plays gives events that pass the schemas of `chat/protocol`.
- A stop in the middle of a tool call ends the turn through `ended`, with no second `ended`.
- The process group id that `process` gives names a running process group. A kill of that group ends the Claude Code process and each tool process under it. No source shows that the Bash tool of Claude Code keeps its children in that group. If the check fails, walk the process tree from the Claude Code process and end each child. If that also fails, record the gap in the pull request.
- `bun preflight` passes.

## Tests

1. "a steer during a tool call reaches the model after the turn"
2. "a stop before the first event leaves the turn open"
3. "a thread with no mode set runs with a mode of the runner"
4. "a resume starts a new session in place of the saved one"
5. "a tool process lives on after its process group is killed"

## Dependencies

PR 436, the fixes of the queue. The sink type touches `runner/queue/types.ts`, so wait for PR 436 to land first.

## Note

The Codex and ACP drivers, a question from the agent, the limits of a subscription and the list of models stay with the drivers spec.
