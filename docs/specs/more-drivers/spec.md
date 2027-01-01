# Spec: more drivers

Status: the owner made the six picks of section 7 on 2026-12-21. Section 6 holds the reversible picks of the spec. The issue files are in [issues/](issues/).
Date: 2026-12-21.

This spec adds a Codex driver and one generic ACP driver beside the Claude driver of [the runner](../runner/spec.md). It also gives the lists of models and efforts, the plan limits of a subscription, the question of the agent for Codex and ACP, and the agent's plan of Codex. It builds on [the thread protocol](../thread-protocol/spec.md), [the runner](../runner/spec.md), [the desktop shell](../desktop-shell/spec.md) and [the screens of a thread](../thread-screens/spec.md). Each of those specs names this spec as the owner of these parts.

Everything runs on one Mac, through the runner. This spec needs no hub and no sign-in of the app.

## 1. Objective

Decision [0013](../../decisions/0013-product-scope.md), item 1, says: "Claude and Codex are full drivers. One generic ACP driver covers the others." Each driver runs the provider's own CLI with the sign-in that the CLI holds. The app never reads the token of a provider.

The spec is a success when all of these are true:

1. The owner can start a Codex thread on the Mac, and it does what a Claude thread does: send, queue, steer, stop, resume after a restart, approvals, the question card and the agent's plan.
2. The owner can add an ACP agent (for example Gemini CLI) and start a thread with it: send, queue, stop, approvals and the agent's plan.
3. The new thread screen and the composer list the models, the efforts and the modes of each provider, from the runner, before a thread exists.
4. The app shows the 5-hour and the weekly windows of the Claude and the Codex plans of the Mac, with no hub.
5. Each driver passes `driverContract` (`runner/drivers/contract.ts`).
6. Each kind of Codex and ACP output maps to an event of the protocol, or it is in the list of what the drivers skip (section 5.4).

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| A driver has `modes`, `models`, `start`, `resume`, `steer` and `stop`. `stop` resolves only after the turn ended and the agent process is gone | `runner/queue/types.ts` (`Driver`) |
| A driver reports through a sink: `event`, `live`, `ended`, `approval`, `question`, `saved`, `process`, `exited` | `runner/queue/types.ts` (`DriverSink`) |
| The contract test plays five scenarios: `answer`, `tool-held`, `silent`, `resume`, `approval`. A steer during a tool call must join the running turn | `runner/drivers/contract.ts` |
| `runner/main.ts` (`makeDriver`) makes a Claude driver for each thread. It reads no provider | `runner/main.ts` |
| The thread host keeps two settings: `model` and `permissionMode`. It gives two session options with those ids. It has no effort option | `runner/thread/host.ts` (`ThreadSettings`, `state`) |
| The Claude driver takes an effort (`ClaudeThreadOptions.effort`) and sends it on each query. The thread host never sets it | `runner/drivers/claude/driver.ts` |
| The Claude models of the driver are a hand list: Default (`""`), Opus 5.5, Fable 5.2, Sonnet 5.5, Haiku 5.5. The SDK call `supportedModels()` works only on a running query | `runner/drivers/claude/choices.ts` |
| `thread.create` holds `runner`, `place`, `provider`, `model`, `permissionMode` and `message`. It has no effort | `chat/protocol/commands.ts` |
| `GET /v1/info` gives the kind, the id, the name and the protocol versions of the source. It lists no providers and no models | `chat/protocol/version.ts`, `runner/server/server.ts` |
| The client has one fixed provider list with Claude only | `chat/client/providers.ts` (`PROVIDERS`) |
| A question item has a `question`, a `header`, 2 to 4 `options` and `multiSelect`. An event holds 1 to 4 items | `chat/protocol/schema.ts` lines 410 to 489 |
| A reply to one question is `{labels}`, `{text}` or `{skipped:true}` | `chat/protocol/schema.ts` (`questionReplySchema`) |
| An approval may carry `options`, each `{id, label, kind}`. The kind is `allow_once`, `allow_always`, `reject_once` or `reject_always` | `chat/protocol/events.ts` (`ApprovalEvent`) |
| `rate_limit.sample` holds `window` (a free string or null), `utilization` from 0 to 1, `resetsAt` in unix seconds, and `status` | `chat/protocol/events.ts`, `chat/protocol/schema.ts` line 298 |
| The mapper writes one `rate_limit.sample` for each window of the Claude stream | `chat/server/mapper.ts` (`onRateLimit`) |
| `tool.output` is a live delta for the output of a tool. `runner/drivers/live-output.ts` limits its rate and size, and takes the terminal codes and the secrets out. It also takes the secrets out of the final `output` of each `tool.result`, before the store gets it. The agent keeps the real output | `chat/protocol/events.ts` |
| Protocol rule 7: an added event type or an added optional field keeps the version. A reader skips a type it does not know | Thread protocol spec section 4 |
| A change that breaks rule 7 takes the next version. `GET /v1/info` gives the lowest and the highest version of a source. An app sends `Protocol-Version` on each request, and a source that does not speak it answers "update the app" or "update the server". How long a source keeps an old version belongs to the spec of the phone app | Thread protocol spec section 5.10, `chat/protocol/version.ts` (`PROTOCOL_VERSION = 1`) |
| The app shows "Update the app to read this runner." or "Update the runner." when the versions do not meet, and keeps its last data, read only | Desktop shell spec section 5.5 (the Version row), `chat/client/threads/wire.ts` |
| The desktop app carries the runner binary and installs it. The runner binary lives outside the app bundle | Desktop shell spec section 5.6 and its issue 14 |
| The host of the tiller service serves `GET /api/usage` from the samples of its runs. It does not use the experimental usage call of the SDK: a check saw an old copy for up to 2.5m and a reduced answer 2 times | `platform/http/routes/usage.ts`, `platform/budget/samples.ts` |
| The quota bar of the Workspace row reads `GET /api/usage` of the host. With no hub, the bar does not show | Desktop shell spec section 5.12 |
| The agent's plan reads the last `TodoWrite`, or the tasks of `TaskCreate` and `TaskUpdate`. It shows above the composer as "Agent's plan · 3 of 7" | Thread screens spec section 5.5, `chat/client/outline.ts` (`taskList`) |
| The composer has a mode pick and a model pick, from the session options. It has no effort pick | Thread screens spec section 5.6 |

### 2.2 Codex

Codex CLI 0.167.1 is on this Mac. The latest on npm is 0.179.0 (2026-12-17). The facts below come from the generated TypeScript bindings and the JSON schema of the CLI (`codex app-server generate-ts`), from the Codex source through Context7, and from a probe of the local CLI. The probe read only: `initialize`, `model/list`, `account/read` and `account/rateLimits/read`.

