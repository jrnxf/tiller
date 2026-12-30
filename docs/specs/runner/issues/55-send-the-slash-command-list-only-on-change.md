# The runner sends the slash command list in each session frame

Status: done in PR 958. Found in the review of PR 755.

Spec: [the runner](../spec.md), section 5.3, the driver (the `commands(list)` call).

## What happens

The thread host keeps the last slash command list of the driver in memory (`runner/thread/host.ts:981-982`). A new list that equals the last one sends no new state (`host.ts:1077`). But the state of a thread always holds the full list (`commandsField`, `host.ts:1343` and `:1371-1375`). The runner sends that state as a `session` frame each time the state changes for any reason (`runner/server/server.ts:188-189`).

A list can be up to 64KiB as JSON (`COMMAND_LIST_BYTES_MAX`, `runner/thread/slash-commands.ts:22`). The longest real list seen is 36,355 bytes (`slash-commands.ts:19-20`).

The runner spec says the same: the host "sends it in the `session` frame" (`docs/specs/runner/spec.md:207`).

## Why

Each state change of a thread, such as the start or the end of a turn, sends the same list again. That is up to about 36KB per frame for each reader, with no change in it.

The review of PR 755 says that Zed and the Agent Client Protocol send the list only when it changes. Nobody checked that claim for this issue.

## What to do

1. Send the list in the first `session` frame of a stream, and then only when it changes.
2. Keep the last list in the client, so a frame with no list keeps the one it has.
3. Change the line of the runner spec at section 5.3, and the protocol spec if the frame shape changes.

## Acceptance check

- A state change with the same list sends a `session` frame with no list.
- A new list reaches each open stream once.
- A new stream gets the list in its first frame.
- `bun preflight` passes.

## Tests

One runner test, bug name "each session frame repeats the same slash command list".

## Dependencies

The client side reads the list from the `session` frame (thread protocol section 5.3). That change goes in the same pull request.

<!--
Sources of each fact:
- The last list in memory and the same-list skip: read, runner/thread/host.ts:981-982 and :1072-1081 on origin/main 78884c641.
- The state holds the full list: read, runner/thread/host.ts:1343 and :1371-1375 on origin/main 78884c641.
- The state goes out as a session frame: read, runner/server/server.ts:188-189 on origin/main 78884c641.
- The size limit and the longest list seen: read, runner/thread/slash-commands.ts:18-22 on origin/main 78884c641.
- The spec line: read, docs/specs/runner/spec.md:207 on origin/main 78884c641.
- Zed and ACP send the list only on a change: from the review of PR 755. Not checked here.
-->
