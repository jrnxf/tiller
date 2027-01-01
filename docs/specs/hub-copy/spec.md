# Spec: the hub copy and the mailbox

Status: approved. The owner decided the five choices of section 6.1 on 2026-12-21. Section 6.2 holds the reversible choices of this spec. Built, with two parts open (checked against the merged pull requests on 2026-12-27):

- [Issue 22](issues/22-taken-back-tombstone.md): the `session` frame does not name the commands that a device took back.
- Section 5.11: no push for a cut turn that waits, a limit stop, or a failed check that no agent fixes.

23 issue files are in `issues/`.
Date: 2026-12-21.

This is one of the eight specs of decision [0014](../../decisions/0014-thread-system-plan.md), item 1. The layout is in [the issue tracker note](../../agents/issue-tracker.md). It builds on the [sign-in spec](../sign-in/spec.md) and uses its credentials as they are.

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says that the runner owns its threads, and that the hub keeps a copy and a mailbox. The protocol spec gives the frames and the pure rules of the copy and the mailbox (its sections 5.6 and 5.7). It leaves the rest to this spec: the transport of the line, the reconnect, an older runner on a newer hub, the copy in Postgres, the routes that serve it, the expiry of the mailbox, push, and the data of the phone screens and of Machines.

The build of this spec adds the hub side in `platform/`, the line client in `runner/`, and a new source in `chat/client/threads/`. It asks the protocol spec for four small additions (section 5.13).

The spec is a success when all of these are true:

1. A Mac thread shows on the phone through the hub. A new entry reaches the phone within 2s while the line is open.
2. The Mac sleeps. The phone still reads each thread of the Mac up to its last copied entry.
3. A message from the phone to a Mac that sleeps waits in the mailbox. The phone shows it as waiting and can take it back. The Mac takes it when it wakes, in order, once.
4. A dropped line, a restart of the hub and a sleep of the Mac lose no entry and repeat no command.
5. The phone gets a push when a thread needs the owner.

## 2. Facts

### 2.1 The protocol and the runner

| Fact | Where |
|---|---|
| The frames of the line are zod schemas: `hello`, `welcome`, `index`, `want`, `entries`, `ack`, `state`, `watch`, `delta`, `snapshot`, `command`, `receipt`, `gone`, `ping`, `pong`. Each object is loose, so a side keeps a field that it does not know. "These schemas hold over any transport: a WebSocket or HTTP" | `chat/protocol/line.ts` (206 lines) |
| A batch holds at most 500 entries and 1,000,000 bytes (`MAX_BATCH_ENTRIES`, `MAX_BATCH_BYTES`) | `chat/protocol/line.ts` |
| The rules of the copy are pure functions: `followIndex`, `followEntries`, `nextBatch`. A contract test copies a log with a drop in the middle and uses no socket | `chat/protocol/copy.ts` (244 lines), `chat/protocol/copy.contract.test.ts` (417 lines) |
| The mailbox is a pure function `moveMailbox` with five states: `waiting`, `sent`, `accepted`, `refused`, `taken_back`. Only `waiting`, `sent` and `refused` stay in the list. A `drop` puts each sent command with no receipt back to `waiting`, in its place | `chat/protocol/mailbox.ts` (268 lines) |
| The answer to `POST /v1/threads/:thread/commands` is a receipt, or `{ command, state: "waiting" }` "because the line of the runner is closed" | `chat/protocol/mailbox.ts` (`commandAnswerSchema`) |
| `hello` holds one version, the runner id and its name. `welcome` holds one version and the hub id (`hub`) | `chat/protocol/line.ts` |
| The `owner` of a thread on the hub holds `runner`, `name`, `open` and `heardAt`. The delivery line reads `name` ("Waiting for Studio Mac"), and says "the Mac" when the hub gives none | `chat/protocol/thread.ts` (`threadOwnerSchema`), [thread screens spec](../thread-screens/spec.md) section 5.10 |
| A command and a `user.message` name no device. So "From your phone" waits on a gap | Thread screens spec section 5.10 |
| The runner has no hub code yet. Its thread host says "the line to the hub" will call it | `runner/thread/host.ts`, line 2 |
| The client knows three source kinds: `runner`, `hub` and `host`. The hub kind "sends nothing yet" | `chat/client/threads/sources.ts` |
| The fields that a summary lacks are optional "gap" fields: `seenSeq`, `latestEvent`, `stateSince`, `lastResult`, `lastCardAnswer`, `limit`, `pullRequests`, `uncommitted`, `toPush`, `snoozedUntil` | `chat/client/threads/gaps.ts` |
| The browser build reads host threads from `/api/threads/sidebar` and `/api/threads` and maps them to summaries. "The spec of the hub copy replaces this source with `/v1/threads` of the hub" | `chat/client/threads/host.ts` |
| The core keeps at most 5 thread streams for each source, because a browser opens 6 connections to one origin over HTTP/1.1 | `chat/client/threads/tails.ts` (`TAIL_CAP`) |

### 2.2 The host of today

| Fact | Where |
|---|---|
| The service runs `Bun.serve` with `idleTimeout: 60` and no WebSocket handler (`Bun.Server<undefined>`) | `platform/http/server.ts` |
| A host run keeps its events as one row each: `run_events (run_id, seq, type, event json, created_at)`, primary key `(run_id, seq)` | `platform/db/schema.ts` |
| An upload is a row in `attachments` with its `sha256`. The bytes are files in the data folder. The backup of the data folder holds them | `platform/db/attachments.ts`, `docs/host.md` |
| Web Push rows are keyed by their endpoint. The service signs with its VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). A payload holds at most 3,993 bytes of plain text | `platform/db/push.ts`, `platform/config.ts`, `platform/notify/web-push.ts` (`maxPayloadBytes`) |
| The notifier pushes for host runs: an approval, a budget hold, a passed run, a failed run. It sends one push for each fact | `platform/notify/notifier.ts` |
| The pull requests of host runs live in `pull_request_states`, read again from GitHub when a state is old | `platform/db/pull-states.ts` |
| "A reverse proxy on the host can end TLS" for `PUBLIC_ORIGIN` | `docs/host.md`, "What the host must provide" |

### 2.3 The sign-in spec

| Fact | Where |
|---|---|
| A runner holds `agr_…` in `hub.json` and sends `Authorization: Bearer agr_…` "on the request that opens the line: an HTTP request, or the upgrade of a WebSocket" | Sign-in spec section 5.8 |
| A runner credential reaches only the line path, the two file paths (`/v1/runner/files/:sha256`) and `DELETE /v1/runners/current` | Sign-in spec section 5.10 |
| The hub checks that the runner id of `hello` is the id of the credential (`runner_mismatch`). The runner checks the hub id in `welcome` (`hub_mismatch`) | Sign-in spec section 5.8 |
| A 401 on the line stops the tries. The runner reports `refused` | Sign-in spec section 5.8 |
| A removal closes each stream and the line of the credential within 1s | Sign-in spec section 5.10 |
| `push_subscriptions` gets `device_id`. The hub knows the device of each request by its credential | Sign-in spec sections 5.10 and 10 |
| The Mac app reaches the hub through its main process at `app://app/hub/`. A Node agent has no limit of 6 connections | Sign-in spec section 5.7 |

