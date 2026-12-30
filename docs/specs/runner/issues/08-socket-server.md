# The server on the Unix socket

Status: built in PR 454.

The server still lacks `tail=`, history pages, seen marks and a `snapshot` for readers that join mid-step.

Wave 4. Spec: [the runner](../spec.md), sections 5.2 and 5.7. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.4, 5.5, 5.8, 5.10 and 5.11.

## Facts

| Fact | Where |
|---|---|
| `Bun.serve` listens on a Unix socket when it gets the `unix` option with a path. `fetch` sends a request over a socket when it gets the `unix` option | Bun docs, `docs/runtime/http/server.mdx` ("Unix domain sockets") and `docs/runtime/networking/fetch.mdx`, read through context7 on 2026-12-20 |
| `Bun.serve` closes a connection that sends no bytes for `idleTimeout` seconds (default 10). This holds for a quiet SSE stream too | Bun docs, `docs/guides/http/sse.mdx` and `docs/runtime/http/server.mdx` (`idleTimeout`), read through context7 on 2026-12-20 |
| On a `unix` server, `server.timeout(req, n)` has no effect. A quiet stream closed after about 12s with the default and with `server.timeout(req, 0)`, and after about 4s with `idleTimeout: 2`. `idleTimeout: 0` on the server kept it open past 14s. Over TCP, the per-request call works | Measured on 2026-12-20 with Bun 1.4.3 and 1.4.5 on macOS 26.6 (PR 446 review, and again for this file) |
| `fetch` with `unix` follows a redirect to another origin over TCP, not over the socket | Bun docs, `docs/runtime/networking/fetch.mdx`, read through context7 on 2026-12-20 |
| `Bun.serve` creates the socket file with mode `0755` | Measured on 2026-12-20 with Bun 1.4.3 and 1.4.5 on macOS 26.6: `stat` of the socket after `Bun.serve({ unix })` |
| A socket file stays on disk after a `kill -9` of its server. The next `Bun.serve` on that path fails with `EADDRINUSE` | Measured on 2026-12-20 with Bun 1.4.3 and 1.4.5 on macOS 26.6 |
| macOS gives a socket path at most 104 bytes (`sun_path[104]`). `Bun.serve` binds a path of 104 bytes or more when its file name is short, whatever the folder: a 157-byte path with a 6-byte name bound, and Bun's own `fetch` with `unix` reached it. A file name of 103 bytes failed with `ENAMETOOLONG`. curl and Node 26 refused the 157-byte path: `curl --unix-socket` with "Unix socket path too long", and `http.get` with `socketPath` with `EINVAL`. curl refused each path of 104 bytes or more | `sys/un.h` of the macOS SDK, line 79. Measured on 2026-12-20 with Bun 1.4.3 and 1.4.5, Node 26.8 and the curl of macOS 26.6 (PR 446 re-check, and again for this file) |
| `server.stop()` waits for each open stream to end. On a `unix` server with `idleTimeout: 0` and one open SSE stream, `server.stop()` was still pending after 5s. `server.stop(true)` closed the stream and resolved at once | Measured on 2026-12-20 with Bun 1.4.3 on macOS 26.6 (PR 446 re-check 2, and again for this file) |
| `server.stop(true)` also resets a request that a handler still serves. A handler took 1s, and `server.stop(true)` ran after 100 ms: `stop` resolved at 102 ms, and the client `fetch` failed with `ECONNRESET` at 103 ms. The handler still ran to its end at about 1s, but no client got its answer | Measured on 2026-12-20 with Bun 1.4.3 on macOS 26.6 (PR 446 re-check 3, and again for this file) |
| The runner core gives `ready`, `command`, `state`, `follow` and `stop`. It has no list of threads | `runner/core/core.ts` (PR 442) |
| `follow` gives the frames `reset`, `entry` with its cursor, `state`, `delta` and `gone`. It gives no `snapshot` | `runner/thread/follow.ts` (PR 442) |
| `chat/protocol` has the schema of `GET /v1/info` (`sourceInfoSchema`) and `PROTOCOL_VERSION`. It has `threadSummarySchema` for a thread summary, and `readRequestVersion` for the `Protocol-Version` header of a request | `chat/protocol/thread.ts`, `chat/protocol/version.ts` |

## What