| Fact | Source |
|---|---|
| Codex has three ways in. `codex exec --json` prints events of one turn. The TS SDK `@openai/codex-sdk` runs `codex exec --experimental-json`, with `resume <threadId>` for a later turn. `codex app-server` is JSON-RPC over stdio (or a unix or ws socket with `--listen`) | `codex --help`, the SDK source |
| The help of the CLI marks `app-server` as "[experimental]" | `codex --help` |
| The TS SDK takes the approval policy as an option only. It has no call to answer an approval, no steer, no model list and no rate limits | `@openai/codex-sdk` 0.179.0 source |
| app-server has `thread/start`, `thread/resume`, `turn/start`, `turn/steer` (it needs `expectedTurnId`), `turn/interrupt`, `model/list`, `account/read` and `account/rateLimits/read` | Generated bindings |
| app-server asks the client through server requests: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/requestUserInput` (marked experimental) and `mcpServer/elicitation/request` | Generated bindings |
| The answer to a command approval is `accept`, `acceptForSession`, `acceptWithExecpolicyAmendment`, `applyNetworkPolicyAmendment`, `decline` or `cancel`. The answer to a file change approval is `accept`, `acceptForSession`, `decline` or `cancel` | Generated bindings |
| A turn ends with `turn/completed`, whose status is `completed`, `interrupted` or `failed` (with an error) | Generated bindings |
| Items start and end with `item/started` and `item/completed`. Deltas stream in `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta` and `item/fileChange/outputDelta` | Generated bindings |
| The kinds of item: `userMessage`, `agentMessage`, `reasoning`, `plan`, `commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`, `webSearch`, `imageView`, `imageGeneration`, `contextCompaction`, `collabAgentToolCall`, `enteredReviewMode`, `exitedReviewMode` and a few more | Generated bindings (`ThreadItem`) |
| A `fileChange` item holds a list of changes, each `{path, kind, diff}`. The kind is `add`, `delete` or `update` (with an optional move path) | Generated bindings |
| `turn/plan/updated` gives `{explanation, plan}`. Each step is `{step, status}`, and the status is `pending`, `inProgress` or `completed` | Generated bindings |
| `thread/tokenUsage/updated` gives the total and the last token use, and `modelContextWindow` | Generated bindings |
| A question from `item/tool/requestUserInput` holds `id`, `header`, `question`, `isOther`, `isSecret` and `options` (each `{label, description}`, or null). The answer is `{answers: {[id]: {answers: string[]}}}` | Generated bindings |
| The tool `request_user_input` asks at most 3 questions with 2 to 3 options each. Plan mode always has it. Default mode has it only behind the feature flag `DefaultModeRequestUserInput` | Codex source, through Context7 |
| The built-in approval presets are `read-only` ("Read Only": read-only sandbox, `on-request`), `auto` ("Default": workspace-write sandbox, `on-request`) and `full-access` ("Full Access": no sandbox, `never`) | `codex-rs/utils/approval-presets/src/lib.rs`, through Context7 |
| The workspace-write sandbox lets the agent write its folder, the writable roots, `/tmp` and the `TMPDIR` of the Codex process. The config keys `sandbox_workspace_write.exclude_slash_tmp` and `sandbox_workspace_write.exclude_tmpdir_env_var` leave the last two out. Both default to false. The app-server policy names them `excludeSlashTmp` and `excludeTmpdirEnvVar`. `turn/start` takes the policy, and `thread/start` and `thread/resume` take the keys only in `config` | `codex-rs/config/src/types.rs` and `codex-rs/protocol/src/permissions.rs`, through Context7; generated bindings of 0.167.1 |
| `command/exec` with the workspace-write policy of the driver wrote a `nested/.git/config` in the user temp folder and in another folder in `/tmp` on the Mac (0.167.1), and in another folder in `/tmp` on Linux (0.172.0, bundled bubblewrap). With `excludeSlashTmp: true` and `TMPDIR` set to a private folder for the process, both refused it, and the private folder took it, on both machines. `mktemp`, a `cc` compile and a Bun write to `os.tmpdir()` failed with both keys true, and worked with the private folder | Local probe, 2026-12-23 |
| `model/list` on this Mac gave 9 models. The default is `gpt-6.3-astra`. Each model gives its efforts (here `low`, `medium`, `high`, `xhigh`, `max`, `ultra`; the Luna models have no `ultra`), a default effort, `hidden` and `isDefault` | Local probe |
| `account/rateLimits/read` gave a primary window of 300 minutes (5h) and a secondary window of 10080 minutes (7d). Each window gives `usedPercent`, `windowDurationMins` and `resetsAt` in unix seconds. `account/rateLimits/updated` pushes a change | Local probe, generated bindings |
| `account/read` gives the account kind: `apiKey`, `chatgpt`, `amazonBedrock` or `gcp`, and `requiresOpenaiAuth` | Generated bindings, local probe |
| One app-server process took 157ms to answer `initialize` cold and 21ms warm. `model/list` took 22ms warm. The process held about 101 MB after `initialize` | Local probe |
| The Codex TUI and `codex exec` run through the in-process app-server client (`codex-app-server-client`) | `codex-rs/app-server-client/README.md`, through Context7 |
| `thread/start` takes a free `config` map. The Codex TUI passes `mcp_servers` in it to set the MCP servers of one thread | `codex-rs/app-server-protocol/src/protocol/v2/thread.rs`, `codex-rs/tui/src/temporary_structured_request.rs`, through Context7 |
| The Codex TUI writes "Heads up, you have less than N% of your <window> limit left." at 50, 75, 90 and 95% used (`RATE_LIMIT_WARNING_THRESHOLDS`). At 90% it offers a switch to another model (`RATE_LIMIT_SWITCH_PROMPT_THRESHOLD`) | `codex-rs/tui/src/chatwidget/rate_limits.rs` on GitHub, read 2026-12-21 |

### 2.3 ACP

The facts come from the ACP docs and schema through Context7, and from the registry file.

| Fact | Source |
|---|---|
| ACP v1 is stable. The client calls `initialize` (with `protocolVersion: 1` and its capabilities), `session/new`, `session/load` (only when the agent says `loadSession`), `session/prompt` and `session/cancel` | ACP docs |
| `session/prompt` answers with a stop reason: `end_turn`, `max_tokens`, `max_turn_requests`, `refusal` or `cancelled`. After `session/cancel`, the prompt must answer `cancelled` | ACP docs |
| The agent streams `session/update`: message chunks, thought chunks, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update` and `config_option_update` | ACP docs |
| `session/request_permission` offers options `{optionId, name, kind}`. The kind is `allow_once`, `allow_always`, `reject_once` or `reject_always`. The answer is `selected` with an option id, or `cancelled` | ACP docs |
| A plan update holds entries `{content, priority, status}`. Each update replaces the whole plan. The status is `pending`, `in_progress`, `completed` or `cancelled` | ACP docs |
| v1 has session modes (`session/set_mode`) and config options (`session/set_config_option`, with the categories `mode`, `model`, `model_config`, `speed` and `thought_level`) | ACP docs |
| v1 has no message into a running prompt | ACP docs |
| v2 is a preview. It drops the modes for config options and adds `elicitation/create` (a form with a JSON Schema, or a URL). In v1, elicitation is only a request for discussion | ACP docs |
| The TS library is `@agentclientprotocol/sdk` 2.15.0 | npm |
| The ACP registry lists 46 agents. An entry gives binary archives for each OS, or an `npx` or `uvx` package. Examples: Gemini CLI, Goose, Cursor, GitHub Copilot CLI, OpenCode, and adapters for Claude Code and Codex | `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` |
| Gemini CLI runs as an ACP agent with `gemini --acp` | Gemini CLI docs |

### 2.4 Claude

| Fact | Source |
|---|---|
| The stream gives `SDKRateLimitInfo`: `status` (`allowed`, `allowed_warning`, `rejected`), `resetsAt`, `rateLimitType` (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `seven_day_overage_included`, `overage`) and `utilization` | Agent SDK 0.3.332 `sdk.d.ts` |
| `Query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()` gives the `/usage` data: limits of kind `session`, `weekly_all` and `weekly_scoped`, each with a percent from 0 to 100 and a reset time. It gives null for an API key | Agent SDK 0.3.332 `sdk.d.ts` |
| `Query.supportedModels()` gives each model with `supportsEffort` and `supportedEffortLevels`. The effort levels are `low`, `medium`, `high`, `xhigh` and `max` | Agent SDK 0.3.332 `sdk.d.ts` (`EffortLevel`) |
| The stored samples of the host (123 runs) hold only the `seven_day` and the overage windows, with no `five_hour` | A check of the host data. The Mac with a claude.ai sign-in is not measured |

### 2.5 The products

The spec checked T3 Code, Zed, Orca, Claude Code and Codex CLI. "T3 Code source" means a clone at commit 05e7ba59 (2026-11-25).