### 2.4 Libraries

Read through Context7 on 2026-12-21 (`/oven-sh/bun`, `docs/runtime/http/websockets.mdx`).

| Fact | Source |
|---|---|
| `Bun.serve` takes a `websocket` handler. `server.upgrade(request, { headers, data })` upgrades a request and attaches data | Bun docs |
| `idleTimeout` closes an idle WebSocket. Default 120s, range 0 to 960. "Bun pings the client shortly before the timeout, and the client's pong keeps an idle connection open" | Bun docs |
| `maxPayloadLength`: default 16 MB. Bun closes the connection with code 1009 above it | Bun docs |
| `backpressureLimit`: default 16 MB. `send` returns -1 under backpressure, 0 when dropped, else the bytes sent. `drain` runs after -1 | Bun docs |
| The client `new WebSocket(url, { headers })` sends custom headers on the upgrade, such as `Authorization`. It has `ping()`, `pong()` and `terminate()`, and `ping` and `pong` events. "This is a Bun-specific extension and does not work in browsers" | Bun docs |

### 2.5 Comparable products

The build 3 plan research opened the first sources on 2026-12-21. A second review the same day read the sources of the ten products in the table below, for the five choices of section 6.1. It corrected four claims of the first draft: Happy no longer sends its log on the socket, Happy keeps the sender of each message, Happy keeps attachment bytes on its server, and three products queue a message for a machine that is off.

