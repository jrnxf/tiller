# Quiet runs

Status: built in PR 1077. Changed from the plan:

- A quiet run raises the seen mark only when the owner saw all that came before the run. The plan raised it always, which hid the report of an earlier run.
- A run is also not quiet when the owner stopped it or wrote in it, or answered an ask of it. An ask counts with its answer.
- A turn that a restart cut and the turn that goes on with it count as one run. A turn that a background task starts later needs its own call.
- The tool is on a new tool server, `run`, which only a turn of an automation gets. The note between runs uses the same server. A driver lists its tools at the start of a session, so the seam changes the list between two turns: in place for a live Claude Code, and with a new process for Codex. No change of the list ends work of the owner: Codex keeps its process while a command of an earlier turn runs in the background, and an ACP agent always keeps its process, because it does not tell of such a command. A run in a process with the old tools is not quiet.
- The runner names the feature `automation.quiet`. The service sends `quiet`, and adds the line of the first message, only to such a runner. On an older runner a run works as before, and is never quiet.
- The summary says it as `lastResult.quiet`. The "Done" alert of the Mac app reads it too. The spec named only the push of the hub, and the switch of that push does not exist yet.
- The word "Quiet" in the thread list, and the place of the thread in it, are issue 16. The run still moves `lastAt`, and it still ends a snooze.
- No migration.
- Checked with real Claude Code on a test service and a test runner. A watch with nothing new ended as `Quiet`, with its reason and no unread mark, two times in one thread. A watch with news ended as `Ran`, and its thread was unread.

Wave 2. Spec: [automations](../spec.md), section 5.7.

## What

1. The tool `quiet` (a reason of at most 200 characters), served only in a turn that an automation with `quiet` started.
2. The runner writes an `automation.quiet` entry. At the end of the turn it raises the seen mark of the thread to the end of the log.
3. The summary of the thread says that its last turn was quiet. The hub sends no "Done" push for that turn (`platform/notify/thread-push.ts`).
4. The run tracker sets the outcome `quiet` with the reason as the detail.
5. A turn that failed or that asks the owner is never quiet.

## Why

A watch that runs each hour is useful only when it stays silent while nothing changed.

## Acceptance check

- The bug tests below pass.
- `bun preflight` passes.

## Tests

1. "a quiet run marks its thread unread"
2. "a quiet run sends a Done push"
3. "a failed run that called quiet shows as quiet"
4. "a thread of the owner gets the quiet tool"

## Dependencies

The run on a runner.