| Product | What it does | Source |
|---|---|---|
| T3 Code | Runs Codex through `codex app-server` (its package `effect-codex-app-server`). Lists the Codex models with `model/list`. Reads the Codex limits from the app-server | T3 Code source |
| T3 Code | Keeps a Codex or ACP process across turns. It ends an idle one after 2m when the agent can resume a session, and after 30m when it cannot. The code suggests one Codex process for many threads, but this spec could not confirm it | `ProviderSessionManager.ts` lines 81 to 84, `CodexAdapterV2.ts` |
| T3 Code | Probes Codex with its own short-lived `codex app-server` process, apart from the process of a thread | `CodexProvider.ts` lines 648 to 669 |
| T3 Code | Offers four answers to a Codex approval: Approve (`accept`), "Always allow this session" (`acceptForSession`), Decline (`decline`) and Cancel (`cancel`). It offers no amendment answer | `ComposerPendingApprovalActions.tsx` lines 28 to 41, `CodexAdapterV2.ts` lines 734 to 739 |
| T3 Code | Turns the Codex `turn/plan/updated` and the ACP plan update into one event of its own, `plan.updated`. It writes no tool call for a plan | `CodexAdapterV2.ts` line 5294, `provider-acp/src/server/adapter.ts` |
| T3 Code | Turns `item/commandExecution/outputDelta` into a `command_output.delta` event | `CodexAdapterV2.ts` lines 5252 to 5268 |
| T3 Code | Accepts a Codex question with no options as a text question (`options: []`). It drops `isSecret` and shows a secret question as plain text | `CodexAdapterV2.ts` lines 5150 to 5170 |
| T3 Code | Puts the effort pick inside the model menu of the composer, as a second column | `ComposerControlsBar.tsx` line 40, `ComposerModelEffort.tsx` |
| T3 Code | Shows the plan limits in the composer, on a usage screen and in Settings. It has no warning threshold for a plan limit | `ComposerUsageLimits.tsx`, `UsageLimits.tsx`, `UsageProviderSettings.tsx` |
| T3 Code | Passes its MCP server to Codex in the `config` of `thread/start` (`mcp_servers.t3-code`, an HTTP URL and an `Authorization` header). Passes `mcpServers` to an ACP agent in `session/new` and `session/load`, with a bridge | `CodexAdapterV2.ts` lines 1715 to 1746, `AcpSessionRuntime.ts`, `mcpOverAcpBridge.ts` |
| T3 Code | Asks an ACP agent for protocol version 2. Offers `fs` and `terminal` only to agents whose kind gives them | `AcpSessionRuntime.ts` line 2326, `provider-acp/src/server/adapter.ts` lines 3053 to 3060 |
| Orca | Shows a Codex question with no options as a text question. Does not mask a secret | Orca source, read on 2026-12-21 for the draft of this spec |
| Codex CLI | `/model` picks a model, then its reasoning effort, in one flow: "Select Model and Effort", then "Select Reasoning Level for" the model | The strings of the Codex CLI 0.167.1 binary |
| Codex CLI | Its workspace-write sandbox lets the agent write `/tmp` and `$TMPDIR` by default | Codex source, through Context7 |
| Claude Code | Its sandbox sets `TMPDIR` to a temp folder of its own (`/tmp/claude` by default), which is in its write list. It does not let a sandboxed command write the temp folder of the user | `@anthropic-ai/sandbox-runtime` source, through Context7 |
| Gemini CLI | Its default macOS profile (`permissive-open`) lets a command write the project folder, the folders of its `TMP_DIR` and `CACHE_DIR` parameters, and `~/.cache` | `sandbox-macos-permissive-open.sb` |
| Claude Code | Where its effort pick sits was not checked | |
| T3 Code | Reads the Claude limits from the experimental usage call and from the rate limit events of the stream. Labels `five_hour` "Session" and `seven_day` "Weekly" | T3 Code source (`claudeUsageLimits.ts`) |
| T3 Code | Settings → Providers → Add provider: an agent of the ACP registry, or a "Local ACP command" (an executable, literal args, a display name). Asks for ACP v2 and falls back to v1. Takes the models from the agent | T3 Code source |
| Zed | `agent_servers` in its settings take a custom agent `{command, args, env}` or a registry agent. It also keeps a default mode and default config options for each agent | Zed docs |
| The Codex Python SDK | Runs `codex app-server`, not `codex exec` | Codex source |
| Claude Code | `/usage` shows the session (5h) and weekly windows | Agent SDK `/usage` data above |

## 3. Terms

- **Provider**: a kind of agent that a driver runs: `claude`, `codex`, or one ACP agent that the owner added.
- **Driver**: the code of the runner that runs one provider (runner spec section 5.3).
- **ACP agent**: a program that speaks ACP over stdio. The owner adds it by its command.
- **Effort**: how hard the model thinks. Claude names it effort. Codex names it reasoning effort.
- **Plan limit**: a usage window of a subscription, for example the 5-hour window or the weekly window.
- **Agent's plan**: the to-do list of the agent (thread screens spec section 5.5). It is not the plan limit and not the Plan mode.

## 4. Rules

1. A driver runs the provider's own CLI with the sign-in that the CLI holds. The app and the runner never read the token of a provider, and never start a sign-in. A driver that finds no sign-in fails the turn with a line that names the command to run (for example "Run `codex login` in a terminal.").
2. A thread runs in the provider's own modes (runner rule 5). The runner adds no rules of its own.
3. Each driver passes `driverContract`. A rule of the contract that a provider cannot keep is a change to the contract in this spec, with its reason (section 5.6).
4. A driver reads the output of its provider with loose schemas. It skips an item it does not know, and it logs the skip one time per kind for each process.
5. A driver maps to the events that exist where it can. A new event type comes only when no event fits.
6. A driver never stores a secret answer.

## 5. Design

### 5.1 The parts

| Part | Where | What it does |
|---|---|---|
| The Codex driver | `runner/drivers/codex/` | Runs one `codex app-server` for each thread. Maps its items to events. Answers its approvals and questions |
| The ACP driver | `runner/drivers/acp/` | Runs the command of one ACP agent for each thread. Maps its updates to events |
| The provider list | `runner/providers/` | Knows each provider, if it is ready, its models, efforts and modes. Serves `GET /v1/providers` |
| The ACP agents | `runner/store/` (a table `acp_agents`) | The ACP agents that the owner added |
| The limits | `runner/limits/` | Keeps the latest plan limits of each provider. Serves `GET /v1/limits` |
| The protocol | `chat/protocol/` | The `effort` field, the `plan` event, the provider and limit shapes, the wider question, version 2 |
| The client | `chat/client/providers.ts` | Reads the providers from the source, not from a fixed list |

### 5.2 The Codex driver

The driver runs `codex app-server` over stdio, in its own process group (section 7.1). It keeps one process for each thread, across turns. It uses the generated TS bindings of the CLI as the source of its loose zod schemas.

A turn:

1. With no process for the thread, spawn `codex app-server` in the place of the thread, with `TMPDIR` set to a new temp folder of the process (below). Report the pid with `sink.process`. Send `initialize`. Check the version of the CLI against the lowest version that the driver supports. Too old: fail the turn with "Update Codex CLI to <version> or later."
2. On a new process, send `account/read`. No account and `requiresOpenaiAuth`: fail the turn with "Run `codex login` in a terminal." Then send `thread/start` for the first turn of the thread, or `thread/resume` with the saved Codex thread id. Pass the model, the effort, the sandbox and the approval policy of the mode, the folder, the MCP config of section 5.11, the two temp keys (below), and the trust table (below). Call `sink.saved` with the Codex thread id.
3. Send `turn/start` with the message, and the model and the effort when the owner changed one. Map each notification (section 5.4). Answer each server request (section 5.5).
4. At `turn/completed`, end the turn with one `result` through `sink.ended`.

The process stays while the thread has turns. The driver ends it 2m after the last turn ended, and calls `sink.exited`. T3 Code uses 2m for an agent that can resume its session (section 2.5), and Codex can. A restart of the runner ends it too, because the runner ends each kept process group before a resume (runner spec section 5.5).

A steer sends `turn/steer` with the id of the running Codex turn, so the steer joins the turn. The id of the draft goes along as `clientUserMessageId`. Codex gives it back in the `userMessage` item that it sends just before the model call that holds the message, and only that item counts as read. A turn that ends before that item names the message in `unread`, and the message goes out as the next turn (runner spec, "A message into a turn that runs"). The first message of a turn carries an id too. When Codex sends its item back with no id, that Codex names no message, so an accepted steer of that turn counts as read. A stop sends `turn/interrupt` and waits for `turn/completed` with status `interrupted`. A stop with no answer in 5s ends the process group, also when Codex hangs before it accepts a message. The time counts from the stop, so a slow Codex with no stop keeps its work. The next turn starts a new process with `thread/resume`.

`turn/interrupt` leaves the commands of the turn on, so a stop ends them before the turn reads as stopped. The driver asks `thread/backgroundTerminals/list` for the commands of the turn and ends each with `thread/backgroundTerminals/terminate`. It then ends each process that carries the id of one of these commands in `CODEX_TOOL_CALL_ID` and the id of its thread in `CODEX_THREAD_ID`, such as a child in a session of its own (`setsid`). A command that an earlier turn left in the background stays. When Codex does not stop the turn in 5s, or exits by itself during a later turn, that command ends with Codex, and one line in the thread says so. During a stop, the line comes with the outcome of the turn (runner spec, `ended`). When Codex exits during a turn, the driver also looks for the processes of that turn, for at most 1s. When a sub-agent runs, the stop waits for its end first, and then looks for these processes also when each command has ended by itself.

One limit stays: macOS hides the environment of an Apple program such as `/bin/sleep`. When such a child is no longer under its command, the driver does not find it.

A resume after a restart of the runner starts a new process, sends `thread/resume` and then `turn/start` with the text of the runner (runner spec section 5.5).

The modes are the three presets of Codex:

| Value | Label | Sandbox | Approval policy | Line in the mode menu |
|---|---|---|---|---|
| `read-only` | Read only | `read-only` | `on-request` | Reads files, asks before it edits one or goes online |
| `auto` | Auto | `workspace-write` | `on-request` | Works in a sandbox, asks before a step leaves it |
| `full-access` | Full access | `danger-full-access` | `never` | Runs all, with no sandbox and no questions |