1. A module in `runner/server/` that serves the runner core on a Unix socket. Its folder and the core come from arguments, so a test gives a temporary folder and a core with the fake driver.
2. The socket and its folder (spec section 5.7). The steps at start, in this order:
   - The core opens the store first. The store lock proves that no other runner uses the folder (issue 06, "The store lock").
   - The socket is `runner.sock` in the data folder of the runner (spec sections 5.2 and 5.7). See the picks.
   - The data folder belongs to the user who runs the runner, with mode `0700`. A folder of another owner stops the start with an error. A wider mode is set to `0700` with `chmod`.
   - A path of 104 bytes or more stops the start with an error that names the path. Bun may bind such a path, and Bun's own `fetch` reaches it, but the app's client (Node, in the main process of Electron) cannot reach it (section "Facts").
   - A socket file that is left from before is removed. The store lock proves that no runner serves it. Any other kind of file at that path (a regular file, a link, a folder) stops the start with an error, and the runner removes nothing.
   - `Bun.serve` with `unix` and `idleTimeout: 0`, then `chmod` of the socket to `0600`, before the server answers its first request. The folder mode guards the short window between the bind and the `chmod`.
   - `idleTimeout: 0` turns the idle timer off for the whole server. A per-request `server.timeout(req, 0)` does nothing on a Unix socket (section "Facts"), and a stream that closes reads as "the runner is down" in issue 07. Only the owner's own processes reach the socket, so the timer guards nothing. A comment line every few seconds would also hold the stream, but it costs a timer for each stream.
