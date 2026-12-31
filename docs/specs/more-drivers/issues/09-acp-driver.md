# The ACP driver

Wave 4. Spec: [more drivers](../spec.md), sections 2.3, 5.3, 5.4, 5.5 and 5.6.

Status: built in PR 587.

## What

1. Add `@agentclientprotocol/sdk` to the root `package.json`, pinned. Read its API through Context7 or its source before you use it. Write the reason in the pull request.
2. `runner/drivers/acp/driver.ts`: the `Driver` for one ACP agent, given its command, arguments and environment. One process for each thread, in a process group of its own. It ends 2m after the last turn when the agent says `loadSession`, and 30m after when it does not (spec section 5.3).
3. `initialize` with `protocolVersion: 1` and no `fs` and no `terminal`. `session/new`, or `session/load` with the saved id on a new process when the agent can load. `session/prompt`, `session/cancel`, `session/set_mode` and `session/set_config_option`.
4. The map of ACP to events of spec section 5.4, in `runner/drivers/acp/map.ts`. `plan` writes the `plan` event of issue 02.
5. A permission request becomes one `approval` with the options of the agent, one to one. A stop answers `cancelled`.
6. The stop reasons map to the result as spec section 5.3 says. `steer` rejects, and the session frame gives `can.send.whileBusy: "queue"`.
7. An auth error fails the turn with the auth method text of the agent.
8. A fake ACP agent in `runner/drivers/acp/fake-agent.ts`. The driver passes `driverContract` with `processPerTurn: false` on it.

## Why

One generic ACP driver covers the other agents (decision 0013). The process life values are those of T3 Code (spec section 2.5).

## Acceptance check

- The contract passes on the fake ACP agent.
- One real turn with Gemini CLI (`gemini --acp`) answers a message and ends with one `result`. If Gemini CLI is not installed on this Mac, say so in the pull request and run the turn with another ACP agent that is.
- A second turn of the same thread reuses the process.
- `bun preflight` passes.

## Changes to the plan

- Gemini CLI is not installed on the Mac of the check, so the real turns ran with OpenCode 1.18.32 (`opencode acp`) and its free model `opencode/mimo-v2.6-flash-free`.
- Until issue 11, a hand run names its agents with the environment variable `TILLER_RUNNER_ACP_AGENTS`, a JSON file of provider ids (`runner/drivers/acp/agents.ts`). A thread whose provider is one of the ids runs that agent.
- Item 3: the driver uses the `configOptions` of category `mode` and `model` when the agent sends them, and the `modes` only when it does not, as the ACP docs ask of a client. OpenCode sends only `configOptions`. The mode and model lists start with a "Default" entry. It undoes only a value that the driver set, and keeps a value that the agent switched to by itself.
- `current_mode_update` and `config_option_update` do not write `thread.update`. The driver sink has no call for it, and the thread host belongs to another task now. The driver only keeps the value, so the next turn sets the mode again when it differs.
- The cost comes from `usage_update` (in USD only), which is stable ACP v1. The tokens come from the `usage` of the prompt answer, which is not in the stable v1 schema, so the driver reads it raw.
- `plan_update` maps to the `plan` event, as `plan` does. A plan in markdown becomes the note of the event.
- The driver sends `protocolVersion: 1` and fails the start when the agent answers with another version.
- A start failure and an exit during a turn show the last 4 KB of the stderr of the agent. The driver never logs it, and it removes each value of the agent's own env and of each runner key whose name names a secret (a key, token, secret, password, credential, auth or cookie) before the text goes into the thread.
- Approve picks only an allow-once option. When the agent offers none, the driver answers `cancelled` and logs one line: the card shows only Approve and Deny, so Approve never makes a permanent rule.
- `session/new` and `session/load` send `mcpServers: []` until issue 12.
- The real run found that OpenCode starts a tool call with no input, and gives the input and the path in a later `tool_call_update`. The driver now waits for the input (or for the call to run, or for a permission request) before it writes `tool.input`. Test 3 guards it.
- A tool call content that changes, and does not only grow, replaces the live output. A short content is whole (a progress bar wrote its line again), so it goes out with `replace` and shows no cut mark. OpenCode 1.18.32 keeps the last 30,000 characters of an output with `...` in front, so its content moves with each update: it goes out with `cut`. `runner/drivers/live-output.ts` limits both. Test 5 guards it.

## Tests

1. "a stop leaves an ACP prompt running"
2. "an ACP agent that cannot load a session loses its context between two turns"
3. "an ACP tool call whose input comes in a later update shows no path"
4. "Approve on an ACP agent with only allow-always makes a permanent rule"
5. "an ACP output that changes goes on live, and only a moving end is a cut"

## Dependencies

Issues 01, 02 and 06 (the contract option).