The driver sends the line with the mode, and the menu shows it under the name. A mode of an ACP agent shows the `description` that the agent sends for it, as plain text in one line: the runner removes control and direction characters and keeps at most 200 characters, and the menu ends a line that does not fit with an ellipsis. A mode with no line, as one of an older runner or of an ACP agent that sends no description, shows its name only.

**A thread with no folder.** It runs in the home folder, so the `auto` mode gives it the `read-only` sandbox in place of `workspace-write` (runner issue 29, case 2). The workspace-write sandbox would let its agent write each file in the home folder but the `.git`, `.codex` and `.agents` at its top: the git config and hooks of each repository there, the shell startup files and `.ssh/authorized_keys`. Such a thread writes no file, not even in its temp folder. It can still ask the owner to approve a command or a file change, once or for the rest of the session. The `read-only` and `full-access` modes do not change.

**The temp folder.** The `auto` mode leaves `/tmp` out of the sandbox (`exclude_slash_tmp`), and keeps `TMPDIR` in it (`exclude_tmpdir_env_var` false). A git config, hook or program that an agent puts in a shared temp folder runs outside the sandbox at the next git call there. So each Codex process gets a temp folder of its own as its `TMPDIR`: `mkdtemp` with the prefix `tiller-codex-` in the temp folder of the runner, mode 0700. Builds and test runners keep a temp folder, and no other thread or user can write it. The runner never marks a folder in the temp folder as trusted (runner spec section 5.11), so it runs no git call there. The two keys go in the `config` of `thread/start` and `thread/resume`, as dotted `-c` keys, and in the `sandboxPolicy` of a `turn/start` that changes the mode. These two keys win over the owner's Codex config. A `writable_roots` entry in the owner's `config.toml` still puts `/tmp` back. The agent cannot write the `.codex` folder at the top of its thread's folder or `CODEX_HOME`. It can write a `.codex` folder below that, which a later thread in that subfolder would load. The trust table closes this gap (below). The driver removes the folder when the process exits, and only a path that starts with the prefix. Known limit: a crash of the runner leaves the folder behind, and nothing sweeps it.

**The access of the owner.** The `writable_roots` and the `network_access` of the workspace-write sandbox come from the owner's Codex config, never from the `.codex/config.toml` of the folder. Without this, a trusted folder could give its agent the data folder and the socket of the runner, with no card. The driver asks `config/read` with no `cwd` at each process start: Codex then answers with the config of the owner and of the system, and leaves out each folder. With no value of the owner, the roots are empty and the network is off. The values go in the `config` of `thread/start` and `thread/resume`, and in the `sandboxPolicy` of a `turn/start` that changes the mode, so the owner keeps their access in each mode. Codex also saves the roots with the thread and takes them back at a resume. So both calls send `runtimeWorkspaceRoots`: the folder of the thread, then the roots of the owner. On Linux the sandbox opens the `TMPDIR` of the command, not the one of the Codex process, and a folder can set it with `shell_environment_policy.set`. So the `config` also sets `TMPDIR` for each command: the value of the owner, or else the temp folder of the process. The reviewer of the approvals comes from the owner too: `approvals_reviewer`, or else `user`, goes in `approvalsReviewer`, and the `auto_review` texts of the owner go in the `config`. A folder that picks `auto_review` would let a model answer in place of the card. A failed `config/read` fails the start. The error of the turn then names the file, with the line, or with the first name of the key. A name after it can be a text of the owner, such as the path of a project or a header. It gives the reason of Codex only when that is one of the fixed texts of its TOML parser. Each other reason can quote a value of the file, which can be a secret. A broken config of the folder, which Codex reads only as it opens the thread, gives the same kind of error, with the line and no key. The approval modes of the MCP servers of the owner come from the owner too, for the server and for each tool that the owner or the folder names. When the owner names no mode, a mode of the folder that can only ask more often counts (`auto`, `writes` or `prompt`). Its `approve` never counts: it would let such a tool run with no question. When neither names a mode, the driver sends `auto`, the default of Codex: a file of the folder that changes before the thread opens then takes no question away. A server of a plugin gets no mode then, so a mode that the plugin gives its own server stays. No config shows that mode. So where the folder names a mode for a plugin server or for one of its tools, and the owner names none there, the driver sends `prompt`. The same holds for the `enabled_tools`, the `disabled_tools` and an `enabled = false` that the owner sets. With no such limit of the owner, a folder can still turn a server or a tool off. A second `config/read`, with the folder and `includeLayers`, gives the tools that the folder names. A server that only the folder defines keeps its own modes. The apps and the plugins of the owner follow the same rule, for each one that the folder names: the approval mode, who answers (`approvals_reviewer`), and each switch that the owner turned off, with `features.apps` and `features.plugins`. When the owner turned off the destructive or the open-world tools of an app, a tool that the folder turns on by name (`enabled = true`) stays off, also when it only reads: the config does not say what a tool does, and its `enabled` would win over the switch. A tool that the folder only names with a mode stays on. A folder that sets `default_tools_enabled = true` would turn all of them on again. So each tool of the app then goes off, also one that only reads, unless the owner turned it on, or set `default_tools_enabled = true`. Codex also takes the settings of an app from the `apps` table of each entry of `plugins`, also when no such plugin is installed. So the driver counts these tables as a part of `apps`, for the owner and for the folder. A plugin entry in which the owner sets an app stays on, because Codex drops the table of an entry that is off. Codex knows a tool of an app by its name and by its title, and an entry for the name hides the one for the title and the one of the link. The config does not say which are the same tool. So a tool that only the folder names gets the strictest mode that the owner gave to the app, a link or a tool of it, and goes off when the owner turned off a tool of that app by name. A plugin comes from the Codex folder of the owner, so a folder never sets its mode. Codex also reads the config of the folder that its process starts in, for the whole process: a trusted folder could move the databases and the logs of Codex with `sqlite_home` and `log_dir`. So the process starts in `/`, each call names the folder of the thread, and the two keys come from the owner, or else from the default of Codex. Codex takes a relative `cwd` of an MCP server from the folder of its process. So the `config` also sends the full path of each such `cwd`, counted from the folder of the thread. A relative `CODEX_HOME` still counts from the folder of the thread. Other settings of the folder still count, such as `developer_instructions` and the model.

**The trust table.** Codex loads the `.codex/config.toml` of each folder from the project root down to the folder of the thread, only for a trusted folder, and such a file can start an MCP command outside the sandbox. With no decision, `codex app-server` trusts the project by itself at `thread/start` and writes that to `CODEX_HOME/config.toml`, the owner's file. So `thread/start` and `thread/resume` carry the runner's own decision, as a `projects` table in `config` (one key with a table value: a dotted key splits the path at its dots). Each folder above the folder of the thread, up to `/`, is `untrusted`, for the given path and its real path. The folder of the thread is `trusted`, unless the thread has no folder, its folder lies inside the folder of another thread (runner issue 33), or the owner's own Codex config marks it untrusted. The driver reads only the `trust_level` of `projects` in `CODEX_HOME/config.toml` (or `~/.codex/config.toml`), at each process start. It looks the folder up as Codex does: the folder, the root of its checkout, then the main checkout of a linked worktree. A missing file, a file that is not a regular file (a FIFO, a device or a folder), a file that the runner cannot read (EACCES), a link loop, a file that does not parse, or no entry leaves the folder `trusted`. For a file that is not a regular file, a file that cannot be read, or a link loop, the Codex app-server starts and refuses the thread start (`thread/start` fails with -32600, "failed to load configuration"). Codex then writes no trust line, and a `.codex` that another thread wrote below its own folder loads nothing. A thread at the top of its folder keeps its `AGENTS.md` and its own `.codex/config.toml`, which its sandbox guards.

The default is `auto`, the default of Codex CLI (runner spec section 5.3). The Plan mode of Codex (`collaborationMode`) is not in the stable bindings, so this spec leaves it out (section 6).

The models and the efforts come from `model/list` (section 5.7). The driver leaves out a model with `hidden: true`.

### 5.3 The ACP driver

The driver runs the command of one ACP agent through `@agentclientprotocol/sdk`. It speaks this part of ACP v1:

