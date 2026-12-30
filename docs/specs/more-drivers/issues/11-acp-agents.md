# The ACP agents of the owner

Status: built in PR 616.

Wave 5. Spec: [more drivers](../spec.md), sections 5.10 and 7.2.

## What

1. A table `acp_agents` in `runner/store/schema.ts`, with a migration: an id, the name, the command, the arguments (JSON) and the environment (JSON). Write each query with Drizzle (`AGENTS.md`).
2. Two commands in `chat/protocol/commands.ts`: `acp_agent.add` (name, command, arguments, environment) and `acp_agent.remove` (id). The runner applies them with the rule of one effect of the other commands.
3. At the start of the runner and at each add, the runner runs `initialize` on each agent and keeps the answer. A failed check gives a provider that is not ready, with the error as its `reason`.
4. Each agent joins `GET /v1/providers` with kind `acp`. Its models and modes come from its last session, else only "Default". `makeDriver` makes an ACP driver (issue 09) for its threads.
5. Settings → Providers → Add agent (`web/src/routes/settings.tsx`): the form of the name, the command, the arguments and the environment. Under the environment: "Stored as plain text on this Mac. Sign in through the agent when you can." Each agent shows its state and a Remove button.
6. The runner never downloads an agent.

## Why

The owner picked a command that they name, as Zed and T3 Code offer (spec section 7.2). The stored shape matches the `cmd` and `args` of an ACP registry entry, so the registry can come later with no change to the store.

## Acceptance check

- The owner adds Gemini CLI as `gemini` with `--acp`, and the new thread screen lists it as ready.
- An agent with a command that does not exist shows its error and is not ready.
- A remove takes the agent off the list. Its threads keep their logs.
- `bun preflight` passes.

## Tests

1. "an added agent with a wrong command shows as ready"
2. "an agent added twice by a retry shows two times"
3. "the provider list answers at once while the check of an agent hangs"
4. "a removed agent leaves no copy of its environment in the store folder"

## What the work changed

- The id of an agent is the id of its `acp_agent.add` command. Its threads name it as their provider, and it cannot clash with `claude` or `codex`.
- The runner commands go to a new path, `POST /v1/commands`, with their own schema (`runnerCommandSchema`). They name no thread, so they stay out of the thread commands.
- A new table `runner_receipts` keeps the receipt of each runner command with an HMAC of the command, not the command. The body holds the environment, and a remove must leave no copy of it. The HMAC key is `receipt.key` beside the store (mode 0600), so a guess of a short value cannot be checked against a digest. The runner writes a new key to a temp file, syncs it, links it to `receipt.key`, and syncs the folder, so a crash never leaves an empty key. Each start first removes any temp file that a crash left, since it can be a second link to the key. The read follows no link, does not wait on a FIFO, and takes only a regular file of the runner user, with one name and 32 bytes. Then it makes a key file with a wider mode 0600. A retry after a remove gets the first receipt and adds nothing.
- A remove leaves no copy of the environment in the store folder while the runner runs: the store sets `PRAGMA secure_delete = ON`, and a remove runs `PRAGMA wal_checkpoint(TRUNCATE)`. A checkpoint that a reader blocks logs one line with no value.
- `acp_agents` also has `added_at`, `modes` and `models`: the lists of the last session, so a restart keeps them (item 4).
- A provider of kind `acp` has an `agent` field: the command, the arguments and the names of the environment, never a value. Settings shows the values masked.
- `acp_agent.remove` of an id that no agent has is refused with the new code `agent_unknown`.
- No request waits for a check. The desktop bridge cuts a request at 10s, and a check can take 15s (OpenCode answered `initialize` in about 4.6s on a Mac, and `npx` takes longer on its first run). The add answers when the agent is stored, as VS Code and Claude Code do for an MCP server. Until its first check ends, an agent shows in `GET /v1/providers` as not ready, with `checking: true`. Settings shows "Checking…" on its row, and Settings and the new thread screen read the list again each second while an agent is `checking`.
- Settings takes the first list from the list of the new thread screen when it has one. Else the loader of Settings waits for the list 100ms at most, under the 150ms pending time of the router, so a quick answer shows the whole screen in one paint and a slow one does not keep the window blank. Until the list answers, Settings holds back the groups from Providers down: the number of rows is not known, and rows that came later would push the groups under them down. The hold lasts for one read: the list reads once, with no retry, and a read that takes over 2s ends. A list that fails shows its error as a row with "Try again", with the groups under it. "Try again" reads once more.
- A cut stderr tail with no newline in it shows nothing: the cut can split a key, and the scrub cannot find a part of one. Values of the environment under 8 characters stay out of the scrub, as before: they match common words (`1`, `true`, `debug`), and an API key is longer.
- The store step of this issue is version 11: main took each number before it while the branch was open. A step runs by its place in the list, so a dev store from an earlier build of this branch skipped a step of main. Delete such a store. It opens, but it is broken.
- The two lines in `runner/server/server.ts` that serve `/v1/commands` and pass the agents to `GET /v1/providers` wait for the release of a claim on that file. The logic is in `runner/server/runner-commands.ts`.
- The dev variable `TILLER_RUNNER_ACP_AGENTS` of issue 09 is gone: the store replaces it.

## Follow-ups

- A "Check again" button on the row of an agent, to run its check again after the owner fixes it (an install or a sign-in). Today a check runs only at the start of the runner and at the add.

## Dependencies

Issue 09.
