# Send is on during the reopen hold, and the runner refuses the message

Status: built in PR 1032. Found in the review of PR 843. The owner picked option 1 on 2026-12-26.

Spec: [the runner](../spec.md), section 5.5, the restart rule, and section 6, a cancel and the queue.

## What happens

After a failed step, the core keeps the state of the thread from before the step while the thread opens again (`hold`, `runner/core/core.ts:643-662`). During that hold, `viewOf` turns off only `cancel` in the state that the apps read (`core.ts:677-680`). So `can.send` stays on, and the app offers Send.

A command goes to the host of the thread (`core.ts:997-999`). During the hold that host is closed. A closed host refuses each command with `HostStopped`, because `serial` throws it for a closed host (`runner/thread/host.ts:1232`, `:2595`). So a message that the owner sends during the hold is refused, while the screen said Send would work.

## Why

The owner types a message, sends it, and loses it, with no sign before the send that it could not work.

## What to do

The owner's pick, 2026-12-26: option 1. A message sent during the reopen hold is queued, and it goes out when the thread opens again, as Claude Code does with a queued message. The runner must not refuse it with `HostStopped`.

The build: the core keeps a wait for each thread that opens again after a failed step. A command of that thread waits until the new host is in place, then goes to it, behind its restart rule. Each command keeps its place in the order.

The options were:

1. Keep the message and send it after the reopen. **Recommended.**
2. Turn off Send during the hold, as `viewOf` turns off cancel.

The reasons for the recommendation:

- Comparable products: no checked product covers a send during a reconnect. In a near case, Gemini CLI queues a message while the model is busy and sends it when the session is ready ([useMessageQueue.ts](https://github.com/google-gemini/gemini-cli/blob/65067659da4db7a7f354379b7aa118b3cf2b749a/packages/cli/src/ui/hooks/useMessageQueue.ts)). Codex CLI queues a message with Tab while a task runs ([chat_composer.rs](https://github.com/openai/codex/blob/f8cc658d4616a071489aa0d2d67a04b57cb20412/codex-rs/tui/src/bottom_pane/chat_composer.rs)).
- In the repo: the rule in `AGENTS.md` copies Claude Code, which sends a queued message after a cancel. That is a near case, not the same case, so it is a weak reason. No measure exists of how often the owner sends during a hold.

## Acceptance check

- With option 1: a message sent during the hold runs after the thread opens again. No `HostStopped` reaches the app.
- With option 2: the state during the hold has Send off, and the composer shows it off.
- `bun preflight` passes.

## Tests

One runner test in `runner/core/core.test.ts`, bug name "a message sent during the reopen hold is refused with HostStopped".

## Dependencies

None.

<!--
Sources of each fact:
- hold and its timer: read, runner/core/core.ts:643-662 on origin/main 78884c641.
- viewOf turns off only cancel: read, runner/core/core.ts:672-680 on origin/main 78884c641.
- A command goes to the host of the thread: read, runner/core/core.ts:987-1007 on origin/main 78884c641.
- A closed host refuses with HostStopped: read, runner/thread/host.ts:443, :1228-1232 and :2595 on origin/main 78884c641.
- The AGENTS.md rule on a queued message after a cancel: read, AGENTS.md on origin/main 78884c641.
- Comparable products: a web read of the linked source files on 2026-12-25. Each line was not opened again here.
-->