| Product | The line to its server | Storage of the log | A message for a machine that is off | Source |
|---|---|---|---|---|
| Codex | The host opens one WebSocket out, with a sequence number, an ack and a cursor for each stream | A `rollout-*.jsonl` file for each session, on the machine | No public source found | [websocket.rs](https://github.com/openai/codex/blob/main/codex-rs/app-server-transport/src/transport/remote_control/websocket.rs), [recorder.rs](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/recorder.rs) |
| Paseo | "Opens and maintains a direct outbound WebSocket to the Hub" | SQLite `timeline_*` rows. "An earlier file store rewrote the whole transcript on every update" | Keeps the `author` of a person's message in its queue rows | [hub.md](https://github.com/getpaseo/paseo/blob/main/docs/hub.md), [data-model.md](https://github.com/getpaseo/paseo/blob/main/docs/data-model.md) |
| Happy | It moved its messages from Socket.IO to HTTP batches and a `seq` cursor. The socket stays for the wake signal and live events | Postgres `SessionMessage`: `sessionId`, `seq`, `content Json` | The server stores the message in the session log. The CLI reads from its last `seq` when it is back. No expiry found | [reliable-http-messages-api.md](https://github.com/slopus/happy/blob/main/docs/plans/reliable-http-messages-api.md), [schema.prisma](https://github.com/slopus/happy/blob/main/packages/happy-server/prisma/schema.prisma), [cli-v3-messages-api.md](https://github.com/slopus/happy/blob/main/docs/plans/cli-v3-messages-api.md) |
| T3 Code | "Over HTTP and WebSocket", from the client to the machine. Reconnect: "jittered, capped exponential backoff that resets only after a connection stays up" | SQLite `orchestration_events`, one row for each event | A durable outbox on the phone, with retries. No expiry found | [05_remote.md](https://github.com/pingdotgg/t3code/blob/main/docs/internals/05_remote.md), [09_connection-runtime.md](https://github.com/pingdotgg/t3code/blob/main/docs/internals/09_connection-runtime.md), [thread-outbox-model.ts](https://github.com/pingdotgg/t3code/blob/main/apps/mobile/src/state/thread-outbox-model.ts) |
| Superset | Not found | Not found | `agent_commands` in cloud Postgres, with `target_device_id` and `timeout_at`. These are tool commands that a caller waits for, not chat messages | [schema.ts](https://github.com/superset-sh/superset/blob/main/packages/db/src/schema/schema.ts) |
| Vibe Kanban | A WebSocket to its relay, with yamux streams inside | JSON lines as text in a database row, on the machine | Not found | [client.rs](https://github.com/BloopAI/vibe-kanban/blob/main/crates/relay-tunnel-core/src/client.rs) |
| Orca | A WebSocket RPC server for the phone | Not found | "Reopen desktop if the host goes offline" | [mobile README](https://github.com/stablyai/orca/blob/main/mobile/README.md), [mobile.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/mobile.mdx) |
| Zed | A WebSocket at `/rpc` (collab) | SQLite `threads` with the log as one `data BLOB`, on the machine | Not found | [rpc.rs](https://github.com/zed-industries/zed/blob/main/crates/collab/src/rpc.rs), [db.rs](https://github.com/zed-industries/zed/blob/main/crates/agent/src/db.rs) |
| Claude Code Remote Control | "Polls for work", then a streaming connection whose protocol is not named | Not found | Server mode "gives up after roughly 10 minutes" of no network | [Remote Control docs](https://code.claude.com/docs/en/remote-control) |
| OpenCode | An HTTP API with an event stream, to a local server | Not found | Not found | [server docs](https://opencode.ai/docs/server/) (plan research, not reopened) |

The line: 6 of the 10 products in the table use a WebSocket. Superset names no line. Conductor and Emdash have no row, because no public source was found for them.
The mailbox: three products queue a message for a machine that is off. Happy queues on the server with no expiry. T3 Code queues on the phone. Superset queues tool commands on the server with a timeout. Claude Code Remote Control and Orca do not queue. The evidence is thin and split.
The sender: Happy writes `sentFrom` in the meta of each message ([messageMeta.ts](https://github.com/slopus/happy/blob/main/packages/happy-wire/src/messageMeta.ts)). Its client writes the kind of client (`"android"` or `"ios"`), not the device.
Files: Happy uploads each attachment to its server ([files.ts](https://github.com/slopus/happy/blob/main/packages/happy-server/sources/storage/files.ts)). T3 Code ([attachmentStore.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/attachmentStore.ts)) and Orca keep the bytes on the machine, and neither has a server copy of the thread. A product with a server copy of the thread keeps the files there too.

## 3. Terms

The terms of the [protocol spec](../thread-protocol/spec.md) section 3 hold. This spec adds:

| Term | Meaning |
|---|---|
| The line | The one WebSocket that a runner opens to the hub (section 6.1.1 picks the transport) |
| A file | The bytes of an attachment, named by their SHA-256 |
| A device | A paired device of the sign-in spec: a browser, the Mac app, the phone. It has an id and a name |
| A watch | An app stream of one thread on the hub. The hub tells the runner when the first one opens and when the last one closes |

## 4. Rules

1. **The rules of the protocol hold.** One writer, the copy never leads, a reader can always continue, a sender can always retry (protocol section 4).
2. **One line for each runner.** A second line of the same runner closes the first.
3. **The copy never blocks a turn.** The runner writes its log first. The line sends later.
4. **The hub stores before it sends.** Each command goes to the mailbox first, in one transaction. Only then does the hub send it down the line.
5. **The owner sees each waiting command.** A command that waits shows its age in the thread and in the list, with "Take back".
6. **A removed runner writes nothing more.** Its copy stays readable until the owner deletes it.

## 5. Design

### 5.1 The parts

```text
 phone, browser ── HTTPS + SSE, cookie ──┐
 Mac app (main process) ── bearer ───────┤      hub (the tiller service)
                                         ├──►  /v1 routes ─ copy ─ Postgres
 Mac runner ── WebSocket, runner bearer ─┘      line ─ mailbox ─ files ─ push
```

- **The line server**, in `platform/hub/line.ts`: the upgrade, the frames, the liveness, the map of open lines.
- **The copy store**, in `platform/db/copy.ts`: the tables of section 5.5, with Drizzle.
- **The copy routes**, in `platform/http/routes/threads.ts`: the paths of protocol section 5.11, served from the copy.
- **The mailbox store**, in `platform/db/mailbox.ts`: the rows, moved by `moveMailbox` of `chat/protocol/mailbox.ts`.
- **The push rule**, in `platform/notify/thread-push.ts`.
- **The line client**, in `runner/hub/`: the connect, the reconnect, the batches, the commands.
- **The hub source**, in `chat/client/threads/`: the `hub` kind that sends requests at last.

### 5.2 The line

`GET /v1/runner/line` with `Upgrade: websocket` and `Authorization: Bearer agr_…` (sign-in spec section 5.8).

- The hub checks the credential before the upgrade. A bad one gets a 401 and no upgrade.
- Each frame is one text message of JSON. No binary message. One message holds one frame of `chat/protocol/line.ts`.
- The hub sets `maxPayloadLength` to 4 MB. A batch is at most 1 MB, and a `state` or a `snapshot` fits in the rest. A larger message closes the line with 1009 (Bun). The entry limit of 64 KiB (protocol section 5.15) does not change it.
- The runner sends `hello` first. The hub answers `welcome` or closes the line. Each other frame before `welcome` closes the line with 4400.
- Each frame of the hub other than `ping` or `pong` before `welcome` makes the runner close the line with 4400.
- The hub keeps the line of each runner in a map by runner id. A new line of the same runner closes the old one with 4409 (rule 2).
- The hub reads frames of one line in order, one at a time. Each frame that changes the store is one transaction.
- Under backpressure (`send` gives -1), the hub sends no more `command` frames until `drain`. `entries` frames need no such rule: the runner sends a batch only after a `want` or an `ack` (protocol section 5.7).
- The runner keeps at most 24 frames that the hub may not have read yet, under the 32 of the 1013 close. It sends a `ping` after each 8 frames. The hub reads in order and answers each `ping` with a `pong`, so a `pong` counts each frame before its `ping` as read. Live frames, receipts and pings go before the frames of the copy. A new line sends a `state` only when it differs from the last one that the hub read on this pairing, or after a `want` from 0.

The close codes. RFC 6455 keeps 4000 to 4999 for an application:

| Code | Reason | The runner then |
|---|---|---|
| 4400 | `frame_invalid`: a frame fails its schema, or comes before `welcome`. The hub closes with it, and the runner too on a frame of the hub before `welcome` other than `ping` or `pong` | Connects again with the backoff |
| 4401 | `signin_required`: the credential was removed while the line was open | Stops. Reports `refused` (sign-in spec) |
| 4403 | `runner_mismatch` (sign-in spec) | Stops. Reports `refused` |
| 4409 | `replaced`: a newer line of the same runner opened | Does not connect again from this line |
| 4426 | `version_runner`: the hub does not speak the version of the runner | Stops. Reports "Update the runner" |
| 4408 | `hello_timeout`: no `welcome` 10s after the open, so one credential cannot hold many sockets with no `hello` | Connects again with the backoff |
| 1001 | The hub stops for a restart | Connects again with the backoff |
| 1013 | `busy`: more than 32 frames wait to be read ("Try Again Later" of the IANA close code registry) | Connects again with the backoff |

### 5.3 Liveness and reconnect

The known flaw of a long socket is a socket that died in a sleep and gives no close event (protocol question 7.1). A Mac sleeps. So each side checks the other.

- **The hub** sets `idleTimeout: 60` on the WebSocket. Bun pings before the timeout and closes a line that gives no pong (section 2.4).
- **The runner** sends a `ping` frame each 20s. When no frame came for 45s, it closes the socket with `terminate()` and connects again. A frame before `welcome` does not count, so a line with no `welcome` 45s after the connect is dropped too: a server that is silent, or that sends only `ping` or `pong`.
- **A wake.** The runner runs a timer each 5s. When the wall clock moved 15s more than the timer, the Mac slept. The runner then closes the line and connects at once, with no backoff. So a wake reconnects in about 5s, not 45s.
- **The backoff.** 1s, then double, at most 5s. The jitter is full: each wait is a random time from 0 up to the cap of its step (1s, 2s, 4s, then 5s), so many runners do not connect in step after a restart. The backoff resets at `welcome`, as socket.io does in `onreconnect` ([manager.ts](https://github.com/socketio/socket.io/blob/main/packages/socket.io-client/lib/manager.ts)) and Phoenix in `onConnOpen` ([socket.js](https://github.com/phoenixframework/phoenix/blob/main/assets/js/phoenix/socket.js)). gRPC resets at the SETTINGS frame too ([connection-backoff.md](https://github.com/grpc/grpc/blob/master/doc/connection-backoff.md)). The reset needs a line that stayed open 5s from its `welcome`. So a hub that welcomes each line and closes it at once, with any code, gets the growing wait, not a try each 0.5s. Such a hub gets one try each 2.5s on average, and a single wait can be near 0. A hub that holds each line 5s before it closes it gets at most one try each 5s. A close with 4400 (`frame_invalid`) or 1013 (`busy`) keeps the backoff, even after 5s. The 5s cap follows socket.io (`reconnectionDelayMax`) and Phoenix (`reconnectAfterMs`). Issue 16 has the measures.
- **The log.** The runner logs "The line to the hub <name> is open." at a `welcome`. A close within 5s of a `welcome` starts a run of short lines. The first one logs that the hub closed the line right after it opened. The rest of the run logs nothing. The next line that stays open 5s logs "open" with the count of short lines: at 5s, or at its close if its timer is late. A new pairing ends the run. So a hub that welcomes each line and closes it at once gives two log lines, not one at each try.
- **What stops the tries**: 4401, 4403, 4426, and a 401 on the upgrade. The runner shows the reason in `GET /v1/hub` (sign-in spec section 5.8).
- **After each connect**, the runner sends `hello`, then `index`. The copy rules do the rest (protocol section 5.7). No other state carries across a drop.

No data gives the numbers 20s and 45s. They are constants in one file. The build adds a test with a fake clock for each one.

### 5.4 Versions on the line

Protocol section 5.10 gives one whole number as the version. Two sides of different ages meet on the line:

- `hello` gets an optional field `versions: { min, max }`. A runner with no field speaks only `version`.
- The hub picks the highest version that both speak, and names it in `welcome`. With none, it closes with 4426, and the runner says "Update the runner". A runner that gets a `welcome` with a version that it does not speak closes the line and says "Update the hub".
- `hello` gets an optional list `features`. Its names are the constant `RUNNER_FEATURES` in `chat/protocol/line.ts`. A new optional field of a command needs no new version, but an older runner drops it in silence. So a sender that needs the field reads this list first. `turn.setup` names the fields `session` and `options` of `message.send`, and `reminder.post` names the command of that name. `automation.quiet` says that the runner serves the `quiet` tool to a run whose `from` has `quiet` (automations spec 5.7). The hub keeps the names that it knows in `hub_runners`, and each `hello` writes them again. A runner with no list knows none. A new command type needs a name too: a runner closes its line on a command that it does not know, and the hub sends that command again on each new line. So the hub holds a `reminder.post` back from a runner that does not name it (`unknownCommandsOf` in `chat/protocol/line.ts`). The command stays `waiting`, the later commands go on, and it goes out on the first line after the update of the runner. `automation.draft` names the frames `draft.ask` and `draft.cancel` (section 5.8). The hub sends them only to a runner that names it. `triggers.github` names the frame `triggers` and the reads of GitHub that follow it ([event triggers spec](../event-triggers/spec.md) 5.13). A runner names it only when it runs those reads. `thread.home` names the frame `home.ask` (protocol section 5.26). `thread.new` names the frame `new.ask` (protocol section 5.28).
- The hub drops an old version only in a release whose notes say so. The Machines card of a runner shows "Update this Mac" while its runner speaks less than the highest version of the hub.
- A frame type that a side does not know: it logs it once and skips it (protocol rule 7).

### 5.5 The copy in Postgres

Section 6.1.2 holds the costly choice. The pick: one row for each entry, as `run_events` does for a host run.

| Table | Columns | Notes |
|---|---|---|
| `hub_runners` | `id` (the runner id), `name`, `version`, `opened_at`, `heard_at`, `machine` (json, the last `machine` frame), `features` (json, the known names of the last `hello`, section 5.4), `removed_at` | One row for each runner that ever opened a line |
| `thread_copies` | `thread_id` (primary key), `runner_id`, `log_id`, `seq` (the last entry held), `summary` (json), `state` (json), `state_seq`, `gaps` (json, section 5.6), `change` (bigint), `gone_at` | `change` takes the next value of one sequence at each write. It is the cursor of the list stream |
| `thread_entries` | `thread_id`, `seq`, `at` (bigint, ms), `turn`, `type`, `event` (json) | Primary key `(thread_id, seq)`. An index on `(thread_id, turn, seq)` finds the starts of turns for `tail` and `history`: the first `seq` of each `turn` (protocol section 5.13) |
| `mailbox_commands` | `id` (the command id, primary key), `thread_id`, `runner_id`, `command` (json), `state`, `reason` (json), `at`, `sent_at`, `device_id`, `position` (bigserial) | `position` keeps the order in which commands came |
| `thread_seen` | `thread_id` (primary key), `seq` | The seen mark of the hub. Only grows |
| `hub_files` | `sha256` (primary key), `bytes`, `media_type`, `name`, `created_at`, `last_put_at` | The bytes are files in the data folder, `hub-files/<sha256>`. Each put moves `last_put_at` (issue 10) |
| `thread_files` | `thread_id`, `sha256` | Primary key `(thread_id, sha256)`. One row for each file that an entry of the copy names, written with the entries. It goes with the entries (issue 10) |

- The columns use `json`, as `run_events` does, so the hub stores the text that the runner sent.
- A `reset` of a log (a new log id, or an entry that differs) deletes the rows of that thread and takes the log from 1 (protocol section 5.7). It is one transaction.
- `gone` sets `gone_at`, deletes the entries and keeps the copy row 30 days, so a list cursor can still give `thread.gone`. A cursor older than the oldest tombstone gets `reset`.
- Each query uses Drizzle, in `platform/db/` (AGENTS.md).
- The copy has no prune. It keeps each thread while its runner keeps it. The build measures the size of 100 recorded turns and reports it.

### 5.6 How the copy follows a log

The hub runs `followIndex`, `followEntries` and `nextBatch` of `chat/protocol/copy.ts`, as the contract test does. This spec adds what the pure rules leave open:

- **The write.** An `entries` frame is one transaction: insert the entries, set `seq`, set the gap fields, bump `change`. Then the hub sends `ack`.
- **The gap fields.** At each write, the hub works out from the new entries the four facts of the log: `latestEvent`, `lastResult`, `lastCardAnswer`, `limit`. It runs `summaryFacts` of `chat/protocol` (protocol section 5.17, issue 10). `stateSince` comes from the `since` of the `state` frame, and `seenSeq` comes from `thread_seen`. So the phone list shows the same parts as the Mac list.
- **The state.** A `state` frame replaces `state` and `state_seq`. A frame with `commandsKept` keeps the slash command list of the state held (protocol section 5.7). With no list held, the hub stores nothing and answers `want` from 0. A `state` with a `seq` that is lower than the one held is old, and the hub drops it.
- **The live frames.** The hub sends `watch` with `watched: true` when an app stream of the thread opens on the hub, and `false` when the last one closes. A runner sends the snapshot of an open step only when a watch starts. So for a second stream the hub sends `false` and then `true`, and each stream gets the text so far. Deltas and snapshots then pass from the line to the open streams. A delta can come before the `step.start` of its step, which waits for the copy: the reader keeps it until that entry comes. The hub stores none.
- **A thread that a runner does not own.** The hub refuses its entries (protocol section 5.7) and logs it once.

### 5.7 The routes on the hub

The hub serves the paths of protocol section 5.11 from the copy, with a device credential (sign-in spec):

- `GET /v1/threads`: the summaries of `thread_copies` with no `gone_at`, newest `lastAt` first, 200 on a page. Each summary gets `owner` (with the runner name, section 5.13), `mailboxWaiting` and the gap fields.
- `GET /v1/threads/events`: the changes after a `change` cursor, then `live`. A write wakes the streams through an in-process bus.
- `GET /v1/threads/:thread/events`: the entries after the cursor from `thread_entries`, then each new entry, `state` and delta as it comes. `tail=<n>` and `GET …/history` read the index of the turn starts.
- Each stream of the copy has three bounds, as Mercure has. It ends at its first quiet tick after 10 minutes plus up to 2 random minutes, and the reader reads again from its cursor. A credential holds at most 32 streams of the copy (one page opens up to 6, so 32 covers 5 tabs), and one more gets 429 `stream_limit` with `Retry-After`. The socket of a stream that takes no bytes for 60s closes, as nginx `send_timeout` does. A keepalive comment each 15s keeps a good stream open.
- `GET /v1/threads/:thread`: the summary of one thread. It and the stream also serve a thread whose `thread.create` waits in the mailbox (protocol section 5.28).
- `GET /v1/runners/:id/new-thread`: what a new thread on the runner can take. The hub asks the runner (protocol section 5.28).
- `PUT /v1/threads/:thread/seen`: the larger value wins.
- `GET /v1/runners`: the runners for Machines (section 5.12).
- `DELETE /v1/runners/:id/copy`: deletes the copy of a removed runner (section 5.9).
- `/v1/automations…`: the automations. They do not come from the copy ([automations spec 5.14](../automations/spec.md)).

The browser build and the phone read the hub at the same origin with the cookie. The Mac app reads it through `app://app/hub/` (sign-in spec section 5.7).

### 5.8 Commands and the mailbox

A command reaches the hub with `POST /v1/threads/:thread/commands`.

1. The hub checks the credential (a device credential only), the `Protocol-Version` header, a body of at most 128 KiB, the schema, and that the runner of the thread is known and not removed. The runner of a `thread.create` is the runner that it names. Any other command finds its runner by the copy of the thread, else by a `thread.create` of the thread that waits in the mailbox.
2. It stores the command in `mailbox_commands` as `waiting`, with the id of the device that sent it (rule 4). The mailbox holds at most 1,000 waiting and sent commands for each runner, and a refused command does not count. One more gets 429 `mailbox_full`. Each store also deletes the oldest refused commands of the runner past the newest 1,000, so right after a store the runner has at most 1,000 refused rows. Receipts can refuse its waiting and sent commands before the next store, so the runner keeps at most 2,000 refused rows.
3. When the line of the runner is open, the hub sends it and waits up to 5s for the receipt. A receipt in time is the answer. Else the answer is `{ command, state: "waiting" }`, and the receipt settles the row later. A closed line gives that answer at once. One credential holds at most 32 waits at once. One more stores its command and gets the `waiting` answer at once.
4. When the line opens, the hub sends each waiting command of the runner in `position` order, after `welcome` and before `index`.
5. A `drop` puts each `sent` command with no receipt back to `waiting` (`moveMailbox`): when the line closes, when a new line opens (before its first send), and once at the start of the hub. The runner answers a repeat with its first receipt (protocol rule 6).
6. Only a receipt on the line of the runner of the command settles it. A receipt from another runner changes nothing.
7. A repeat of a command id with the same body goes on to the wait, or gets the refusal that the runner gave. The same id with another body gets a refused receipt with `id_reused`.

The answer in step 3 gives the common case one round trip: the phone shows "Taken by the Mac" at once when the Mac is awake. The 5s has no data behind it.

**Expiry.** Section 6.1.3 holds the costly choice. The pick: no expiry, as protocol question 7.2 recommends. A command that names a state expires by itself already: the runner refuses an `approval.answer`, a `question.answer` or a `turn.cancel` whose card closed or whose turn ended (protocol section 5.5).

**How the owner sees a waiting command.**

- In the thread, on the device that sent it: the delivery line of the thread screens spec section 5.10, with "Take back". It adds the age: "Waiting for Studio Mac · 3h".
- In the thread, on each other device: the `mailbox` field of the state lists each waiting command (protocol section 5.3). The screen shows the message as pending, with "From your phone" and "Take back".
- In the list: a row with `mailboxWaiting` above 0 shows "1 waiting" next to its state. The count here and in Machines leaves out a `reminder.post`, which is no message of the owner.
- In Machines: the card of a runner whose line is closed shows "2 messages wait", and a link to each thread.

**Take back.** `DELETE /v1/threads/:thread/mailbox/:command`, from any signed-in device, not only the sender. One owner holds each device. The hub refuses a command that it sent (`mailbox_sent`), and a `reminder.post` (`mailbox_kept`): the line of a reminder is still true when it is late (automations spec 5.6).

**The device of a message.** Section 6.1.4 holds the costly choice. The pick: the hub writes `from` on each command that it takes, and the runner keeps it on the `user.message` that the command writes. The hub drops any `from` of the body. It writes `{ kind: "device", device, name, client }` from the credential and its device row, on the commands whose schema has `from` (`thread.create`, `message.send` and `pr.fix`). The name has at most 100 characters, so the field adds at most about 0.5 KiB to a message. The runner takes the `device` kind as the owner's words: no heading for the agent, and a steer steers.

**A command of the service.** The service sends a command of its own for a run of an automation ([automations spec 5.4](../automations/spec.md#54-the-run)), through `storeFromService` of `platform/hub/mailbox.ts`. The command waits in the same list, with the same order, cap and take back. Its row has no device, and its `from` is of the `automation` kind. The hub checks the schema first, because a runner closes its line on a command that fails it. When the owner takes such a command back, its row stays as refused with `mailbox_taken_back`, until the service removes it. So the service can tell it from a command that the runner took. A refusal of such a command sends no push that says "Your message was refused": the owner did not send it. Right before each send, the hub checks the permission mode of such a command against the default mode of the owner, and refuses one that is wider with `mode_too_wide` (automations spec 5.9). `sent_at` stays when a sent command goes back to waiting, so the service knows that the runner can have it.

**The line of a reminder.** `reminder.post` is a command of the service too (automations spec 5.6). It has no `from`, because it names its automation itself. The command routes of the hub and of the runner refuse one from a device or an app (403 `service_command`). A refused one leaves the mailbox at once. The hub takes one only while the runner has fewer than 500 commands in the mailbox. These lines are never taken back, so a frequent reminder of a Mac that is away for long would fill the mailbox, and the owner could send no message.

**The permission mode of a thread.** The owner picked this on 2026-12-24: a phone may start a thread in every permission mode, also the mode that skips approvals. The hub and the runner put no limit on the mode of a `thread.create` from a device. The cost: a stolen device credential can start a thread that runs tools on the Mac with no approval. The bound is the removal of the credential: the hub then refuses its next request and closes its streams within 1s (sign-in spec section 5.10).

**The files of a command.** Before the runner runs a command from the line, it gets each file that the command names and that it lacks from the hub (section 5.10). A file that the hub lacks refuses the command with `attachment_unknown`. While the hub does not answer, the runner tries again with longer waits until the line closes. Then the hub sends the command again on the next line. A refusal that needs no file goes first: a command to a thread that the runner does not hold, or a message over the limit, fetches nothing.

Comparable products do the same. Happy stores each message on its server, and the machine reads from its last `seq`. T3 Code keeps a durable outbox with retries. Happy writes `sentFrom` on each message, and Paseo keeps the author in its queue rows.

The owner's git buttons on the phone send their commands through this route ([the owner's git buttons spec](../owner-git/spec.md), issue 06).

**The sentence of a phone.** The Automations page of a phone asks a runner to read a sentence (automations spec 5.13). This is a question and not a command: the mailbox does not hold it, and the hub stores nothing of it.

- `POST /v1/automations/draft` takes the text, the zone, the provider and the runner. The hub sends `draft.ask` with an id and the request down the line. The runner answers `draft.answer` with the same id.
- With no open line, or with a runner that does not name `automation.draft`, the hub answers `away` at once. A line that closes during the read gives `away` too.
- The runner has a limit of 15s. The hub waits 3s more, for a line that is dead and not closed yet, and then answers `timed_out`.
- When the phone goes away, the hub sends `draft.cancel`, and the runner ends the read. A line that closes ends it too.
- The frames hold the request and the answer as plain values, and each side checks them apart. A bad draft must not close the line.

### 5.9 A removed runner

The sign-in spec removes the credential and closes the line. This spec adds:

- The hub sets `removed_at` on the row of the runner.
- Each `waiting` and `sent` command of the runner moves to `refused` with the code `runner_removed`. The thread shows "The Mac was removed from the hub" in place of the delivery line. A `reminder.post` leaves the mailbox in place of that, because nobody waits for it.
- A new command to a thread of the runner gets 409 with `runner_removed`.
- The copy stays readable, with a mark "Removed" on its rows. The Machines card of the runner has "Delete its threads from the hub", which calls `DELETE /v1/runners/:id/copy`. The confirm says how many threads it deletes.
- The same runner can pair again (sign-in spec). A new line clears `removed_at`, and the copy goes on from its `seq`.

### 5.10 Files

Section 6.1.5 holds the costly choice. The pick: the runner sends each file that an entry of a copied thread names, in the background.

- `PUT /v1/runner/files/:sha256` with the runner credential and the bytes. The hub checks the hash and the size, writes `hub-files/<sha256>`, then the row. The same hash again answers 200 with no write.
- `PUT` answers 409 `file_unnamed` for a file that no entry of a live copy of that runner names (issue 10).
- `GET /v1/runner/files/:sha256` with the runner credential gives the bytes of a file that a device uploaded to the hub. The runner reads them before it accepts the command that names the file (protocol section 5.6). The hub serves a file only when a waiting or sent command of that same runner names it. Each other hash answers 404.
- These are the two new paths that a runner credential reaches. The sign-in spec lists the line path and `DELETE /v1/runners/current` today. This spec adds these two.
- The runner sends a file after the batch that names it is acked, and before it sends more files of later batches. A file never blocks a batch (rule 3).
- After each `welcome`, the hub sends `files`: the ids that the entries of the live copies of the runner name (`thread_files`) and that `hub_files` lacks, at most 1,000 in one frame. The runner queues each one with the same sender. So a thread that the hub copied before the sender, a batch whose `ack` a drop lost, and a pairing again after `signin_required` all get their files. A file that the hub holds is not in the list, so its bytes do not cross the network again at each connect. A file that the store of the Mac lost stays "On the Mac. Not copied yet." (issue 18). A file that the hub or a proxy refused gets one more try at each connect. A runner from before issue 18 does not know the frame: it skips it and logs "The hub sent a frame of type files, which this runner does not know. It is skipped." once on each line. That log is expected. The hello of the runner names no capability, and the frame needs no new version (rule 7), so the hub sends it to each runner. The other way, a put of each file that the entries after the `seq` of a `want` name, was not taken: the hub answers 200 with no write for a file that it holds, but the bytes cross the network at each connect.
- The limits are the limits of the runner store: an image up to 10 MiB, another file up to 50 MiB (the build 3 plan, decision 5, from T3 Code).
- `POST /v1/attachments?name=` on the hub takes the bytes of a device, with the codes of the same path on the runner (issue 11). The SHA-256 of the bytes is the id, and the same bytes again answer the same id with no new file.
- `GET /v1/attachments/:id` on the hub serves the bytes to a device. A file that has not come yet answers 404 with `file_pending`. The screen shows "On the Mac. Not copied yet."
- Each put has a time limit for its whole body: 60s, then its length at 32 KiB/s, with 408 `timeout` after it (issue 11). A file of 50 MiB gets about 27.7m. So a body that trickles cannot hold its count of the free disk for as long as it stays connected. The sender of the runner ends its own put 30s after the same limit, so the answer of the hub comes first. The file goes again after the wait of a failure, behind the other files of the queue, and the sender lets it go after 3 puts out of time (issue 19).
- A device puts a file again before a command when its last put is older than 1h (issue 11). A younger put is safe inside the 24h of the sweep.
- A daily sweep deletes each file that no entry and no waiting or sent command names, once its last put is older than 24h. A sent command goes back to waiting after a drop, so its files stay (issue 10).

### 5.11 Push

The hub pushes for runner threads with the Web Push of today. The push of host runs stays as it is.

**When.** The hub checks each write of the copy:

| What changed | Push text | Setting |
|---|---|---|
| `needsYou` became true: an approval | Title, then the title of the card, such as "Wants to run <tool name>", or "Wants approval" when the name does not have the shape of a tool name | "Push to the phone" |
| `needsYou` became true: a question | Title, then "Asks a question" | "Push to the phone" |
| `needsYou` became true with the state `failed` and no open card newer than the last result: a failed turn (a cut turn with no session to resume counts as one), or a host stop, also one that a failed restart check made (a failed turn or a host stop pushes even when a card from before the last result is still open). A cut turn that waits and a limit stop do not fail the turn, and a failed check that no agent fixes leaves the thread `idle`, so none of the three pushes. The runner sets `needsYou` for them since thread-protocol issue 11, but the push rule does not read them yet. A provider that is gone sends no push: the summary carries its `reason`, and the lists show the failed state | Title, then "Failed" | "Push to the phone" |
| A turn ended with `result` and no card waits. Not for a child thread, a quiet run of an automation (automations spec 5.7), a turn that the owner stopped, or an end that the owner saw. None while a subagent or a child thread still runs (see "The end of a thread" below) | Title, then "Done" | "Push when a thread ends": off by default |
| A waiting command was refused | Title, then "Your message was refused" | "Push to the phone" |

- The service sends its own pushes for automations: a reminder, a missed run, and a run that still waits on the owner after each 24h (automations spec 5.3, 5.6 and 5.9).
- One push for each fact: the key is the thread id and the `seq` of the entry that made it. A failed restart check writes one `restart.failed` entry. When it is the newest entry that is not a `thread.update` or a `reminder`, it is the fact, with the key `entry:<log id>:<seq>`. The age rule of a stop holds for it too. A later failed start writes no second one, so it sends no second push. Any other host stop writes no entry, and neither does a restart check whose write failed, so its key is `stop:<log id>:<seq>:<stateSince>`, with the `seq` of the newest entry that is not a `thread.update` or a `reminder`, and the `stateSince` part when the source sends it. A rename or a model change on a stopped host writes a `thread.update`. Neither that nor a `reminder` is a new fact. The age of a stop is from `stateSince` when the source sends it. A stop pushes only when the thread had an entry in the last 24h (a `restart.failed` entry does not count: it leaves `lastAt`): a runner start marks each thread failed when its provider is gone or its restart check fails.
- The hub sends no push while an app streams that thread on the hub. The owner is looking at it.
- The URL opens the thread: `/threads/:thread`.
- The settings are the two switches of the Notifications section (desktop shell spec section 5.14). "Push notifications" is of one device: the row of the device in `push_subscriptions`. "Push when a thread ends" is of the hub, for each device: `push_settings.thread_end_since`, through `GET` and `PUT /api/push/settings`. The hub reads it at each end, so a change applies at once.
- The push of a new pairing stays with the sign-in spec.
- No push for an entry older than 24h on the clock of the hub, the TTL of a push. A Mac with a long history that joins the hub sends no push for its old cards.
- The key of an entry fact holds the log id too (`entry:<log id>:<seq>`): a log that the runner builds again starts its `seq` at 1, and its facts are new.

**The end of a thread.** "Done" tells the owner that the work they gave is over ([issue 23](issues/23-push-when-a-thread-ends.md)):

- The switch holds the time that it went on. A thread that ended before then sends no push.
- A child thread sends none: it reports to its parent. The parent sends none while a child has a turn, or while a subagent runs in the background (a task of the kind `agent`), because the end of either one starts a turn of the parent, and that turn sends "Done". The hub claims the first end, so it does not go in the moment between the two. A shell in the background holds nothing back: a dev server never ends.
- A queued message starts in the same write as the end of the turn before it, so the thread is never idle between them, and only the last turn sends "Done". With new runs paused, the thread rests until the owner acts, so each end sends one.
- A turn that opened only for the card of a sub-agent of Codex sends none: the sub-agent still works (more drivers spec 5.5).
- An archived thread sends none. The hub claims the end, so it does not go when the thread leaves the archive.
- An end at or under the seen mark sends none. So a Mac that was away and connects again sends no "Done" for what the owner read on it.
- A snooze is a mark of one device, and a new turn ends it, so the hub looks at no snooze.
- A runner that sends no `lastResult` gets no "Done": the hub cannot tell a quiet or a stopped turn from it.

**The Mac.** The Mac app shows its own alerts from the list stream while it runs (desktop shell spec section 5.18). With a hub, that list holds the copies of the other runners too, so the Mac alerts for a thread of another Mac. With the app quit, the Mac gets no alert, unless the owner turned on push in the web app in Safari on the Mac, which is one more Web Push device. A native push to the Mac app needs a signed app. It waits for the final name (decision 0014, item 7). Whether Safari on macOS takes Web Push from an installed web app is not checked yet.

### 5.12 What the phone and Machines read

| Part | Source on the hub |
|---|---|
| The phone home list, its groups and its cards | `GET /v1/threads` and its stream, with the gap fields of section 5.6. Tail streams as on the Mac (desktop shell spec section 5.10) |
| The phone thread screen | `GET /v1/threads/:thread/events?tail=1`, then `history` pages |
| "Waiting for the Mac", "Taken by the Mac", "Take back" | `mailbox` in the state, and the answer of the command |
| "From your phone" | `from` on `user.message` (section 6.1.4) |
| "The Mac" as a name | `owner.name` (section 5.13) |
| Machines: each runner, its version, line open, last heard | `GET /v1/runners` |
| Machines: live turns, CPU, memory, disk of a Mac | The last `machine` frame of the runner (section 5.13) |
| Machines: "2 messages wait" | The count of `waiting` rows of the runner |
| The usage line, the quota bar and Usage | `limits` of the last `machine` frame of each runner (protocol section 5.30) |

`GET /v1/runners` gives each runner: `id`, `name`, `version`, `open`, `heardAt`, `removed`, `threads` (the count of copies), `waiting`, and `machine` or null.

### 5.13 What this spec asks of the protocol spec

The wire is frozen (decision 0014, item 5). Each item below is an optional field or a new frame, so it fits protocol rule 7. The protocol spec takes them in one change:

1. `hello.versions: { min, max }` (section 5.4).
2. `owner.name` on the state and the summary of the hub (section 5.12).
3. A `machine` frame, runner to hub, each 60s: `{ turns, cpu, memory: { used, total }, disk: { free } }`. The hub keeps the last one. `limits` came later (protocol section 5.30).
4. `from` on a command and on `user.message` (section 6.1.4).
5. The close codes of section 5.2, and the codes `runner_removed` and `file_pending`.
6. `hello.features` (section 5.4).

### 5.14 The host threads and their pull requests

Until the host runner moves to rule 1 (decision 0014, item 4), the host has its own run chains. The browser build reads them through the host-thread source (section 2.1).

- `GET /v1/threads` of the hub also lists the host threads, as summaries with `runner: "host"`. The map of `chat/client/threads/host.ts` moves to the service, so each app reads one list.
- Only a reader that asks with `host=include` (the browser build) gets the host threads and the profile waits, on the list and on its stream. A paired shell does not ask, so its stream wakes on no host change.
- A host summary carries `pullRequests` from `pull_request_states` and `snoozedUntil`, as the host API gives them today.
- The run profiles of the host that wait for the owner (desktop shell spec section 5.10) ride beside the host threads: a `profiles` field on the first page of the default list, and a `profiles` frame of the list stream, with no id, that each connect sends before `live` and a change sends again. A failed read of the host leaves the field out and sends no host frame, and the list and its stream still reach `live`. The app keeps the host rows and the waits it has: it drops a host row at `live` only after a `profiles` frame.
- A host thread opens in the run page of today. Its stream stays on the host paths until the host runner spec.
- The browser build then drops the host-thread source and reads the hub source only (desktop shell spec section 5.4).

The pull requests of a runner thread come from the tools for threads spec. The hub passes on a summary field that the runner sends.

## 6. Decisions

### 6.1 Decided by the owner

The owner took the recommended option of each choice on 2026-12-21, after a second review against the source of comparable products (section 2.5). Each one is costly to undo.

**6.1.1 The transport of the line.** Decided: one WebSocket that the runner opens, with JSON frames both ways.

| Option | Who does this | The data |
|---|---|---|
| **One WebSocket that the runner opens, JSON frames both ways** (decided) | Codex remote control, Paseo, Vibe Kanban (to its relay), T3 Code, Orca, Zed collab | 6 of 9 products. Codex adds a sequence number and an ack for each stream, which matches the copy rules of the protocol spec. Bun has the server and the client, and the client sends `Authorization` on the upgrade. The cost: the reverse proxy of the host must pass the upgrade |
| HTTPS for the log, a socket only as the signal | Happy | The log survives a dead socket with no extra rule. Two paths to build and test. Happy sends whole messages, so no product streams deltas over this form |
| HTTPS POST for each batch, an SSE stream down | OpenCode (to a local server). Happy plans it | Passes each proxy. A watched thread sends many deltas each second, so each one is a POST |
| HTTPS that polls for work | Claude Code Remote Control | A command waits up to one poll. Live deltas need a second stream |

**6.1.2 The form of the copy in Postgres.** Decided: one row for each entry.

| Option | Who does this | The data |
|---|---|---|
| **One row for each entry, `(thread_id, seq)`, the event as `json`** (decided) | Happy (Postgres, the same key), T3 Code, Paseo, and `run_events` of this repository | `tail`, `history` and the cursor read a range of one index. The backup of the database covers it. One write for each batch. Happy moves old pages of rows to object storage, which is a path for a later prune |
| One JSON lines file for each thread, the summary in Postgres | Codex and Vibe Kanban, on the machine only | Fast appends. `tail` needs its own index. Two stores must stay in step. No product keeps such files on its server |
| One row for each thread, the log as one blob | Zed, on the machine | Each new entry rewrites the blob. Paseo left this form for rows |
| The copy in `run_events`, a thread as a run | No product found | A copy can be dropped and taken again from 1. A host run never is |

**6.1.3 Does a waiting command expire?** Decided: no expiry. The mailbox is the owner's decision 0007.

| Option | Who does this | The data |
|---|---|---|
| **No expiry. Each waiting command shows its age and "Take back"** (decided) | Happy (on the server, no expiry found). Protocol question 7.2 recommends it | A command that names a card or a turn expires by itself (section 5.8). Only `message.send`, `thread.create` and `thread.update` can wait long. The risk: a message that waits 3d starts work with no warning |
| Expire after a set time: refuse with `mailbox_expired` and push | Superset (tool commands with `timeout_at`, not chat messages) | No product gives a time for a chat message, so 24h has no data |
| The phone holds it in its own outbox | T3 Code mobile | No other device sees it wait. It changes decision 0007 |
| No queue: refuse while the Mac is offline | Claude Code Remote Control, Orca | It changes decision 0007 |

**6.1.4 The device of a message.** Decided: a `from` field on the command and on `user.message`.

| Option | Who does this | The data |
|---|---|---|
| **The hub writes `from: { device, name, client }` on each command that it takes. The runner keeps it on the `user.message`. A command on the socket of the runner has no `from`: it came from the Mac** (decided) | Happy (`sentFrom` on each message, the kind of client). Paseo (the `author` in its queue rows) | Each device shows "From your phone", the Mac too. The hub writes the field from the credential, so a client cannot claim another device. The cost: one optional field on a command and on an event |
| The hub keeps the device on its mailbox row only | T3 Code (the client label on the auth session row) | No wire change. The Mac app reads its runner, so the Mac never shows it |
| No device | No public source found for Claude Code Remote Control, the Codex app and Orca | "From your phone" never shows |

**6.1.5 Which bytes of a file go to the hub.** Decided: each file that an entry names.

| Option | Who does this | The data |
|---|---|---|
| **Each file that an entry names, sent in the background after its batch, by its hash** (decided) | Happy (each attachment on its server, on disk or in S3). Claude Code Remote Control (a file from the phone goes through the server) | The phone shows an image while the Mac sleeps, which is the point of the copy (decision 0007, item 7). A file never blocks a batch. The cost: hub disk, at most 10 MiB for an image and 50 MiB for another file |
| On demand: the hub asks the runner when a device opens the file | T3 Code and Orca (neither has a server copy of the thread) | No hub disk. The image is missing exactly while the Mac sleeps |
| Images copied, other files on demand | No product found | Two paths to build and test |

### 6.2 Taken in this spec

Reversible. Each one has its reason.

1. **The hub answers a command with its receipt when it comes within 5s** (section 5.8). One round trip in the common case. `commandAnswerSchema` takes both forms already.
2. **The runner pings each 20s, the hub closes after 60s idle, and a wake reconnects at once** (section 5.3). The checks catch a socket that died in a sleep. No data gives the numbers.
3. **The backoff is jittered, capped at 5s, and resets at `welcome` for a line that stayed open 5s**, as socket.io and Phoenix (section 5.3).
4. **The hub picks the highest version that both sides speak** (section 5.4). An old runner keeps working on a new hub until a release drops its version.
5. **Any signed-in device can take back a waiting command** (section 5.8). One owner holds each device.
6. **The hub works out the gap fields from the copy** (section 5.6). The phone list then shows the same parts as the Mac list, with the pure functions that exist.
7. **No push while an app streams the thread** (section 5.11). The owner is looking at it.
8. **A removed runner keeps its copy until the owner deletes it** (section 5.9). No data is lost by a removal alone.
9. **The hub lists the host threads in `/v1/threads`** (section 5.14). One list for each app, and the browser build loses its second source.
10. **The copy has no prune** (section 5.5). The build measures its size first.

## 7. Questions

Each one has a recommendation. None changes what gets built first.

1. **A notice when the Mac takes a command that waited long.** Recommendation: a push "Your message reached the Mac after 3h" when it waited over 1h. No data.
2. **Push to the phone while the Mac app is in front.** No product data was checked. Recommendation: not in the first build. The skip of section 5.11 covers an open thread.
3. **A list of all waiting commands in one screen.** Recommendation: no. The rows and the Machines card show them.
4. **Compression on the line.** Recommendation: off. The build measures the bytes of a replay of 5,000 entries first.

## 8. Waves

The issue files are in `issues/`, one pull request each. Issues 01 to 17 are the plan, and the later ones came from the build. No time is given: no measured base exists for one. The waves below follow the decisions of section 6.1.

| Wave | What it builds |
|---|---|
| 1 | The tables of section 5.5, the copy store and the line server with a fake runner. The contract test of the protocol runs against the real store |
| 2 | The line client of the runner: connect, `hello`, `index`, batches, liveness, wake and backoff |
| 3 | The routes of section 5.7 from the copy, and the hub source in `chat/client/threads/` |
| 4 | The mailbox through the line, the 5s receipt, take back, a removed runner |
| 5 | Files, push, `GET /v1/runners` and the Machines cards |
| 6 | The host threads in `/v1/threads`, and the browser build on the hub source only |

The protocol change of section 5.13 lands before wave 2.

## 9. Done when

1. A test runs a real runner line against a real hub with Postgres. It copies a log of three turns, drops the line in the middle, restarts the hub, and the copy equals the log.
2. A test sleeps the clock of the runner by 10m. The runner reconnects within 6s of the wake, and no command repeats.
3. A command sent while the line is closed waits, shows in `mailbox`, and reaches the runner once when the line opens. A command taken back never reaches it.
4. A runner of version 1 works on a hub that speaks 1 and 2. A runner that speaks only 3 gets 4426.
5. The phone list reads the hub and shows the gap fields of a Mac thread. A new entry reaches an open stream within 2s.
6. A push goes out when a copied thread needs the owner, and none while an app streams it.
7. A removal of a runner refuses its waiting commands and keeps its copy readable.
8. `bun preflight` passes, and `bun run test:desktop` passes.

## 10. Out of scope

- The credentials, the pairing, the access list and the proof on each request: the sign-in spec.
- The host runner under the rule of one writer: a spec of its own (decision 0014, item 4). Its threads stay host threads here (section 5.14).
- A move of a thread to another runner, and a restore of a log from its copy.
- The pull requests of a runner thread, and their checks: the tools for threads spec.
- A native push to the Mac app, which needs a signed app: after the final name (decision 0014, item 7).
- The Expo phone app: the later spec of the phone app. It reads the same routes.
- "Pause new runs" on a machine: the runner spec, through the protocol spec.
- The size limit of an entry: protocol section 5.15 and its issues 08 and 15.
- A relay or access from outside the private network: decision 0013, item 6.