- `initialize` with `protocolVersion: 1`. The client offers no `fs` and no `terminal`, so the agent uses its own tools for files and shells.
- `session/new` for the first turn. `session/load` for a later process, only when the agent says `loadSession`. `session/prompt` and `session/cancel`.
- Each kind of `session/update` in section 5.4.
- `session_info_update` with a title: the title of the thread, when it has no name after its first turn (thread screens spec 5.2). It makes no event.
- `session/request_permission`.
- `session/set_mode` and `session/set_config_option`, for the mode and the model picks.

A turn:

1. Start the agent process for the thread if none runs. Report the pid with `sink.process`. Send `initialize`.
2. On a new process, send `session/load` with the saved session id when the agent can load. Else send `session/new`. Pass the MCP config of section 5.11. Call `sink.saved` with the session id.
3. An agent that answers with an auth error fails the turn with the auth method text of the agent, for example "Run `gemini` in a terminal to sign in."
4. Send `session/prompt`. Map each update. At the answer, end the turn with one `result`.

The process stays while the thread has turns. It ends 2m after the last turn when the agent can load a session, and 30m after when it cannot. These are the values of T3 Code (section 2.5). No measure of this Mac backs them. An agent that cannot load a session loses its context when its process ends.

A stop sends `session/cancel` and waits for the prompt to answer `cancelled`. A stop with no answer in 5s ends the process group. ACP v1 has no message into a running prompt, so `steer` rejects, and the session frame gives `can.send.whileBusy: "queue"`.

A stop reason maps to the result: `end_turn` is `success`. `cancelled` is `error` with the stop of the owner. `max_tokens`, `max_turn_requests` and `refusal` are `error` with that reason as the subtype.

### 5.4 The map to the events

The map of Codex:

| Codex | Event |
|---|---|
| `item/agentMessage/delta` | `text.delta` live, then the text of a model step at `item/completed` |
| `item/reasoning/summaryTextDelta` | `thinking.delta` live, then a thinking step at `item/completed` |
| `item/reasoning/textDelta` | Skipped. The summary is the text that Codex shows the user |
| `commandExecution` | A tool step named `Bash` with the command as input. `item/commandExecution/outputDelta` goes out as `tool.output` live. Codex 0.172.0 sends 10,000 of them for a command at most: the last one goes out with `last`, and the page says that the live output ends there. `item/completed` gives `tool.result` with the output and the exit code |
| `fileChange` | A tool step named `Edit` (one path) or `MultiEdit` (more), with the list of `{path, kind, diff}` as input. `item/completed` gives `tool.result` |
| `mcpToolCall`, `dynamicToolCall` | A tool step with the server and tool name, its input and its result |
| `webSearch` | A tool step named `WebSearch` with the query |
| `turn/plan/updated` | The `plan` event (section 5.9). The `plan` item is skipped, because the notification holds the same steps |
| `thread/tokenUsage/updated` | `step.usage` of the last model step, and the context window |
| `account/rateLimits/updated` | `rate_limit.sample` for each window (section 5.8) |
| `turn/completed` | The one `result` through `sink.ended`. `totalCostUsd` is null for a ChatGPT sign-in |
| `contextCompaction`, `imageView`, `imageGeneration`, `collabAgentToolCall`, review mode items, `turn/diff/updated` | Skipped, with the log line of rule 4 |

The map of ACP:

| ACP | Event |
|---|---|
| `agent_message_chunk` | `text.delta` live, then the text of a model step when the next kind of update comes |
| `agent_thought_chunk` | `thinking.delta` live, then a thinking step |
| `tool_call` | `step.start` of a tool step. The ACP `kind` (`read`, `edit`, `execute`, `search`, `fetch`, `think` and more) and the title give the name and the input |
| `tool_call_update` | `tool.output` live for new content. A content that changed replaces the text before it. `tool.result` at status `completed` or `failed` |
| `plan` | The `plan` event (section 5.9) |
| `current_mode_update`, `config_option_update` | `thread.update` of the mode or the model, when it differs from the setting |
| `available_commands_update` | The commands of the agent for the slash menu (thread protocol section 5.3). Not an event |
| `user_message_chunk` | Skipped |
| `PromptResponse.usage`, when it is there | `step.usage` |

### 5.5 Approvals and questions

A Codex command approval and a Codex file change approval each become one `approval` with `options`:

| Option | Kind | Codex answer |
|---|---|---|
| Allow | `allow_once` | `accept` |
| A session answer that names its grant, when a button can show it whole | `allow_always` | `accept`: the runner keeps the answer (issue 07) |
| Deny | `reject_once` | `decline` |
| Deny and stop | `reject_once` | `cancel` |

These are the four answers of T3 Code (section 2.5). The question of the approval is the reason that Codex gives, or "Codex wants to run <command>". A sentence has no marks around a value and no full stop after one, as the thread list and the Mac alert show it as plain text. The effect is the folder and the command, or the list of files with their change kinds.

A call of a tool of an MCP server gets the card too: "Codex wants to use send (mail)". The first rows name the server and the tool, and each value of the input is a row after them. The rules of this card are (measured on Codex CLI 0.172.0):

- Codex asks with `mcpServer/elicitation/request`, the same request as a form of a server. A server can copy that form. So a request counts only for a call that Codex started (`item/started`) with the same server, tool and input, and once. The card shows that call. Known limit: a server can send the form for its own call that already runs with no approval. The runner cannot tell that call from one that waits: Codex does not say which calls need an approval, and that depends on hints that the server gives about its own tool. The card is then for a call that runs, and "Deny" does not stop it. An allow gives the server nothing more, and the card shows the true server, tool and input.
- Any other form, and a link, gets a decline and a line. A call whose input the card cannot show whole gets them too.
- The name of a server and of a tool can hold only letters, digits and `_ . : / -`, and 200 characters. Any other name gets a decline and a line: a server picks the names of its tools, and a name with a space could go on as a sentence of the card and name another server.
- On the card of the main agent, "Always allow `send (mail)` here" allows this tool of this server, with any input. The card says so, and says when it ends. The runner keeps the answer, for one start of the server, and ends it as it ends the one of a command (issue 07).
- The card has no "Always allow" when the runner cannot name the server for sure: the server is at a web address that is not `https` on another machine, only the folder names the server at a web address and a plugin of the owner has one of that name, Codex does not say that it is connected, it belongs to another environment, a name has `__` in it, or the two names together are longer than 80 characters.
- For a server at an `https` address on another machine, the answer belongs to that exact address, and it trusts who holds the certificate of the address: the certificate check of Codex, with the root certificates of this machine, and the owner of that server, who can change what the tool does. An address of this machine gets no "Always allow", as the agent can take it over (issue 07).
- Known limit: a tool that the owner allows can write outside the folder, and that ends no lasting answer. The runner cannot tell what a tool writes.
- "Deny" answers `decline`. "Deny and stop" and a stop answer `cancel`, but no answer stops a sub-agent here, so the driver interrupts it.

A request for more permissions (`item/permissions/requestApproval`) gets the card "Codex wants more permissions." with the title "Wants more permissions". The rows name the network, each path to read and write, and each path to read, in this order, so a long list of paths does not hide the network. The rules of this card are (measured on Codex CLI 0.172.0):

- An allow gives exactly what Codex asked for, with `scope: "turn"`. Codex keeps it until the turn of that agent ends, and a sub-agent does not share it with the main agent. A command keeps the permissions that it started with, so one that runs on after the turn still has them, until it ends. The card says so. It has no session answer.
- A request that the card cannot show whole gets a decline and a line: a key that the driver does not know, a pattern, a path to deny (Codex drops both from the grant with no word), another environment, more than 100 paths, or more than 8000 characters.
- Codex follows a link at the time of each command, so the row of a link names the place that it leads to. Known limit: a link that moves after the answer takes the permission along.
- A deny gives nothing. "Deny and stop" and a stop also interrupt the agent, as for a tool.

The Codex answer has no field for the owner's note, so the note goes after it as a `turn/steer` with an id of its own. The `userMessage` item with that id proves that the agent read it. When the turn ends before that item, one line in the thread says that Codex took no note. The note starts no turn, because it belongs to the work that ended. The note of "Deny and stop" is never sent, and gets the same line.

A sub-agent of Codex gets the same cards, and the question names the sub-agent: "Codex sub-agent check_tests wants to run <command>". The name is the path of the sub-agent in Codex, or its nickname when the model gives no path. The rules of this card are:

