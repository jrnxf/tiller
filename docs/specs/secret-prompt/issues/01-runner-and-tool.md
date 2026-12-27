# The protocol, the runner and the tool

Status: planned.

Wave 1. Spec: [a secret prompt for an agent](../spec.md), sections 5.2 to 5.7 and 5.10.

## What

1. The events `secret.request` and `secret.update` and the command `secret.answer`, in `chat/protocol/`, with the schemas of spec section 5.3. Add valid and invalid fixture lines, as each event and command has. Update the protocol spec.
2. The feature name `secret.answer` in `RUNNER_FEATURES`. The runner names it in its `hello`.
3. `runner/secrets/seal.ts`: one key pair for each request, and the open of a sealed answer (spec 5.4). First run `@hpke/core` once in Bun. If it fails, write the same steps with `crypto.subtle`, and say so in the pull request.
4. `runner/secrets/files.ts`: the write of a value (0700 folders, a 0600 file, the mode set at the create), the remove of the folders of a turn and of a thread, and the sweep at the start of the runner (spec 5.5 and 5.6).
5. `runner/secrets/values.ts`: the live values of each thread. The redact sink marks each whole live value of 8 characters or more, in stored texts and in live streams, with the hold of spec 5.7.
6. The thread host: a secret ask next to the approval and the question. It writes `secret.request`, sets the thread to `waiting`, takes `secret.answer`, opens it, and writes `secret.update` with the names only. A `secret.answer` to a closed request is refused with `secret_closed`. One that does not open or does not fit the fields is refused with `secret_invalid`, and the card stays open. The end of the turn closes an open request as `cancelled`.
7. The tool `chat.request_secret` in `runner/tools/chat.ts`, with the name, the description and the input of spec section 5.2, word for word. The two new lines of the `chat` text in `runner/tools/index.ts`. The limits in `runner/tools/limits.ts`.
8. `ToolRunner` gets a `secrets` access: ask, with the 3,600s limit.
9. The fake driver and the fake tool call can call the tool, so issue 02 and issue 03 have a source.
10. The eval case `evals/agent/cases/tiller-secret-prompt`: the stub of `evals/agent/stubs/tiller-mcp.ts` serves the new tool, and the case grades that the agent calls it and writes no request for the token in its answer.

## Why

The value must have one path and rest nowhere in the clear. The runner stores each command body, so the seal is part of the first build, not a later one. The redact covers an agent that prints the file.

## Acceptance check

- With the fake driver: a call of the tool, a sealed answer over the socket, and a read of the file by a test command give the value. After the turn the file and its folders are gone.
- A search of the store file of the runner and of its log for the value finds nothing.
- A real Claude turn in a thread with a folder, one in a thread with no folder, and a real Codex turn each read a secret file with `cat` inside a command. Say in the pull request which of the three passed.
- The built check of the older reader: a hub and an app of the last release keep a `secret.request` entry that they do not know. If one closes its line or drops the thread, gate the events on a feature and say so here.
- `bun preflight` passes.

## Tests

Each line is the bug that the test catches.

1. "a token that the owner gave to an agent is in the command table of the runner"
2. "a token that the owner gave shows in the thread when the agent prints its file"
3. "a token that comes in two parts of a live stream shows in the thread"
4. "the secret file is still on disk after its turn ended"
5. "a kill of the runner leaves a secret file on disk after the next start"
6. "an answer sealed for one card opens another card"
7. "a second answer to a card that closed writes a file"
8. "another user of the machine can read the secret file" (the modes of the folders and the file)
9. "chat.show shows a secret file in the chat"
10. "an answer with a field that the card did not ask for writes a file of that name"

Tests 1 to 7 and 10 are integration tests against the fake driver. Test 8 and test 9 are unit tests of `files.ts` and `chat.ts`. No browser test.

## Files

New: `runner/secrets/seal.ts`, `runner/secrets/files.ts`, `runner/secrets/values.ts`, their tests, `evals/agent/cases/tiller-secret-prompt/case.ts`.

Changed: `chat/protocol/schema.ts`, `commands.ts`, `events.ts`, `line.ts`, `index.ts`, the protocol fixtures, `runner/thread/host.ts`, `runner/queue/types.ts`, `runner/core/core.ts`, `runner/mcp/redact.ts`, `runner/tools/chat.ts`, `runner/tools/index.ts`, `runner/tools/limits.ts`, `runner/tools/tool.ts`, `runner/main.ts` (the sweep), `runner/drivers/fake.ts`, `runner/drivers/fake-tool-call.ts`, `evals/agent/stubs/tiller-mcp.ts`, `package.json` (the HPKE package).

## Dependencies

The branch `t3/automations-thread-tools` on main (spec 5.11): it changes `runner/tools/tool.ts`, `runner/thread/host.ts`, `runner/queue/types.ts` and the protocol files.
