# The tools for threads in Codex and ACP

Wave 5. Spec: [more drivers](../spec.md), section 5.11. The server: [tools for threads](../../thread-tools/spec.md).

Status: built in PR 608.

## What

1. The Codex driver passes the MCP server of the tools for threads in the `config` of `thread/start` and `thread/resume`: `mcp_servers.<name>` with its URL and an `Authorization: Bearer <token>` header of the thread.
2. The ACP driver passes the server in `mcpServers` of `session/new` and `session/load`. An agent that takes only stdio gets the stdio bridge of the tools for threads spec.
3. Both drivers get the URL and the token of the thread from the thread host, as the Claude driver does. Neither writes the token to a log or an event.
4. The stdio bridge: the runner binary with the argument `mcp-bridge` (tools for threads spec, section 5.4). It reads the URL and the header from its own environment, and relays each JSON-RPC line of stdin to the server and each answer to stdout. It ends when stdin closes.

All in `runner/drivers/codex/`, `runner/drivers/acp/`, `runner/mcp-bridge/` and the argument parse of `runner/main.ts`.

## Why

A Codex or an ACP thread gets the same tools as a Claude thread. T3 Code passes its server to Codex and to ACP agents the same way (spec section 2.5).

## Acceptance check

- A real Codex thread lists the tools of the thread and calls one.
- An ACP thread on the fake agent gets the server in `session/new`.
- A fake stdio-only ACP agent lists and calls a tool through the bridge.
- No log line and no event holds the token.
- `bun preflight` passes.

## Changes to the plan

- Item 1: each server is one dotted `config` key, `mcp_servers.tiller_thread`, `mcp_servers.tiller_pr` and `mcp_servers.tiller_chat`, as a `-c` override of the Codex CLI. Each has `tool_timeout_sec` 3900 (the 65m of the Claude driver) and `default_tools_approval_mode: "approve"`, as `allowedTools` does for Claude. The tool server refuses a change in the narrowest mode itself. The real Codex check (CLI 0.167.1) listed the tools and called `list`.
- Item 2: the ACP driver passes HTTP servers when `initialize` says `mcpCapabilities.http`, else two stdio entries of the bridge. It does not use SSE. With no bridge command it logs one line and passes no server.
- Item 3: the token comes from the driver factory of `runner/main.ts`, as for the Claude driver, so `runner/thread/host.ts` does not change. The ACP factory issues a token only for a thread of an ACP agent, so it never replaces the token of a thread of another provider.
- Item 3: one sink wrapper in `runner/mcp/redact.ts` takes the token (and the redact of the registry) out of each event, saved data, log line and failure line of both drivers. The ACP stderr tail and its error texts go through it too. Codex starts its app-server with stderr ignored, so Codex has no stderr tail.
- Item 2: rule 3 of the tools for threads spec holds for the hops of the runner (`session/new` over stdin, the `env` of the bridge). The agent decides how it starts its MCP servers. An adapter on the Claude Agent SDK with the default `mcpServersDelivery` of `argv` puts the token on the command line of its Claude Code. The driver cannot control that, so the limit is in section 5.3 of that spec.
- Item 1: each server name has the prefix `tiller_` (`tiller_thread`, `tiller_pr`, `tiller_chat`), and the map takes it off, so a tool call reads as `mcp__thread__start` in the events. Codex merges a `config` entry into the owner's own server of the same name: with an owner stdio server `pr`, Codex 0.167.1 refused `thread/start` ("url is not supported for stdio"). T3 Code names its one server after the product too (`t3-code`).
- Item 3: the sink wrapper of `runner/mcp/redact.ts` holds back the trailing run of token characters of each live text and puts it in front of the next delta, so a token in two deltas does not reach a client. A stored event of the step, an approval, a question and the end of the turn send the tail first. The Claude driver uses the same wrapper.
- Item 3: only the first part of a `tool.output` with `cut` or `replace` replaces the output. Its held tail goes out later without the flag, so it adds to that part.
- Item 3: a held tail can go out before the rest of its text comes: the last content of an ACP call goes out only in its result, and an approval or a gap in a command delta sends the tail first. So a tail that goes out alone has its longest end that is a piece of the token (6 characters or more) marked, and the start of the next text of that stream has its piece marked. The sink knows only the hash of the token of another thread, so it cannot mark a piece of one.
- Item 1: an owner's own Codex server named `thread`, `pr` or `chat` keeps its name, so its tools read as `mcp__thread__…` in the events, the same as the runner's tools. The client can then show a `start` or `wait` call of that server as a child-thread card, and an `open` call of a `pr` server that ends well shows as a pull request card, and a pull request URL in its output can show as the pull request of the chat. The owner installed that server, so the risk is low, and the map does not rename it.
- Item 4: the bridge relays with the stdio server transport and the Streamable HTTP client transport of the MCP SDK. A request that does not reach the tool server gets a JSON-RPC error with the first line of the failure.
- Test 2 checks that the token does not show, so its name says that: "no event or failure line of a … thread holds its bearer token", once for Codex and once for ACP (after an exit, after an error reply, and with the stderr tail cut inside the token). No log line of either driver holds agent text, so the name leaves log lines out.

## Tests

1. "a Codex thread acts as another thread with the token of that thread"
2. "no event or failure line of a Codex thread holds its bearer token", and the ACP one "… of an ACP thread holds its bearer token, after %s"
3. "an ACP agent that takes %s gets no thread tools" (http and stdio, the stdio one through the bridge)
4. "a Codex thread starts with its tools when the owner's Codex has servers named thread, pr and chat"
5. "a token in two live deltas of %s never reaches a client", in `runner/mcp/redact.test.ts`
6. "the held tail of a cut tool output adds to it", in `runner/mcp/redact.test.ts`
7. "a token prefix in one ACP update and the whole token in a changed update reaches no client", in `runner/drivers/acp/driver.test.ts`
8. "a token cut by a gap in a command reaches no client in either part", in `runner/mcp/redact.test.ts`

## Dependencies

Issues 06 and 09, and [issue 02 of the tools for threads spec](../../thread-tools/issues/02-tool-server.md), which builds the HTTP MCP server and the thread token.