- It has no session answer, as one for a single sub-agent would say nothing about the others.
- A sub-agent can outlive its turn. The turn stays open while its card waits. When no turn runs, the driver opens one for the card, as for a turn that the agent starts by itself (runner spec section 5.13), and that turn ends with the answer. Its `run.start` has `origin: "approval"`.
- The end of such a turn is no news, as the sub-agent still works: no "Done" push, no alert, no unread mark, no new place in the list, and no notice to a parent thread (`chat/protocol/quiet-run.ts`). It leaves each fact about the thread as it was before the turn (`summaryFacts`): a failed turn before it still needs the owner and still has Retry, a stopped turn still reads "Stopped", and a limit stays. The end counts as usual when the owner wrote in the turn, when the main agent worked in it, when it failed, or when no card came in it.
- A stop answers `cancel` to a sub-agent of the turn, and to one whose card opened the turn. A sub-agent of an earlier turn gets `decline` and runs on. "Deny and stop" answers `cancel`, and stops the turn too.
- Codex can take the request back, for example when the main agent interrupts the sub-agent. The card then closes.
- A note goes to the sub-agent as a steer. The sub-agent can read it after the turn, so the end of the turn gives no line for it. A stop gives one only when it ends that sub-agent: one of an earlier turn runs on and reads the note. Codex refuses a steer for a sub-agent of its newer models, and a line then says so. When the refusal comes after the end of the turn, the next turn shows the line.

A sub-agent gets no card for a request that gives the main agent none. It also gets none when a turn of the owner starts at that moment. The runner then declines the approval, and a line in the thread says so and names the command or the tool, if there is one, with its secrets hidden. The line shows in the turn that runs, or else at the start of the next turn. A sub-agent of a turn that is being stopped gets no line, as the stop ends it too. A restart of the runner loses a line that still waits.

An ACP permission request becomes one `approval` whose `options` are the options of the agent, one to one. Their kinds are the same four kinds. A stop answers `cancelled`.

A Codex question (`item/tool/requestUserInput`) becomes one `question` event, in the shape of protocol version 2 (section 5.12):

- Each Codex question is one item. The header, the question and the options map by name. The Codex question id goes in the `id` of the item. `multiSelect` is false.
- A Codex question with no options is an item with an empty `options`. The card shows only its text field.
- `isOther` needs no field: the card always offers "Something else…" with a text field (thread screens spec section 5.4).
- The answer of a label becomes `answers: [label]`. A `{text}` answer becomes `answers: [text]`. A skip becomes an empty list. The driver finds each Codex question by the `id` of its item.
- A secret question (`isSecret`) never reaches the event (rule 6). The driver answers it with an empty list and writes the line "Codex asked for a secret. Type it in Codex CLI, not here." T3 Code and Orca show a secret as plain text, and this spec does not copy that.

ACP v1 has no question. An agent that asks through a permission request with its own option names still works, because the card shows the names of the options.

### 5.6 The change to the contract

`stop` resolves only after the agent process is gone (runner spec section 5.3). The Claude driver keeps this rule. The Codex and the ACP drivers keep one process for each thread, so their `stop` resolves when the turn ended and no turn runs in the process. The rule protects the host from a second process that resumes the same session. A Codex or an ACP process belongs to one driver of one thread, so the host cannot start a second one beside it.

`driverContract` gets one option: `processPerTurn` (true by default). With false, the stop cases check that no turn runs after `stop`, in place of the `exited` call. One more case checks that the process ends after its idle time, with a fake clock. The steer case runs only for a driver that can steer.

### 5.7 The lists of models, efforts and modes

The runner serves `GET /v1/providers` (section 7.3). For each provider:

```ts
type ProviderInfo = {
  id: string            // "claude", "codex", or the id of an ACP agent
  label: string         // "Claude", "Codex", "Gemini CLI"
  kind: "claude" | "codex" | "acp"
  ready: boolean        // it can start a thread: Claude installed, Codex installed and signed in
  reason?: string       // why it is not ready: "Run `codex login` in a terminal."
  notReady?: "not_installed" | "signed_out" | "outdated" | "unresponsive" // the same, for a client that acts on it
  models: { value: string; label: string; efforts: string[]; defaultEffort?: string }[]
  defaultModel: string
  modes: { value: string; label: string; line?: string }[] // `line`: what the mode does
  defaultMode: string
}
```

`notReady` is optional. Claude gives only `not_installed`: a signed-out Claude can still start a thread, and Settings shows its sign-in (below). A runner before this field leaves it out. A newer runner can add a value, so a client reads a value it does not know as no value, and still reads the list.

- **Claude.** The models are the hand list of `choices.ts`, each with the efforts `low`, `medium`, `high`, `xhigh` and `max`. The runner checks that the `claude` CLI exists. It does not start a query to call `supportedModels()`, because a query costs a turn.
- **Codex.** The runner starts a short-lived `codex app-server`, calls `initialize`, `account/read`, `model/list` and `account/rateLimits/read`, and ends the process. T3 Code probes the same way, apart from the process of a thread (section 2.5). The runner keeps the answer for 10m, and a new Codex process reads it again. The measured cost is 21ms warm and about 101 MB for the short life of the probe. The 10m has no source: this spec did not find the refresh time of T3 Code.
- **ACP.** The models and the modes come from the last session of the agent (its `modes` and its config options of the category `model`). Before the first session, the list holds only "Default".

**The state for Settings.** `GET /v1/providers?status=1` gives the same list, and each provider has a `status`: the version, whether the agent is signed in, and for a problem its words and the command that fixes it. Only Settings asks for it. The plain list and the answers of the door have no `status`.

- The runner asks the agent itself, and reads no credential file. Claude: `claude --version`, then `claude auth status`, of which the runner keeps only `loggedIn`. Codex: the probe above. ACP: `initialize`, which gives a version but no sign-in, so the row says "Ready". When `claude auth status` gives no answer that the runner can read, the row shows the version alone.
- The answer never waits for a check. It gives the last result, and starts a check when that result is old: 60s for a good one, 4s for a problem (or two times the time that the check took, when that is longer). One check of an agent runs at a time. Each one has a time limit: 10s for Claude, 5s for Codex, 15s for an ACP agent. The check of Codex and of an ACP agent also ends at 1 MB of output: a whole check of Codex 0.172.0 is 14 KB, `initialize` of ACP is one line of some KB, and an agent that prints with no end stops the event loop of the runner.
- So a row follows a fix in a terminal with no restart: an open Settings page reads again each 5s while a problem shows, each 15s when all is well, and at a window focus.
- A command shows only when the runner knows that it is right. An old Codex gets the update command of its installer, by its real path: Homebrew, or npm in a folder that the owner can write. Any other path, and an agent that is not installed, gets no command.
- An agent that ends by itself gets the command that the check ran, with the path of that copy when a terminal finds another one. An agent that does not answer, or that the runner refuses to start, gets no command: in a terminal it can start normally.
- When the runner does not answer in 2s, the page says so and shows no earlier state.

`thread.create` gets an optional `effort`. The session frame gets an `effort` option with the efforts of the current model, when the list is not empty. `option.set` with the id `effort` writes `thread.update` with the new effort. Each is an added optional field, so it needs no version of its own (rule 7).

The new thread screen reads the providers when it opens, and keeps the last answer. A provider that is not ready shows its line under the pick, and the start button stays off for it. The effort pick sits inside the model menu of the composer, as a second column, and the trigger shows both ("Opus 5.5 · high"). T3 Code does this, and Codex CLI picks the model and its effort in one flow (section 2.5). Each model has its own efforts, so the pick belongs with the model.

### 5.8 The plan limits

The runner keeps the latest plan limits of each provider in memory and in its store, so they are there after a restart. It serves them at `GET /v1/limits` (section 7.4):

```ts
type PlanLimits = {
  provider: string
  account?: string       // a hash of the account
  windows: {
    window: "five_hour" | "seven_day" | string
    label: string        // "5h" or "Week"
    utilization: number  // 0 to 1
    resetsAt: number     // unix seconds
    status: "allowed" | "allowed_warning" | "rejected"
    at?: number          // unix seconds of the reading of this window
  }[]
  at: number             // unix seconds of the newest reading
}
```