3. The paths of protocol section 5.11 that a runner serves:
   - `GET /v1/info`: `kind` is `runner`, with the id and the name of the runner (the owner's answer 1) and the versions from `PROTOCOL_VERSION`. The answer passes `sourceInfoSchema`.
   - `GET /v1/threads/:thread/events`: an SSE stream from `follow` of the core. The cursor comes from `after=` or from the `Last-Event-ID` header. The frames are the session frames of protocol section 5.4: `clock` first, `session` for each state, `event` with `id:` for each entry, `live` after the replay, `reset`, and the deltas. On `gone` of the follow, the server ends the stream with no frame. A reader that leaves closes the `follow`, through the `signal` of the request.
     - `snapshot` is a gap here. Protocol section 5.4 gives it to a reader that joins in the middle of a turn, but the thread host keeps no state of the open deltas, so `follow` has nothing to put in it. Such a reader gets the deltas from its join on, and the whole entry when the step commits. A later issue adds the open state to the host and the `snapshot` frame, before the hub passes deltas on (protocol section 5.7).
   - `POST /v1/threads/:thread/commands`: the body passes the command schema of `chat/protocol`. A body whose `thread` differs from the path is refused with `400`. The answer is `200` with the receipt of `command` of the core, for each receipt, a refusal too. A stopped thread host (`HostStopped`) answers `503`. Any other throw, such as a write to the store that fails, answers `500`. An unknown thread answers with the refusal of the core.
   - `GET /v1/threads` and `GET /v1/threads/events`: the summaries of protocol section 5.8. The core gets a list of its threads for them. Each summary passes `threadSummarySchema` (the owner's answer 2).
4. The version check of protocol section 5.10. A request with a version that the runner does not speak gets an error that says "update the app" or "update the server", the words of protocol section 5.10, so the hub uses the same text. `readRequestVersion` reads the `Protocol-Version` header (the owner's answer 3).
5. A start file `runner/main.ts`. It reads the data folder (spec section 5.2, or `TILLER_RUNNER_DATA` for tests), starts the core, and serves the socket. The core gets the Claude driver. When `TILLER_RUNNER_FAKE_SCRIPT` names a JSON file, the core gets the fake driver (`runner/drivers/fake.ts`) with that script instead. The file holds `{ "start": FakeTurn, "resume": FakeTurn }`. The script function of `makeFakeDriver` returns the turn whose key is the `kind` of its request, the same turn for each start, so a JSON file can hold it. `main.ts` checks the file with a schema at start and stops with an error on a wrong shape. This keeps the fake driver as it is, so a test can run the built binary under `launchd` (issue 07, acceptance check) with no agent and no account. `bun runner/main.ts` runs a runner by hand. Issue 07 adds the stop, the build of the binary and the launch agent.

## Why

The app on the same Mac reads and steers threads through this server (decision 0007, item 3). The owner picked a Unix socket of mode `0600` (spec question 7.2): the file mode is the check of the owner, and no web page can reach a socket. The runner core of issue 06 has no socket, so this issue is where the owner check holds.

## Acceptance check

- A test starts the server on a temporary folder with the fake driver. It sends `thread.create` and `message.send` with `fetch` and `unix`, and reads the stream of the thread to its `result`.
- The same test reads the stream again with the cursor of its third entry. It gets the entries after that cursor, with no gap and no entry twice.
- `stat` of the socket gives mode `0600`, and `stat` of its folder gives `0700`, before the first answer.
- A runner killed with `kill -9` starts again on the same folder.
- `bun preflight` passes.

## Tests

1. "a socket left by a crash stops the next start"
2. "a regular file at the socket path is deleted at start"
3. "the socket is open to other users of the Mac" (the test checks the modes with `stat`. CI has one user, so it cannot connect as another)
4. "a socket path of 104 bytes starts a runner that the app cannot reach"
5. "a quiet stream closes after about 10s" (the test holds a quiet stream over the socket for 14s of real time, with a test timeout over 14s, so a builder does not cut the wait under the default close at about 12s. Bun's idle timer takes no fake clock. It is the only real proof that `idleTimeout: 0` holds, so it stays in `bun preflight`)
6. "a reader that comes back with Last-Event-ID misses an entry or gets one twice"
7. "a command whose path names another thread runs on the thread of its body"
8. "a reader that leaves keeps its follow open"

## Dependencies

Issue 06 (the runner core), and the protocol change that adds `threadSummarySchema` and `readRequestVersion` to `chat/protocol`. Issue 07 needs the list paths of item 3.

## What it does not do

- `GET /v1/threads/:thread/history` and `tail=`: protocol issue 07 (sections 5.13 and 5.14).
- `PUT /v1/threads/:thread/seen`: protocol issue 09 (section 5.16).
- `POST /v1/attachments` and `GET /v1/attachments/:id`: [issue 09](09-attachment-store.md).
- The pass of requests from the renderer of Electron to the socket. The main process of the shell does it (decision 0010). The desktop shell spec owns it, and it decides which paths it passes on.
- The sign-in of a request. On the socket, the file mode is the check. The sign-in spec covers the hub.
- The launch agent, the stop on `SIGTERM` and the binary: issue 07.

## Picks

These are cheap to undo, so the builder builds them as written.

1. **Where the socket lives.** `runner.sock` in the data folder of the runner, and the data folder gets mode `0700`. Spec section 5.7 already puts the socket in that folder, in a folder of mode `0700`, so only the file name was left. The store file is then also closed to other users, which costs nothing.

## The owner's answers

The owner answered the three open questions of this issue, so the builder builds them as written.

1. **The id and the name of the runner.** The owner's answer, 2026-12-20: a UUID that the runner makes at its first start, kept in a new table `runner` of the store, as step 2 of its schema (spec section 5.2). The name is the computer name of the Mac (`scutil --get ComputerName`), read at each start. A change of the id after a pairing breaks the pairing. An owner who deletes `store.db` to start fresh also gets a new id, so the pairing breaks then too.
2. **The schema of a thread summary.** The owner's answer, 2026-12-20: `threadSummarySchema` in `chat/protocol`, with the fields of protocol section 5.8, in a protocol change of its own before the two list paths (protocol section 6, item 7). A field is additive (protocol rule 7). A wrong field is not.
3. **How an app sends its version.** The owner's answer, 2026-12-20: a header `Protocol-Version: <n>` (protocol section 5.10 and section 6, item 8). The SSE stream and a `fetch` both take a header, and `EventSource` does not need it here (no browser reaches the socket). A request with no header counts as version 1. `readRequestVersion` and `PROTOCOL_VERSION_HEADER` in `chat/protocol/version.ts` read it, so the hub reads the same header with the same words.

## Built

Built on 2026-12-20. Each item of "What" is in `runner/server/server.ts`, `runner/core/list.ts` and `runner/main.ts`, and the eight tests, the acceptance check and a test of the list paths are in `runner/server/server.test.ts`.

- [x] Item 1: `startServer({ folder, core, name })` serves a core on `runner.sock` in its folder.
- [x] Item 2: the start steps in their order. `main.ts` makes the data folder with mode `0700` and sets `0700` on a wider folder that exists, before the core opens the store. A socket path of 104 bytes or more stops the start.
- [x] Item 3: `GET /v1/info`, `GET /v1/threads/:thread/events`, `POST /v1/threads/:thread/commands`, `GET /v1/threads` and `GET /v1/threads/events`. `follow` gives a `live` frame after the replay. The thread host gives the facts of its summary (`facts()`), and the core keeps the list (`threads()`, `followThreads()`).
- [x] Item 4: each path but `GET /v1/info` reads `Protocol-Version` with `readRequestVersion`. `GET /v1/info` takes any version, because the app reads the versions there.
- [x] Item 5: `runner/main.ts`, with `TILLER_RUNNER_DATA` and `TILLER_RUNNER_FAKE_SCRIPT`.

The shapes that this issue picked are now in the protocol spec:

- The entry frame (protocol 5.4): `event: <event type>`, `id: <cursor>`, and its data is the event with `seq`, `loggedAt` (the `at` of the entry) and `turnId` (the `turn` of the entry).
- `GET /v1/threads` answers `{ threads, next }` (protocol 5.11), the newest last entry first, all in one page, so `next` is null.
- The frames of `GET /v1/threads/events` (protocol 5.8). Its cursor is the id of the start of the runner and a count of changes, kept in memory: a reader after a restart of the runner gets `reset` and the whole list. A delete sends only `thread.gone`, with no `failed` summary before it.
- An error answers `{ code, message }` with the codes of protocol 5.11.

Gaps: `snapshot` (item 3), and the types of Bun 1.4 give `idleTimeout` only to a server on a port, so the server passes it through a cast. Test 5 proves that Bun takes it on a Unix socket.
