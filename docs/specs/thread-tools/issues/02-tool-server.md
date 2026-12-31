# The tool server and the thread token

Status: built in PR 507.

Wave 1. Spec: [tools for threads](../spec.md), sections 5.1 to 5.4, rules 2 and 3, and section 6, items 11 to 14.

## What

1. `runner/tools/`: the type of a tool (a zod input, a description, a handler that takes the context of the calling thread, and a mark for a tool that changes something). The tools `thread.read` and `thread.list` (spec section 5.5 and 5.10). `thread.read` cuts its text at 30,000 characters and gives a cursor.
2. `runner/mcp/registry.ts`: the token registry. `issue(thread)` makes 32 random bytes in base64url and keeps only the SHA-256 hash. `resolve(token)` gives the thread, or nothing. `revoke(thread)` and `revokeAll()`. A token resolves only while its thread has a turn that runs (the live-turn gate).
3. `runner/mcp/server.ts`: one `Bun.serve` on `127.0.0.1`, port 0, with `idleTimeout: 0`. Two paths, `/mcp/thread` and `/mcp/pr`, each a `WebStandardStreamableHTTPServerTransport` with no session id and JSON answers. The checks in this order: an `Origin` header gives 403, a wrong `Host` gives 403, no token or an unknown token gives 401, a thread with no live turn gives 401. In `plan` mode, a tool with the change mark returns an error result.
4. `runner/main.ts` starts the server before the thread hosts and stops it at shutdown. The driver factory asks for a token when it makes a driver. The core revokes it on delete or failed creation.
5. The Claude driver: `queryOptions` adds `mcpServers` (both paths, the `Authorization` header, `timeout: 3_900_000`), `mcpServersDelivery: "initialize"` and `allowedTools: ["mcp__thread__*", "mcp__pr__*"]`. The driver gets the base URL and the token through the turn it runs, not from a global.
6. The `pr` path serves an empty tool list until issue 05.
7. The runner never logs the `mcpServers` option or a token. The session store holds neither.

## Why

Every tool of this spec runs through this server. The owner picked an HTTP MCP server with a token for each thread (spec section 7.1), as T3 Code does. The token must stay off the command line and out of the shell of the agent (rule 3), and a browser page on the Mac must not reach the server.

## Acceptance check

- A real Haiku turn calls `thread.list` and gets the threads of the runner. The tool step shows as `thread.list` in the screens. Record the run under `tests/fixtures/` for a replay.
- `ps -o args` of the Claude Code process of a turn holds no token.
- A request with `Origin: http://example.com` gets 403. A request with the token after the turn ended gets 401.
- `bun preflight` passes.

## Tests

1. "the token of a thread is on the command line of Claude Code"
2. "a call with a token after its turn ends still acts as the thread"
3. "a request from a browser page reaches a tool"
4. "a token of a deleted thread still resolves"
5. "a thread in plan mode can call a tool that changes something"
6. "the thread token shows in the runner log"

## Files

New: `runner/mcp/`, `runner/tools/`. Changed: `runner/main.ts`, `runner/drivers/claude/driver.ts`, `runner/core/core.ts` (the live turn, mode and token cleanup).

## Dependencies

None for the server. The `thread.read` result names `pullRequests` only after issue 01. Leave them out until it lands.

## What the build changed

- The live-turn gate is in the tool server, not in the registry. The registry is a plain map of token hashes. The server resolves the token, then asks the core for the caller (`caller(thread)` of `runner/core/core.ts`), which is null when the thread has no turn that runs or its host stopped.
- The token comes when the driver factory of `runner/main.ts` makes the driver of a thread, not when a turn starts. The thread host is not changed. Between turns the gate keeps the token inert. A new driver (a new host after a failed step, or a new runner process) gets a new token, and the old one stops.
- The core revokes the token on an accepted `thread.delete`, through the new `onDeleted` option of `startRunner`.
- The mode rule reads the rank of each mode of the driver (`DriverModes.ranks`, 0 for the narrowest), and refuses a changing tool at rank 0. The Claude order is plan, dontAsk, default, acceptEdits, auto, bypassPermissions (an owner pick of the build). A mode with no rank, the empty mode too, counts as the widest. The rank stays in the runner: the choices on the wire have `{ value, label }`, and a mode of Claude or Codex also has a `line` that says what it does.
- No `always_ask` entry for `pr.merge`: its own handler is the one merge gate (an owner pick of the build).
- The `thread` path gives an `instructions` text that names only `list` and `read`.
- The recording `tests/fixtures/sdk/thread-list.jsonl` comes from the new `thread-list` scenario of `scripts/record-sdk.ts`. The scrubber now replaces a thread token and the port of a tool server URL, and reports both as leaks.
- The long silent call: a real Haiku turn held one tool call for 330s with no byte, and Claude Code did not cut it (spec section 5.2). The JSON answer stays, with no keep-alive.