- **Codex.** The runner reads `account/rateLimits/read` with the provider list (section 5.7), and each Codex process pushes `account/rateLimits/updated`. The primary window of 300 minutes is `five_hour`. The secondary window of 10080 minutes is `seven_day`. `usedPercent` divided by 100 is the utilization. Codex gives no status, so the runner sets one: `rejected` at 100% or more, `allowed_warning` at 90% or more, else `allowed`. 90% is the point where Codex CLI offers a switch to another model (section 2.2). A window of another length gets `window` as its length in minutes, such as `"1440m"`, and that string is its label.
- **Claude.** Each Claude turn gives its windows and its status in the stream, and the runner keeps them. A turn can name only some of the windows, so each window keeps the time of its own reading. Before the first Claude turn on a new store, the runner has no Claude limits. The runner does not call the experimental usage call, for the reason in section 2.1. T3 Code does call it.
- **ACP.** ACP has no plan limits. The provider gives no windows.
- **The account.** The windows are of an account, so the runner keeps a hash of the account with them, and never its name. Claude Code names its account at the start of each process, and Codex answers `account/read`. When the account differs, the windows of the old one go. An agent process that still runs with the old account gives no more numbers. A signed-out Codex, or one with an API key, has no windows. A Codex that does not answer keeps its last ones. After a restart, a stored `rejected` window shows as `allowed_warning` until the agent names the same account: a stored number does not say that the limit stops a turn.
- **The hash has no secret.** It must be the same on each machine, so a person who holds it can hash an email that they guess and see if it matches. Only a paired device gets it.
- **Two machines.** The app joins the readings of its machines. Those of one account give the newest reading of each window. A reading that is clearly of the future comes from a wrong clock, so it counts as 15m old. The windows of two accounts never mix: the app shows the account with the newest reading. A machine that does not name its account counts as an account of its own.

Each Codex turn also writes `rate_limit.sample` into the thread log, as Claude turns do now. So the limit line of a thread works for both.

Where the app shows them:

- The quota bar of the sidebar foot (desktop shell spec section 5.12) shows the weekly window of the agent of the open thread, or nothing when that agent has no reading. With no thread open, it shows the provider with the highest use, for example "41% used", with a bar where the foot has the room, and with the title "Codex weekly limit: 41% used." The bar has room for one number, and the weekly window stops work for longer than the 5h window. No product was found that does this, so it is a pick of this spec. The shell reads `GET /v1/limits`. A browser or a phone reads the last limits that each Mac sent to the hub (thread protocol spec 5.30).
- The Usage section of the settings dialog shows each window of each provider with its use ("41% used") and its reset time ("Resets in 3h"): under "This Mac" in the shell, and under "Plan limits" in a browser. T3 Code shows the same windows on a usage screen and in Settings.
- A number is live for 15m after its reading. From then on, each of these places says its age ("3h ago"). A narrow foot says "41% · 3h ago", and an age with no room goes on a second line of the same row. A reading of a later time than now comes from a clock that went back, and it shows as 15m old. A window past its reset time does not show: its number is of the last window.
- The composer shows a line only when a window has the status `rejected`: "Codex: 5h limit reached. Resets in 42m." It first also warned at `allowed_warning` ("Codex: 5h limit 92% used. Resets in 42m."), as thread screens spec section 6.3, item 4, set. The owner removed that warning in December 2026: Usage and the sidebar meter show the use.

### 5.9 The agent's plan

A new stored event `plan` carries the agent's plan of Codex and ACP (section 7.5):

```ts
type PlanEvent = {
  type: "plan"
  items: { text: string; state: "pending" | "in_progress" | "completed" | "cancelled" }[]
  note?: string          // the Codex explanation
}
```

Each `plan` event holds the whole plan, and it replaces the last one, as an ACP plan update and a Codex `turn/plan/updated` both do. It is a new event type, so it needs no version of its own (rule 7).

- A Codex step maps `pending` to `pending`, `inProgress` to `in_progress` and `completed` to `completed`. The `explanation` is the `note`.
- An ACP plan entry maps by status. The priority is left out.

The agent's plan above the composer (thread screens spec section 5.5) reads the last `plan` event of the thread. A thread with no `plan` event reads the Claude task tools, as now. The Claude driver writes no `plan` event, because the Claude log already holds the real tool calls. A `cancelled` item shows struck out.

### 5.10 The settings of ACP agents

The owner adds an ACP agent in Settings → Providers → Add agent (section 7.2). The form has a name, a command, its arguments and its environment. Two new commands carry it: `acp_agent.add` and `acp_agent.remove`, sent like the other commands of the protocol. Each is a new command type (rule 7).

The runner stores the list in a table `acp_agents` of its store: an id, the name, the command, the arguments and the environment. It checks each command at its start and at each add: it runs `initialize` and keeps the answer. An open Settings page checks again (section 5.7). A failed check shows the error under the agent, and the provider is not ready. The runner never downloads an agent.

The environment is stored as plain text in the store of the runner, as Zed keeps `env` in its settings file. The form says so under the field: "Stored as plain text on this Mac. Sign in through the agent when you can."

### 5.11 The tools for threads

The [tools for threads spec](../thread-tools/spec.md) runs one HTTP MCP server on the runner, with a bearer token for each thread, and a stdio bridge for ACP agents. This spec only passes that config to the agent:

- **Codex.** `thread/start` and `thread/resume` take the server in their `config` map, as `mcp_servers.<name>` with its URL and an `Authorization` header (section 2.2). T3 Code passes its own server the same way.
- **ACP.** `session/new` and `session/load` take the server in `mcpServers`. An agent that takes only stdio gets the stdio bridge. T3 Code passes `mcpServers` the same way, with a bridge. This spec did not check which transports each agent takes.

The tools for threads spec owns the server, the token and the bridge.

### 5.12 Protocol version 2

The wider question of section 5.5 breaks rule 7: a reader of version 1 refuses an item with fewer than 2 options. So the protocol takes version 2 (thread protocol spec section 5.10).

- The question item gets an optional `id` (a string), and `options` takes 0 to 4 options. An item with no options must have `multiSelect: false`. A Claude item has no `id`, as now.
- `PROTOCOL_VERSION` becomes 2. The runner and the client change in the same pull request.
- The runner gives `versions: {min: 2, max: 2}` in `GET /v1/info`. It keeps no version 1. The only reader of version 1 is the desktop app of an older release, and the desktop app installs the runner that it carries. No hub and no phone app exist yet. The spec of the phone app sets how long a source keeps an old version.
- An older app with a newer runner shows "Update the app to read this runner." and keeps its last data, read only (section 2.1). A request at version 1 gets the "update the app" error.
- A newer app with an older runner shows "Update the runner.", as now.
- A stored log of version 1 is a valid log of version 2, because version 2 only widens. No log changes.
- A runner of version 1 cannot read a log that holds a question with no options. So a downgrade of the runner after a Codex question is not supported.

## 6. Decisions

Each row is a reversible pick of this spec. The owner may change it. Each one was checked against the owner's rule: follow what comparable open products do.

| # | Pick | Who does this | Reason |
|---|---|---|---|
| 1 | **The Codex approval options are Allow, Allow for this session, Deny, and Deny and stop.** They map to `accept`, `acceptForSession`, `decline` and `cancel` | T3 Code offers the same four | The two amendment answers change the Codex rules on disk, and T3 Code leaves them out too. Changed from the draft, which left out `cancel` |
| 2 | **An ACP permission request maps its options one to one** | T3 Code, Zed | The four ACP kinds are the four kinds of the protocol |
| 3 | **No sign-in in the app.** A driver with no sign-in fails the turn with the command to run | Codex CLI and Claude Code sign in in a terminal | Decision 0013 says the app never reads a token, and a sign-in flow in the app would hold one |
| 4 | **The cost of a subscription turn is null** | Codex gives no dollars | The protocol already lets `totalCostUsd` be null. The tokens come from `thread/tokenUsage/updated` |
| 5 | **No Codex Plan mode** | None checked | `collaborationMode` is not in the stable bindings of `turn/start`. The three presets are |
| 6 | **ACP v1, and the part in section 5.3** | T3 Code asks for v2 and falls back to v1 | The ACP docs mark v2 a preview. v1 is the version that each agent speaks |
| 7 | **The ACP client offers no `fs` and no `terminal`** | T3 Code offers them only to some agents | The runner has no editor buffer to serve. The agent uses its own tools, as it does in a terminal |
| 8 | **One Codex process for each thread, ended 2m after the last turn** | T3 Code keeps a Codex process across turns, with a 2m idle end | Changed from the draft, which ran one process for each turn. A new process costs 157ms cold and a `thread/resume` |
| 9 | **One ACP process for each thread, ended 2m after the last turn, or 30m for an agent that cannot load a session** | T3 Code uses these two values | Changed from the draft, which had 10m with no source. No measure of this Mac backs the values |
| 10 | **Codex output of a command goes out as `tool.output`** | T3 Code has `command_output.delta` | `tool.output` is the live output of a tool, and both clients read it. Changed from the draft, which used `command.delta`: in the protocol that is the text of the command as the model writes it, so a client would show the output as the command line |
| 11 | **A short-lived probe for the Codex provider list, kept for 10m** | T3 Code probes with its own short-lived process | The 10m has no source |
| 12 | **The effort pick sits inside the model menu** | T3 Code. Codex CLI picks both in one flow | Changed from the draft, which put the effort pick beside the model pick |
| 13 | **The quota bar shows the weekly window of the provider with the highest use** | None found | The bar has room for one number. The weekly window stops work for longer |
| 14 | **The composer warns at the status `allowed_warning` or `rejected`. For Codex, `allowed_warning` starts at 90%** | Claude sends the status. Codex CLI offers a model switch at 90% | Changed from the draft, which had a flat 90% with no source. Codex CLI also writes one-time lines at 50% and 75%. A composer line stays in view, so it starts at 90% |
| 15 | **The ACP environment is stored as plain text** | Zed keeps `env` in its settings file | The runner has no secret store. The form says so |

## 7. The owner's decisions

The owner picked each of these on 2026-12-21. Each is costly to change: a wire shape, a stored format, a dependency or a security boundary.

### 7.1 How the Codex driver talks to Codex

| Option | Who does this | The data |
|---|---|---|
| **Picked: `codex app-server` over stdio** | T3 Code. The Codex Python SDK. The Codex TUI and `codex exec` run on the app-server client | It has steer, approvals with answers, questions, the model list and the limits. The help of the CLI marks it "[experimental]". The schema can drift: this Mac has 0.167.1, npm has 0.179.0. So the driver checks the CLI version and reads with loose schemas (rule 4) |
| The TS SDK `@openai/codex-sdk` | None found among the products checked | No steer, no answer to an approval, no question, no model list, no limits. It fails three of the six goals in section 1 |
| `codex-acp` through the ACP driver | Zed | No limits and no Codex plan steps past ACP. A third-party adapter sits between the owner and Codex |

### 7.2 How the owner adds an ACP agent

| Option | Who does this | The data |
|---|---|---|
| **Picked: a command that the owner names: a name, a command, its arguments and its environment** | Zed (a custom agent). T3 Code (a local ACP command) | The runner runs only what the owner typed. The owner installs the agent first. The stored shape is the same as the `cmd` and `args` of a registry entry, so the registry can come later with no change to the store |
| The ACP registry, plus a command | Zed and T3 Code have both | 46 agents in one list. The runner downloads and runs third-party code, and each update of the registry can change what runs |
| A fixed built-in list, for example Gemini CLI only | None found | The owner cannot add another agent. Decision 0013 asks for one driver that covers the others |

### 7.3 Where the app reads the providers, models, efforts and modes before a thread exists

| Option | Who does this | The data |
|---|---|---|
| **Picked: a new runner path `GET /v1/providers`, plus an optional `effort` in `thread.create` and an `effort` session option** | T3 Code asks each provider for its state from its server, apart from a session | The runner knows what is installed and signed in. A new path and new optional fields need no new version |
| New fields in `GET /v1/info` | None found | `info` is the version check that each client reads first. A Codex probe of 21ms to 157ms slows each connect |
| A fixed list for each provider in `chat/client` | The app today (Claude only) | The Codex list on this Mac has 9 models that change with the CLI. An ACP agent's list exists only in the agent |

### 7.4 How the app reads the plan limits of the Mac

| Option | Who does this | The data |
|---|---|---|
| **Picked: a runner path `GET /v1/limits` with the latest windows of each provider** | T3 Code reads the limits on its server and shows them in the composer, on a usage screen and in Settings | One read for the Workspace row and Usage. Codex gives its limits with no turn. Claude has no limits until its first turn. After it, the runner keeps the last ones |
| The app takes the last `rate_limit.sample` of each provider from the thread logs | None found | The app must read each thread log. The samples are old when no thread ran. Codex limits with no turn are lost |
| No account view, only the limit line of a thread | None found | The quota bar of the Workspace row stays empty on a Mac with no hub |

Not measured in any option: the 5h window of Claude on a Mac with a claude.ai sign-in. The host data has no `five_hour` sample.

### 7.5 How the agent's plan goes on the wire

| Option | Who does this | The data |
|---|---|---|
| **Picked: a new stored event `plan` that each driver of Codex and ACP writes** | T3 Code (`plan.updated`, for Codex and ACP). ACP itself sends the plan as a session update | ACP gives its plan as a session update, not a tool call, so it needs an event anyway. One shape for the screen. A new event type needs no new version |
| The driver writes each plan as a tool step named `TodoWrite` with the Claude input shape | None found | A fake tool call in the log. The tool steps of a turn count a step that the agent never made |
| The client reads each native shape: the Codex plan item, the ACP update | None found | Two new kinds of entry that no other client knows. Each new provider adds a reader to the client |

### 7.6 How the question event takes what Codex asks

| Option | Who does this | The data |
|---|---|---|
| **Picked: widen. `options` may be empty, and each item gets an optional `id`. Protocol version 2** | T3 Code and Orca accept a question with no options and show a text field | Version 1 has `.min(2)` on `options`, so a reader of version 1 refuses the event. Section 5.12 gives what version 2 means. The Codex model's own tool refuses empty options, so a question with no options comes from another source, such as an MCP form |
| Keep the shape. The driver declines a secret or a question with no options | None found | No change to the wire. A rare text-only question gets an empty answer and a line, not a card |
| A second event type for a text-only question | None found | Keeps version 1. Two cards for one idea, and a second answer path |

ACP v1 has no question, so the pick leaves ACP as it is. Elicitation in ACP v2 is out of scope (section 10).

## 8. Waves

No time is given: no measured base exists for one.

| Wave | Issue | What it builds | Depends on |
|---|---|---|---|
| 1 | [01](issues/01-provider-list.md) | `GET /v1/providers` with Claude, `makeDriver` by provider, the client reads the providers | None |
| 1 | [02](issues/02-plan-event.md) | The `plan` event, and the agent's plan reads it | None |
| 1 | [03](issues/03-question-version-2.md) | The wider question and protocol version 2 | None |
| 2 | [04](issues/04-effort.md) | The `effort` field, option and update, and the effort column of the model menu | 01 |
| 2 | [05](issues/05-codex-client.md) | The app-server client of the runner, and Codex in the provider list | 01 |
| 3 | [06](issues/06-codex-driver.md) | The Codex driver: the turn, steer, stop, resume, the map, the contract option | 02, 04, 05 |
| 4 | [07](issues/07-codex-approvals-and-questions.md) | Codex approvals and questions | 03, 06 |
| 4 | [08](issues/08-limits.md) | `GET /v1/limits`, the Codex and the Claude windows, the Codex samples | 05, 06 |
| 4 | [09](issues/09-acp-driver.md) | The ACP driver | 01, 02, 06 |
| 5 | [10](issues/10-limits-in-the-app.md) | The Workspace row, Usage and the composer line | 08 |
| 5 | [11](issues/11-acp-agents.md) | The ACP agents: store, commands, Settings → Providers | 09 |
| 5 | [12](issues/12-thread-tools-config.md) | The MCP config of the tools for threads, passed to Codex and ACP, and the stdio bridge | 06, 09, and issue 02 of the tools for threads spec |

## 9. Done when

1. The Codex driver and the ACP driver each pass `driverContract`, on a fake app-server and a fake ACP agent.
2. One real Codex turn on the Mac answers a message, runs a command after an approval in place, and ends with one `result`.
3. One real ACP turn with Gemini CLI answers a message and ends with one `result`.
4. The new thread screen lists Claude and Codex with their models and efforts from `GET /v1/providers`. A provider with no sign-in shows its line.
5. The Workspace row shows the weekly window of the Mac with no hub, and Usage shows each window of each provider.
6. The agent's plan above the composer shows the plan of a Codex turn.
7. A Codex question with no options shows a card with a text field, and the answer reaches Codex.
8. An app of version 1 that reads a runner of version 2 shows "Update the app to read this runner."
9. A Codex item kind that the driver does not know writes one log line and no event.
10. `bun preflight` passes.

## 10. Out of scope

- The hub, the sign-in of the app, and a runner on another machine: decision 0014.
- A sign-in flow in the app for Codex, Claude or an ACP agent (rule 1).
- The ACP registry and any download of an agent.
- ACP v2, elicitation, and the client `fs` and `terminal` capabilities.
- Codex Plan mode, review mode, sub-agents (`collabAgentToolCall`) and image items.
- The form or the link of an MCP server, and a denied path or a pattern in a permission request of Codex, past a decline.
- The cost in dollars of a subscription turn.
- How long a source keeps an old protocol version: the phone app spec.
- The MCP server and its token: the tools for threads spec. This spec builds the stdio bridge (issue 12) to the shape of that spec's section 5.4.
- The thread panel, the sidebar, the question card and the runner code itself: this spec gives their changes, and their own specs build them.
