# Spec: tiller platform - V1

Removed with the agents in code (decision [0022](docs/decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)). This is the spec of the first version, kept as a record. The service, the queue, the time rules and the push channel stay. The specs in [docs/specs/](docs/specs/) hold what the app does now.

Status: approved for now by the owner on 2026-11-27. Changes can still come from the owner's read of the summary.
Date: 2026-11-27

## 1. Objective

Build a self-hosted platform that anyone can install to run their own AI agents.

- The owner defines an agent in one TypeScript file.
- The platform runs the agent reliably: on a schedule, on a webhook, or by hand.
- A web UI shows each run as it happens and gives four controls: cancel, steer, approve or deny, retry.

One installation serves one user, and it has no teams. In this spec, "the owner" is that user. The dated picks and decisions in this spec are design history: the first owner made them for the first installation.

V1 is the platform plus the first agent, the scheduled digest.

Since 2026-12-02 this repository holds the app only. An installer keeps the agents in a project of their own, and the `tiller` command of the package runs that project. `examples/daily-digest` holds the digest as an example project. The owner's project holds the agents that run on the host.

V1 is a success when both of these are true:

1. The digest runs each day with no manual action.
2. The next agent needs only a definition file and its tools. It needs no change to the platform or to the UI.

## 2. Milestones

| Milestone | Content | Known extra work beyond a definition |
|---|---|---|
| V1 (this spec) | The platform and the `daily-digest` agent | None |
| M2 | Event watcher: reads an event from a webhook and acts on it | A public path for webhooks from outside the private network |
| M3 | Long research: a run of 30 to 60 minutes with sources | A web search tool. The Plan and Sources parts of the transcript |
| M4 | Coding agent that opens a pull request | A sandbox. The `claude` child of an agent with a workspace runs in it, with its built-in tools (decision D1 of the M4 spec, changed on 2026-12-04) |

The order was fixed as listed. On 2026-11-30 the owner moved M4 before M2 and M3 (decision D8 of the M4 spec). Each later milestone gets its own delta spec. The delta spec of M4 is `docs/specs/m4-coding-agent.md`. The delta spec of M2 is `docs/specs/m2-event-watcher.md`. The delta spec of the interactive session, which builds on M4, is `docs/specs/interactive-session.md`.

V1 builds every platform capability, also those that the digest does not use (webhook trigger, approvals, steer). Fixture agents in the test suite prove them. See section 13.

## 3. Decisions that this spec builds on

These decisions are made. This spec does not reopen them.

| Decision | Reason |
|---|---|
| One TypeScript service on Bun, next to Postgres, on one always-on machine that the owner operates | The Claude Max subscription needs the Claude Code process. One database holds all state |
| The Claude Agent SDK is the only agent loop, for every agent | It documents resume, steer, approvals and streaming. One loop gives one event format for the UI |
| No workflow engine | The SDK session is the durable unit. The service needs only a job queue with cron |
| Two payment pools, set for each agent by one environment value | `CLAUDE_CODE_OAUTH_TOKEN` uses the plan limits. `ANTHROPIC_API_KEY` uses the monthly API credits |
| Claude only | Owner requirement |
| The UI is React with TanStack, and reads events over SSE | Owner preference |
| The phone reaches the UI over the owner's existing private network | No public tunnel |
| Tools are defined tools and MCP servers. No shell and no sandbox in V1 | Owner requirement |
| State is the full run history plus a small key-value store for each agent | Owner requirement. The design must not block embeddings later |
| A usage budget protects the plan limits that the owner needs for interactive work | Owner requirement |
| Fewer than 10 runs at the same time | Owner requirement |
| UI shape: sidebar and main pane, transcript run view, inline controls with a pinned bar, a phone approval screen, neutral primary colour, blue only for a running state | Settled on a clickable prototype in four review rounds |
| graphile-worker is the job queue and cron | Confirmed on 2026-11-27. Test T12: it ran the cron slots that it missed while it was down |
| Web Push sends the notifications to the phone | Confirmed on 2026-11-27. The payload is encrypted. It needs no account, no extra server and no extra app. See 5.12 |
| The host is a Linux machine with systemd | Confirmed on 2026-11-27. See 5.15 |
| pgvector is the choice for embeddings later. V1 does nothing for it | Confirmed on 2026-11-27. Its README states no step that must happen when the database is created |

## 4. Tested behaviour that the design depends on

Each result comes from a small script that ran once or twice on 2026-11-27. These are single runs, not a reliability measurement.

Versions: Bun 1.4.3, `@anthropic-ai/claude-agent-sdk` 0.3.332, Postgres 17, graphile-worker 0.18.0.

| # | Result | Design consequence |
|---|---|---|
| T1 | Bun can host the SDK. The SDK starts its own native `claude` binary | Bun is the runtime of the service |
| T2 | With the default `sessionStoreFlush: 'batched'`, a hard kill during a tool call left nothing in the store for that turn | The service uses `sessionStoreFlush: 'eager'` |
| T3 | With `'eager'`, the store held every entry up to the tool call. `resume` worked from the store alone | Resume after a crash needs only Postgres |
| T4 | After that resume, the model did not call the interrupted tool again. It said that it could not confirm the result | Each tool with a side effect needs a way to find an earlier attempt. See 5.6 |
| T5 | Text that streamed before the kill was not in the store. The resumed turn wrote the answer again from the start | The live view does not depend on the store for partial text. See 5.4 |
| T6 | A `PreToolUse` hook that returns `permissionDecision: 'defer'` ended the turn with `stop_reason: 'tool_deferred'`. The tool did not run. A new process resumed the session with a hook that returned `allow`, and the tool ran one time. A `deny` reached the model as an error tool result | A run that waits for approval has no process. See 5.7 |
| T7 | The resumed stream first emitted a result with `is_error: true` and `stop_reason: 'tool_deferred_unavailable'`, then the tool result and a normal result. The cause is not known | The service reads the stream to the last result |
| T8 | A pending `canUseTool` callback also held a tool call (tested for 20 seconds) | This is the fallback for approvals. It keeps the process alive |
| T9 | Under a stored account login, `query()` gave the agent about 30 account connector tools, also with `tools: []` and `settingSources: []`. `strictMcpConfig: true` removed them | The service always sets `strictMcpConfig: true` and tests the tool list. See 5.10 |
| T10 | Each query emitted a `rate_limit_event` with a utilization value for the 7-day window. An experimental usage call returned every window | The budget reads the event. See 5.9 |
| T11 | `CLAUDE_CODE_OAUTH_TOKEN` in `env` outranks a stored login. An invalid token gave a 401 with no fallback | The service sets one credential for each run, and nothing else |
| T12 | graphile-worker with `?fill=10m` ran the three cron slots that it missed while it was down, and marked each `backfilled`. Without `fill` it skipped them. pg-boss 12.40.0 skipped its missed slot | graphile-worker is the queue, with `fill` on every cron line |

## 5. Architecture

```
 Browser and phone                     One always-on machine
+------------------+      HTTP, SSE   +--------------------------------------------+
| React UI         | <--------------> | Service (one Bun process)                  |
+------------------+                  |  HTTP API, SSE, webhook route              |
                                      |  Triggers: cron, webhook, manual           |
 Push service  <----- notification -- |  Runner --> Claude Agent SDK --> claude    |
                                      |  Approvals, budget, notifier               |
                                      +---------------------+----------------------+
                                                            |
                                                      +-----v------+
                                                      |  Postgres  |
                                                      +------------+
```

### 5.1 Process model

- The service is one process. It holds the HTTP server, the queue worker and the runner.
- Each live run is one `query()` call. The SDK starts one `claude` child process for it.
- A run that waits for an approval has no child process and uses no tokens.
- Postgres holds all durable state: the SDK sessions, the run history, the approvals, the agent stores, the queue and the usage samples.
- The `runs` table is the source of truth for run state. A queue job only wakes a run.

### 5.2 Modules and build order

| Module id | Responsibility | Depends on |
|---|---|---|
| `foundation` | Config, database access, migrations, the agent registry | none |
| `runner` | The only code that calls the SDK. Session store, event mapping, tool wrapping | `foundation` |
| `runs` | Run records, the run lifecycle, the event log, SSE | `runner` |
| `triggers` | Cron with catch-up, the webhook route, the manual start | `runs` |
| `controls` | Cancel, steer, approvals, retry | `runs` |
| `resume` | Recovery at start, the tool call ledger | `runs`, `controls` |
| `budget` | Usage samples, budgets for each agent, the limits on new and live runs | `runs` |
| `notify` | Notifications to the phone | `controls`, `budget` |
| `web` | The UI | `runs`, `controls`, `budget` |
| `daily-digest` | The first agent | all platform modules |

Build order: `foundation`, `runner`, `runs` with a first slice of `web`, `triggers`, `controls`, `resume`, `budget`, `notify`, the rest of `web`, `daily-digest`.

The runner is one small boundary. A second runner (for example a remote sandbox) can come later behind the same boundary. V1 does not build one.

### 5.3 Run lifecycle

Run states:

| State | Meaning |
|---|---|
| `queued` | The run exists and waits for a free slot or for budget. The prototype has no picture of this state. See assumption A9 |
| `running` | A `claude` process works on the run |
| `waiting` | The run waits for an answer from the owner. It has no process |
| `succeeded` | The run ended with a result |
| `failed` | The run ended with an error. The record names the failed step |
| `cancelled` | The owner cancelled the run, or denied a call and the agent ended |

Rules:

- Each run has a number that counts up for its agent, a trigger (`schedule`, `webhook`, `manual`, `retry` or `ticket`), an input, a title, and at its end a result sentence.
- The agent gives the result sentence, and an optional label, as structured output. The run feed shows the label as a short tag, then the result sentence. Each run has its own line.
- A step is one model turn part (text or thinking) or one tool call. Steps have numbers that count up in the run.
- The service stores each step with its duration, token counts and cost. Per-step cost is an estimate. See risk R8.
- A tool call that fails after its retries ends the run as `failed` at that step. A tool can instead return the error to the model, if its definition says so.
- The service limits the number of live runs. The limit is a config value below 10. The SDK hosting guide gives 1 GiB of RAM for each agent process as a start value, so the limit follows from the memory of the host. See 5.15.

### 5.4 Events and the live view

- The runner maps SDK messages to platform events and appends them to an event log for the run. Each event has a sequence number.
- `GET /api/runs/:id/events` is an SSE stream. It replays from `Last-Event-ID`, then follows the log. A client that connects again gets no gap and no duplicate.
- The service sets `includePartialMessages: true`. Text deltas go to SSE clients at once. Deltas are not in the event log.
- The service keeps the partial text of the current block in memory. A client that connects in the middle of a block gets that text first.
- After a crash, the partial text is lost. The resumed turn writes it again (T5). V1 accepts this.
- A second SSE stream gives the state of all live runs, for the home screen and the sidebar.

### 5.5 Sessions and resume

- The service passes a Postgres `sessionStore` to every `query()` call, with `sessionStoreFlush: 'eager'`.
- The store adapter starts from the Postgres reference adapter in the SDK repository. That adapter is not a package: the code is copied into this repository.
- Each agent has a fixed working directory under the data directory of the service, because the store key derives from `cwd`. The directory is empty.
- At start, the service finds each run with state `running` and resumes it from the store. No user action is needed.
- A stop for a deploy uses the same path: the service interrupts live runs, exits, and resumes them at the next start.
- The queue keeps a job of a killed worker locked for 4 hours. So the service does not wait for the queue to deliver the job again. It releases the locks of earlier workers at start. This is safe because only one service process exists.

### 5.6 Tools with side effects

- Each tool declares its effect: `read` or `write`.
- The platform wraps each tool handler. It records the attempt in a ledger before the handler runs, and the result after it.
- After a resume, the platform tells the model the recorded result of the interrupted call.
- If a `write` call has a start record and no result, its result is not known. A tool can supply a `reconcile` function that finds the earlier attempt. Without one, the run goes to `waiting` and asks the owner if the call must run again.
- A `write` tool never runs two times for one tool call.

### 5.7 Approvals

- Each agent has a policy with one rule for each tool: `auto` (runs alone) or `ask` (asks first). The default is `auto` for `read` tools and `ask` for `write` tools. The agent file can change a rule.
- An `ask` call uses the defer flow (T6): the hook returns `defer`, the service stores the approval, sets the run to `waiting`, and the process ends.
- The approval record holds what the UI shows: the question, the effect in plain words, the labelled fields, the body, and the reason of the agent.
- The tool definition supplies the question, the effect and the fields from the tool input. The model supplies the reason: the platform adds a required `reason` field to the input of each `ask` tool, and removes it before the handler runs.
- Approve: the service resumes the session with a hook that returns `allow`. The tool runs one time.
- Deny: the service resumes with `deny`. The model gets the denial and the note of the owner, and decides how to end.
- The owner can add a note to either answer. The agent reads the note with the answer.
- A wait has no time limit and no cost.
- Several `ask` calls in one turn (checks C1 and C1b, 2026-11-27; this rule is new and is marked for the owner):
  - The SDK keeps only the last deferred call of a turn. On resume, the earlier ones are gone, and the model calls them again with new ids.
  - The hook defers every `ask` call of the turn, and the service stores one approval for each call, with its name and input.
  - The run stays `waiting` until the owner answers every approval of the turn. Then the service resumes one time.
  - On resume, a call whose name and input equal those of an answered approval gets that answer. Each approval is used one time only.
  - A call that matches no approval gets a new approval and a new wait.
  - At the end of the run, an approved call that the model did not make again is marked "not used". The UI shows that mark.
  - No prompt line limits the calls of a turn (the owner, 2026-11-28). The rule above handles several calls. Check C1c: the line "Call at most one tool per message." held in 3 of 3 runs, but a task that asked for parallel calls beat it in 2 of 2 runs. The line would also make `auto` calls run one at a time.
  - Two calls with the same name and the same input in one turn cannot be told apart. They get one answer, used one time for each call.

### 5.8 Cancel, steer and retry

- Cancel: the service interrupts the query and sets the run to `cancelled`. The transcript keeps the partial text and gets an end marker. A cancel of a `waiting` run needs no process.
- Steer: the query runs in streaming input mode. A steer message goes in with priority `next`, so the model reads it when its current tool calls end. The UI shows the message as queued until the model reads it, and the owner can remove it before that.
- A message that the owner writes while the run is `waiting` is the note for the answer.
- Retry from the failed step: a new run resumes a fork of the failed session (`resume` with `forkSession: true`). The transcript marks the earlier steps as reused. The failed run does not change.
- Retry from the start: a new run with the same input and a new session.
- A failed run keeps the kind of its failure: start, init_tools, tool, result, model_api, process or platform. model_api means that the model API answered with an error (a revoked token, a spend cap, a plan limit, an outage). The message is the error text of the API. For a spend cap it is the cap sentence, and the API text is the detail. The UI offers a retry from the failed step only for tool, model_api, process, platform and runs with no kind, because only there can the same input pass.
- When the model gives no valid result (kind result), the failure message is the last text of the model, and the SDK error is kept as the detail. A result of subtype success that is an error keeps its own text as the message, with no detail. The end card shows that text and the first `code` span in it as the command to copy. An agent that cannot do its work says why in a text, with the fix in backticks, and gives no result.
- Both retries have the trigger `retry` and a link to the failed run.

### 5.9 Triggers

Schedule:

- A schedule is a cron expression plus an IANA time zone.
- The queue fires cron in UTC only. The platform registers a UTC cron line for the candidate slots and starts a run only when a slot matches the expression in the time zone of the agent. One run exists for each local slot.
- Each schedule has a catch-up window that is shorter than its period. If the service was down at the slot and starts again inside the window, the run starts at once and its transcript says that it started late.
- If the window has passed, no run starts. The feed shows a missed entry with the reason, for example the time range in which the service was down. A heartbeat record gives that range.

Webhook:

- `POST /hooks/:agent` starts a run, for a sender on the private network. The body is the input, unless the trigger has `select`.
- Each webhook has a secret. The receive steps check an HMAC signature of the body and reject a request without a valid one.
- The receive steps store a delivery id and ignore a repeat.
- A trigger can set `eventHeader`, the name of the header that holds the event name. The receive steps give the event name to `select`. Without the field, `select` gets `null`.
- A trigger can set `select`, a pure function with no I/O. It gets the event name, the body that passed the schema and the time of receipt. It returns the input of the run, or `null`.
- `select` can return the input with a group key, from `withGroupKey`. Runs of one agent with the same key do not run at one time: a later one stays queued until the earlier one ends. The [event watcher spec](docs/specs/m2-event-watcher.md) gives the rules in 5.3.
- `null` gives the outcome `ignored`: no run starts, and no delivery record is stored. The route answers 200 with `{"ignored": true}`.
- `select` runs after the check of the signature and the schema, and before the claim of the delivery id.
- A delivery from the public internet goes to the relay, the Cloudflare Worker in `relay/`. The relay takes `POST /tiller/<agent id>`, checks the signature and puts the delivery in a queue.
- The service pulls the queue over HTTPS. The puller and the route use the same receive steps, so the service checks the signature again. With no relay settings, the service pulls no queue.
- The [event watcher spec](docs/specs/m2-event-watcher.md) gives the outcomes, the retries and the notifications of the puller.

Manual:

- The owner starts a run in the UI: pick an agent and give its input. The definition says if the input is required, and gives its label.

Reminder:

- A reminder is a push or a wake that fires at one set time. The [reminders spec](docs/specs/reminders/spec.md) gives the rules.
- A push sends its text to the phone, and no model runs. It never expires: a late push says how late it is.
- A wake starts a fresh run of an agent with a `reminder()` trigger. The run passes the normal admission and has `trigger_kind = 'reminder'` and `trigger_detail.reminderId`.
- A wake has a catch-up window of 12h. Past it, no run starts, the reminder ends as `missed`, and the owner gets a push.
- The fire task checks the input against the trigger again, as a deploy can change the agent. A wake that fails the check ends as `failed`, starts no run, and the owner gets a push.
- A wake starts at most one run: the run and the `fired` mark commit in one transaction, under a lock of the reminder row. A cancel during the fire waits for the lock, so the two cannot both win.
- The note of a wake goes into the first message of the run, after the prompt, in a marked block. It never goes into a push.

Finding:

- `finding({ kind, atCount, repositories? })` starts a run when a finding repeats. The [findings spec](docs/specs/findings/spec.md) 5.6 gives the rules.
- A report that makes the count of an `open` finding reach `atCount` queues one job for each agent that the finding starts, in the transaction of the report, with the job key `finding:<finding id>:<agent id>`.
- The job checks the finding again, then submits an unattended run with `trigger_kind = 'finding'` and `trigger_detail.findingId`. The run and its row in `finding_trigger_runs` commit in one transaction, under a lock of the finding.
- An agent starts once for a finding until the finding becomes `open` again. A report of a `known` or a `fixed` finding starts nothing, and a finding that the owner marks `known` before the job runs starts nothing.

### 5.10 Usage budget

Sources:

- Plan pool: the utilization values of the plan windows, from `rate_limit_event`. The experimental usage call is an optional second source, and the service must work without it.
- Check C2 (2026-11-27, marked for the owner): the event came once for each query, not once for each turn. It held one window, `seven_day`, as a fraction with two decimals (0.42), under `unifiedWindows.seven_day.utilization`. That field is not in `sdk.d.ts`, and the typed top-level `utilization` was absent. The service reads the typed field first and `unifiedWindows` second. A live test fails if neither holds a value. The usage call also gave the Fable window, but it returned an old copy for up to 2.5 minutes, and sometimes a reduced answer.
- API pool: the `total_cost_usd` of each run. The SDK calls this a client-side estimate.

Rules:

- Each agent has a budget in its file: dollars at API prices for each 7-day window for the plan pool, or dollars for each month for the API pool.
- The platform has one global ceiling for the plan pool: the share of each plan window that all agents together can use.
- Each agent states what happens at its budget: `ask` (the run stops at its next step and asks the owner) or `queue` (new runs wait, and the owner gets a notification).
- At the global ceiling, no plan-pool run starts, and live plan-pool runs stop at their next step and ask.
- If the plan rejects a request, the run pauses and resumes after the reset time of the window.
- The Usage screen shows the plan window, the API credits of the month, and the budget of each agent.

How the platform assigns a share of a plan window to one run (risk R7). Check C2: the value moves in whole-percent steps. It did not move in 4 runs that cost 0.0001 to 0.0086 USD. The owner's own sessions change the same value. So the change of the value during a run cannot measure that run. The owner picked this method on 2026-11-28:

- The budget of a plan-pool agent is a sum of `total_cost_usd` (an API-equal estimate, which the SDK also reports under the plan login) for each 7-day window.
- The global ceiling stays a share of the 7-day window, from the utilization value.

### 5.11 Isolation of the agent process

Every `query()` call sets:

- `strictMcpConfig: true` and `settingSources: []`. An agent with a workspace runs `claude` in the sandbox with `settingSources: ["project"]` instead, so `claude` reads the `CLAUDE.md` and the `.claude` folder of the repository, and no setting of a user or of the host. An agent with no workspace has `tools: []` and gets only the tools in its definition.
- `mcpServers` with the defined tools (in-process, through `createSdkMcpServer`) and the MCP servers of the agent.
- An `env` that the service builds from an allowlist. It holds exactly one credential: `CLAUDE_CODE_OAUTH_TOKEN` for the plan pool or `ANTHROPIC_API_KEY` for the API pool. No other `CLAUDE*` or `ANTHROPIC*` variable passes through.
- A config directory that belongs to the service, so that the child reads no personal Claude Code settings or login.

A test reads the `tools` array of the `system:init` message and compares it with the definition. The run fails at start if the two differ.

### 5.12 Notifications

- The service sends a notification to the phone when a run needs an approval, when an agent reaches its budget, and when a run fails.
- It also sends one notification when a run ends as `succeeded` and its result has `notify: true`. The title is the title of the run, the body is the result sentence, and the URL is the page of the run.
- A passed run that reported one or more findings, each one a repeat, sends no notification, even with `notify: true`. A run with a new or a reopened finding, or with no finding, sends it. The platform holds this rule, so a model cannot break it. The body of a run with a reopened finding starts with "Back after a fix: " (findings spec 5.5).
- The relay puller sends its own notifications, for example when the queue API refuses the pull (5.9).
- A tap on an approval notification opens the approval screen of that run.
- The text of an approval notification holds the agent, the question and the title of the call.
- A reminder sends its own notifications (5.9): the push of a push reminder (its text, and the page of its URL), and a push when a wake ends as `missed` or `failed`. These hold the text of the reminder and never its note.
- When the model API refuses the credential of a pool, the service sends one push that names the first refused run and the env key to replace (credential health spec 4.6). A run that failed on that refusal while the pool is paused sends no "Run failed" push.
- When the pool works again, the service sends one push with the count of the runs that waited and how long the pool was stopped (credential health spec 4.6).
- A notification holds no tool output. The one exception is the result sentence of a run with `notify: true`, 200 characters at most. That sentence can quote tool output.

The callers send through one small channel interface: send a notification with a title, a body and a URL. A second channel (Pushover, or APNs later) joins behind that interface with no change to the callers.

The first channel is Web Push, sent by the service itself:

- The UI is an installable web app: it has a manifest with `display: standalone` and a service worker.
- The owner turns notifications on with a button in the UI. The browser then gives a subscription, and the service stores it.
- The service signs each push with its VAPID key pair and encrypts the payload. The key pair comes from the environment. The payload is 4 KB or less.
- The service worker shows a notification for every push, and opens the URL of the payload on a tap. Safari removes the permission of an app that gets a push and shows nothing.
- When the push service answers 404 or 410 for a subscription, the service deletes that subscription.
- On an iPhone, Web Push needs iOS 16.4 or later, and the UI must be on the Home Screen. Apple requires no developer account for it.
- The service needs outbound HTTPS to the push services of the browser vendors. The phone needs the private network only to open the UI.
- Verified on 2026-11-30: an iPhone accepts a service worker and a push subscription on an origin of a private network. See risk R12.

### 5.13 Access and secrets

- The service listens only on the private network. V1 has no login. See assumption A7.
- The API rejects a request whose `Host` or `Origin` is not the configured origin. Routes that change state accept only JSON. This blocks a call from another web page in the browser of the owner.
- The webhook route, the puller of the relay and the four ticket routes with the ticket API token are the only entries for machines. The first two need the signature. A machine sends the token on the ticket routes (ticket loop spec 8). The token is not a login, so the private network still limits who can call the service.
- All secrets come from the environment: the two Claude credentials, the database URL, the webhook secrets, and the credentials for mail and push. The token of the relay queue, the private key of the GitHub App and the token for the Cloudflare builds come from there too. The repository holds a `.env.example` with names and no values.
- The relay holds a copy of the webhook secret of each agent that it serves.

### 5.14 HTTP surface

| Route | Purpose |
|---|---|
| `GET /api/agents`, `GET /api/agents/:id` | Agents with trigger, policy, model, pool, budget, tools |
| `GET /api/agents/:id/runs` | Run feed with counts, filters and missed slots |
| `GET /api/agents/:id/store` | Keys, values, update times, and who wrote each key last: the owner or the agent |
| `POST /api/agents/:id/store`, `DELETE /api/agents/:id/store` | Set or delete one key. The body holds the key and the `updatedAt` that the client saw. A key that changed since then gives 409. A value over 64 KiB of compact JSON gives 413. The `tiller store` command applies the same checks |
| `POST /api/runs` | Start a run by hand |
| `GET /api/runs/:id` | Run record and steps |
| `GET /api/runs/:id/events` | SSE for one run |
| `POST /api/runs/:id/cancel` | Cancel |
| `POST /api/runs/:id/steer`, `DELETE /api/runs/:id/steer/:steerId` | Queue a steer message, remove a queued one (a run can hold several) |
| `POST /api/runs/:id/retry` | Retry from the failed step or from the start |
| `POST /api/runs/:id/budget-override` | Start a queued run past the budget limit that holds it, once. See [the run failure spec](docs/specs/run-failure.md) 4.3 |
| `POST /api/approvals/:id` | Approve or deny, with an optional note |
| `GET /api/usage` | Plan window, API credits, budgets |
| `GET /api/credentials` | The paused pools: when, the status, the runs that wait and the last resume check. See [the credential health spec](docs/specs/credential-health/spec.md) 4.7 |
| `POST /api/credentials/:pool/check` | Run the resume check of a paused pool now. Only a 2xx of the model API resumes it. The answer is the new state of the pool |
| `GET /api/events` | SSE for live state of all runs |
| `POST /api/push/subscriptions`, `DELETE /api/push/subscriptions` | Store a Web Push subscription of a device, remove it |
| `GET /api/push/key` | The public VAPID key for the browser, or null when push is off |
| `GET /api/push/devices` | How many devices have notifications on. At 0 the notifications row of the settings page warns that alerts reach nobody |
| `GET /api/push/settings`, `PUT /api/push/settings` | The switch "Push when a thread ends" of the hub, off by default. See [the hub copy spec](docs/specs/hub-copy/spec.md) 5.11 |
| `POST /hooks/:agent` | Webhook trigger |

### 5.15 Host

The host is named outside this repository. The spec records only what the build depends on.

| Fact | Value | Consequence |
|---|---|---|
| Operating system | Linux, x86_64, Debian 13 | systemd keeps the service running and starts it after a boot |
| Memory | 16 GiB | With 1 GiB for each agent process, memory allows the maximum of 9 live runs only if 9 GiB are free. Free memory is not measured. The plan phase measures one live run on the host and sets the default limit |
| Processors | 12 | The hosting guide gives 1 CPU for each agent process |
| Postgres | Not installed | The host needs PostgreSQL 17 before the first deploy |
| Bun | 1.4.2 | The tests ran on 1.4.3. The host needs 1.4.3 or later |

The host must also provide: the private network path for the browser and the phone, HTTPS with a certificate that the phone trusts, outbound HTTPS to the Anthropic API and to the push services, a backup of the database, and the secrets in the environment of the service.

## 6. Agent definition

An agent is one file in the `agents/` folder of the installer's project. This is the target shape. The plan phase can change names, not the idea.

```ts
// agents/daily-digest/agent.ts
import { defineAgent, manual, schedule } from "@jrnxf/tiller/define"
import { fetchPage, kv } from "@jrnxf/tiller/tools"

import { mailSend } from "./tools/mail"
import { rssFetch } from "./tools/rss"

export default defineAgent({
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "haiku",
  pool: "api",
  triggers: [
    schedule({ cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "12h" }),
    manual({ input: { label: "Note for this run", required: false } }),
  ],
  tools: [rssFetch, fetchPage, kv.get, kv.set, mailSend],
  policy: { "mail.send": "auto" },
  budget: { usdPerMonth: 10, atBudget: "queue" },
  limits: { maxTurns: 40 },
  title: ({ now }) => `Digest for ${formatDay(now)}`,
  prompt: ({ input }) => digestPrompt(input),
})
```

A tool is one definition with a Zod input schema:

```ts
// agents/tools/mail.ts
import { defineTool } from "@jrnxf/tiller/define"
import { z } from "zod"

export const mailSend = defineTool({
  name: "mail.send",
  description: "Send the digest mail to the owner.",
  effect: "write",
  // The model gives the items as data. The platform lays out the mail.
  input: z.object({ subject: z.string(), top: z.array(topItem), items: z.array(item) }),
  approval: (input) => ({
    question: "Send the digest mail?",
    effect: "Sends 1 mail to the owner. Nothing else changes.",
    fields: [{ label: "Subject", value: input.subject }],
  }),
  reconcile: ({ run }) => findSentMail(run.id),
  handler: async (input, { run }) => sendMail({ ...input, messageId: run.id }),
})
```

Rules:

- The registry loads every file at the top of `agents/` in the project at start. A new agent needs a deploy of the project and no other change.
- A definition can be a placeholder with only an id, a description and its place in the build order. The UI shows it as "not set up yet".
- The UI reads trigger, policy, model, pool, budget and tools from the definition. The UI does not edit them.
- The UI shows a tool as `server.tool`. The platform maps that name to the SDK form `mcp__server__tool`.
- The platform supplies the built-in tools: the key-value store of the agent (`kv.get`, `kv.set`), `fetch`, and `reminders.set`, which sets a push or a wake of the same agent for later (5.9).
- `limits.maxTurns` is the most turns of the model in one run. `limits.maxMinutes` is the most minutes of a run, from 1 to 60, with a default of 60. `limits.maxUsd` is the model spend cap of one run, in USD at API prices. Only an agent with a `workspace` takes it, and its default is 5.
- `workspace` gives each run a sandbox with a clone of one repository, as `owner/name`. It also takes an image, an egress list, the limits of the sandbox and more models for subagents. The [M4 spec](docs/specs/m4-coding-agent.md) gives the design, and `docs/agents.md` gives the fields.
- `fetch` and `rss.fetch` refuse a URL whose host is a private, loopback or link-local address, and they check each redirect hop (at most 5). An agent allows a host with `createFetchTool({ allowHosts: [...] })` or `createRssFetchTool({ allowHosts: [...] })`. The default tools allow none.

## 7. UI

The reference is the settled prototype, changed by the owner's round 4 picks ("Round 4" of the build's task list, kept outside this repository). The plan phase brings its source into `web/` as the base of the UI. All data in the prototype is invented.

Shell:

- A sidebar and a main pane.
- The top of the sidebar holds the logo, a 28 px plus button that opens the start dialog, and a "Search ⌘K" row.
- Then the screens: Home with a count of waiting runs, Runs, Known issues, Schedule, Machine, and Usage. The Usage row shows a ring with the percent of the agent plan cap, with the details on hover.
- Then the list of agents with their live state.
- ⌘K opens a command menu with "Start a run", "Go to" and "Recent runs". The N key opens the start dialog when no field has focus.
- Below 768 px the sidebar moves into a sheet behind a menu button in the header of each screen.

Screens:

| Screen | Content |
|---|---|
| Home | "Tickets": each approved list as a graph of its open tickets from left to right by dependency, and each list that waits as a graph with dashed nodes. A node that needs the owner has a yellow border and opens a strip under its graph, with Approve and Deny, the answers of a blocker question, or Retry and Release. "Activity": the 5 newest runs, with a link to all runs. "Fleet": one tile for each agent, with its state, recent runs and average cost. "Today": runs, cost, failed runs and the next slot |
| Runs | The run feed of all agents, with an agent column and the same filters as the agent page |
| Known issues | Every finding that the agents report, in one list for each state: open first, then known, then fixed, each newest first. View tabs filter the state (default open and known), and two selects filter the kind and the repository. A row shows the title, the kind, the repository, how often and when it was seen, the note and the link, the handoff button when its newest run offers one, and a menu to mark it known, fixed or open again, with an optional note. A click on the title opens a panel with the signature and each sighting with its run. Home shows "Known issues: 3 open" at the end of its rail, and nothing with none |
| Schedule | "Up next": each schedule with its countdown, the cron in words, pause, skip and run now. The missed slots |
| Machine | Hero cards for CPU, memory and live runs. Small cards for disk, Postgres, the queue, uptime and the version. Each card has a 24 h sparkline |
| Agent | Four pill tabs. Runs: counts that filter the feed, then a feed by day. Settings: full-width cards for trigger, approval policy, model and budget, tools. Store: the keys of the agent. A click on a row opens an editor under it: one field per item for a list of 8 strings or fewer, raw JSON for any other value. The tab also adds and deletes keys. Source: the agent file, read only, with no line wrap |
| Run | A header with status, time, tokens, cost and the context chip. The transcript. The steer composer at the bottom |
| Usage | The agent plan dollars of the 7-day window against their cap, the API dollars of the month against their cap, the safety stop of the account, the budget of each agent |
| Start a run | A dialog: pick an agent, give its input, see how the run pays |
| Phone approval | One screen at 390 px that only asks for the approval |

Run feed:

- Each entry shows the result sentence first, then state, number, start time and title, and the duration and cost at the right.
- A failed run is open and shows the failed step with a retry button. A waiting run is open and shows Review.
- A missed schedule slot is an entry with its reason.

Run view:

- The transcript stays at the newest step. Text arrives token by token.
- Each step shows its duration and its cost without a click. A tool call opens to show its input and output. A model turn opens to show its token counts.
- Earlier steps of a long run fold into one group line.
- An approval is a card at its step, with Deny and Approve. The card has no note field: the composer holds the note and sends it with the answer. A failed step has its retry buttons at the step.
- When the buttons of a waiting approval or a failed step leave the view, a pinned bar above the composer shows Deny, Approve (or Retry) and "Jump to step".
- The send button of the composer is a stop button while the field is empty and the run is live.

Phone approval:

- The notification opens the screen. It shows the effect of the call in plain words, the reason of the agent, the fields, and the start of the body.
- Approve and Deny are at the bottom, with an optional note. After the answer the screen changes to the run view.
- Only this screen and the run view have a phone design. Other screens must stay usable on a phone, and have no design for it.

Look:

- shadcn/ui on Base UI, style `base-nova`, base colour neutral. The primary colour is neutral. Blue marks only a running state.
- State dots have one meaning across the app. Green is success. Red is fail. Yellow is a state in between: a waiting run or a warn result. Blue is a running run.
- Geist Sans and Geist Mono. Agent ids, tool names and run numbers are in mono.
- Light and dark themes follow the system setting.
- The transcript uses the AI Elements patterns of shadcn/ui: Chat on Message Scroller, Message, Reasoning, Tool with Code Block, Stack Trace, Confirmation, Chain of Thought, Context, Marker, Prompt Input, and the shimmer utility.
- Four parts are custom, because no pattern fits: the grid with step number, duration, cost and tokens. The retry buttons. The pinned bar. The queued steer line in the composer.

## 8. The first agent: `daily-digest`

- Trigger: each day at a set local time, and by hand with an optional note.
- It reads a list of feed URLs from its store, fetches each feed, and drops the items that it saw before.
- It writes a short summary of each new item and names the items that matter most.
- It sends one mail to the owner with the summary.
- The model gives the items of the mail as data: a title, a link, and a summary or a reason. The agent lays out the mail from a fixed template in `agents/mail/` of its project, as a text part and an HTML part. The mail names the run and links to it.
- It stores the ids of the items and the time of the mail.
- Its tools: `rss.fetch`, `fetch`, `kv.get`, `kv.set`, `mail.send`. All run alone. `mail.send` can send only to the one address in the config.
- Its pool is the API credits, with a small model and a budget for each month.
- Result sentence: "Digest sent, N items". Label: "digest sent".
- A second run for the same day does not send the same items again, because the store holds the ids.

See assumptions A1 to A3.

## 9. Tech stack

| Part | Choice | Version | Source of the choice |
|---|---|---|---|
| Runtime | Bun | 1.4.5 or later | Decision. Test T1 |
| Language | TypeScript, strict | 6.0 | Prototype |
| Agent loop | `@anthropic-ai/claude-agent-sdk` | 0.3.332, pinned exactly | Decision. All tests used this version |
| Database | PostgreSQL | 17 | Decision. Tests used 17 |
| Job queue and cron | graphile-worker | 0.18.0 | Decision. Test T12 |
| Push | `web-push` | 4.0.0 | Decision. The release is from 2026-11-06 (the npm registry, read 2026-11-27) |
| Database client | `pg` | 8 | graphile-worker and the SDK reference session store both use `pg`. One client serves all three |
| Query builder | `drizzle-orm` | 0.45.4, pinned exactly | Typed queries on the same `pg` pool (`db.orm`). The SQL migrations still own the tables, and `platform/db/schema.ts` only describes them. The release is from 2026-10-08 (the npm registry, read 2026-12-05) |
| HTTP and SSE | `Bun.serve` | built in | Adds no dependency. No measurement compares it with a framework |
| Address check | `ipaddr.js` | 2.5.0, pinned exactly | Parses IPv4 and IPv6 and matches ranges for the address guard of `fetch` and `rss.fetch`. The release is from 2026-08-04 (the npm registry, read 2026-11-28) |
| Validation | Zod | 4 | The SDK `tool()` function takes Zod schemas |
| UI | React | 19 | Decision. Prototype |
| UI data and routes | TanStack Query, TanStack Router | current major | Decision names TanStack. Assumption A6 |
| UI build | Vite | 8 | Prototype |
| Components | shadcn/ui on `@base-ui/react`, as registry items | Base UI 1.9, shadcn CLI 4.23 | Prototype |
| Styles | Tailwind CSS | 4 | Prototype |
| Icons, fonts, code colour | lucide-react, Geist, Shiki | as in the prototype | Prototype |
| Unit and integration tests | `bun test` | built in | Adds no dependency |
| Browser tests | Playwright | current | Assumption A8 |
| Lint and format | ESLint 10, Prettier 3 with the Tailwind plugin | as in the prototype | Prototype |

A migration tool is not chosen. The plan phase proposes one. No measurement exists for this choice.

## 10. Commands

The repository has no code yet. These are the commands that the build must provide.

```
bun install              Install dependencies
bun run dev              Service with reload, and the Vite dev server
bun run build            Typecheck, then build the UI
bun run start            Run the service from the build
bun run db:migrate       Apply database migrations
bun run typecheck        tsc --noEmit
bun run lint             oxlint
bun run format           oxfmt --write
bun test                 Unit and integration tests
bun run test:e2e         Playwright tests on a real runner with a scripted agent
bun run test:live        Smoke tests against the real model. Costs tokens
bun run check            bun run preflight: lint, format check, typecheck,
                         bun test, pack:check, test:e2e
```

Since the app became a package, the `tiller` command of a project (`tiller start`, `tiller dev`) replaces `bun run start` and the service part of `bun run dev`. The root `dev` script now runs only the Vite server of the console.

## 11. Project structure

```
examples/            Example projects of an installer: starter, daily-digest
platform/            The service
platform/define/     defineAgent, defineTool, triggers
platform/runtime/    Runner, session store, event mapping, resume, ledger
platform/runs/       Run records, lifecycle, event log
platform/triggers/   Cron, webhook, manual, relay puller
platform/controls/   Cancel, steer, approvals, retry
platform/budget/     Usage samples and budget rules
platform/notify/     Notifications
platform/http/       Routes and SSE
platform/db/         Database access and migrations
platform/github/     GitHub App token and read client
platform/tools/      Built-in tools: key-value store, fetch, files, shell, GitHub and Cloudflare reads
platform/cli.ts      The `tiller` command
shared/              Pure code that the service, the runner and the web app read
shared/automations/  The rules of automations: due times, limits, modes, event filter
relay/               Cloudflare Worker that takes webhooks from the internet
web/                 The UI
web/src/components/ui/   shadcn components
web/src/components/thread/  The thread view: turns, cards, composer
tests/               Integration tests and fixture agents
e2e/                 Playwright tests
docs/                Decision records and operator notes
SPEC.md              This file
```

Unit tests sit next to their source as `*.test.ts`.

## 12. Code style

The two snippets in section 6 show the style. The rules:

- Prettier decides the format: no semicolons, double quotes, 2 spaces, trailing commas `es5`, width 80.
- TypeScript is strict, with `verbatimModuleSyntax`, `noUnusedLocals` and `noUnusedParameters`. No `any`. No `@ts-ignore`.
- Files are kebab-case. Types are PascalCase. Functions and values are camelCase. Agent ids are kebab-case. Tool names are `server.tool`.
- One concept has one word everywhere: agent, run, step, tool, approval, trigger, pool, budget, store.
- Input from outside (HTTP bodies, webhook bodies, tool input, environment) passes a Zod schema before use.
- Only `platform/runtime/` imports the Agent SDK.
- SQL is in `platform/db/`. Other modules call typed functions.
- UI primitives come from Base UI through shadcn components. No Radix.
- A comment says why, not what.

## 13. Testing strategy

Levels:

| Level | Tool | What it covers |
|---|---|---|
| Unit | `bun test` | Pure logic: slot matching with time zones and DST, budget rules, event mapping from recorded SDK messages |
| Integration | `bun test` with a real Postgres 17 | Run lifecycle, queue and cron with catch-up, session store, approvals, ledger, HTTP routes, SSE replay. A fake runner plays scripted SDK messages |
| Browser | Playwright on a real runner at its door, with a scripted agent. The flows that only the hub has run against the service | Each screen, the four controls, the pinned bar, the phone approval at 390 px, reload in the middle of a stream |
| Live | `bun run test:live`, by hand and before a release | The real SDK and model with a small model: start, stream, defer and resume, kill and resume, the tool list of `system:init` |

Rules:

- The fake runner sits behind the runner boundary. It makes every test below the live level free and repeatable.
- Fixture agents in `tests/` cover what the digest does not use: a webhook agent, an agent with an `ask` tool, an agent with a slow tool for steer and cancel, and an agent with a tool that fails.
- Each success criterion in section 15 has at least one test, or a named manual check.
- Web Push has two checks. An integration test sends a push to a subscription whose endpoint is a server on the test machine, and reads the request. A manual check on the phone of the owner covers the real delivery and the tap.
- A bug fix starts with a test that shows the bug as a user sees it.
- No coverage number is set. No data supports a specific number for this project.
- A test that fails some of the time is a defect. It gets a fix, not a retry.
- Test data uses invented values: `example.com`, documentation IP ranges, invented names.
- Each test meets the bar in `docs/testing.md`. A browser test needs a critical flow or a rule that only a browser can check.

## 14. Boundaries

Always:

- Run `bun run check` before each commit.
- Write the test first for logic and for bug fixes.
- Pin the Agent SDK to an exact version. Run the live tests before a change of that version.
- Set `strictMcpConfig: true` and the built `env` on every `query()` call. Set `settingSources: []` for an agent with no workspace, and `settingSources: ["project"]` for an agent with a workspace.
- Keep the repository safe to publish: no hostnames, no machine names, no local paths, no private addresses, no secrets.
- Update this spec first when a decision changes.

Ask first:

- A new dependency.
- A change to the database schema after the first release.
- A change to a decision in section 3.
- Any CI configuration.
- A change to the default approval rule, or an `auto` rule for a `write` tool.
- A delete of run history or store data.
- A production database write by hand.
- A new host on an egress list.
- A change to the mounts, the network or the capabilities of the sandbox.
- A new host tool for an agent with a workspace.

Never:

- Give an agent a built-in SDK tool outside a sandbox.
- Run a git command of the service in a workspace. Put a credential into a sandbox. Act on a message of a sandbox without a check in the service.
- Read a secret file or print a secret. Commit a secret.
- Run a `write` tool two times for one tool call.
- Call a model provider other than Anthropic.
- Deploy a branch that is not merged.
- Remove or skip a failing test to get a pass.
- Add an agent credit line to a commit or a pull request.
- Open a route of the service to the internet.
- Give the `ci-triage` agent a tool that writes outside its store.

## 15. Success criteria

Targets with a number are proposals. No measurement supports them yet.

Definition:

1. A new agent is one file in `agents/` plus its tools. Adding the fixture agents changes no file in `platform/` or `web/`.

Triggers:

2. A schedule slot starts one run at the set local time, also across a DST change.
3. The service is down at a slot and starts again inside the catch-up window: the run starts in 60 seconds or less, and its transcript says that it started late.
4. The service starts again after the window: no run starts, and the feed shows a missed entry with the time range of the stop.
5. A signed webhook request starts one run. A repeat of the same delivery starts none. A request with a bad signature gets a 401.
6. A manual start from the UI opens the live run.

Reliability:

7. A hard kill of the service during a tool call, then a start: the run continues with no user action. Steps that finished do not run again. A `write` tool does not run two times.
8. Every run and every step is still in the UI after a restart.

Controls:

9. A waiting run has no `claude` process and adds no tokens. An approval after a restart of the service runs the tool one time.
10. A denial reaches the model with the note of the owner.
11. A steer message that the owner sends during a tool call is in the context of the next model turn. The UI shows it as queued, then as a message in the transcript.
12. Cancel ends a live run in 5 seconds or less. The transcript keeps the partial text.
13. Retry from the failed step reuses the earlier steps. Retry from the start does not.

Live view:

14. Text shows in the UI while the model writes it.
15. A reload in the middle of a turn shows the full transcript and the partial text of the current block.
16. An SSE client that connects again with `Last-Event-ID` gets each event one time.

Isolation and budget:

17. The `tools` list of `system:init` is equal to the tools of the definition. It holds no built-in tool and no account connector.
18. The child process gets exactly one Claude credential.
19. An API-pool agent at its budget: a new run stays `queued`, and the owner gets a notification.
20. A plan-pool agent at its budget: the live run stops at its next step and asks.
21. At the global ceiling, no plan-pool run starts.

Phone:

22. An approval request gives a notification on the phone in 10 seconds or less. A tap opens the approval screen. Approve on that screen continues the run.

UI:

23. Each screen in section 7 exists and matches the prototype in layout, states and wording.
24. Blue is in the UI only as the mark of a running state, in light or dark theme.
25. Each control works with the keyboard. An accessibility scan of each screen finds no violation before a release.

Digest:

26. In a test with a feed server and a mail server on the test machine, a slot gives one mail with the new items. A second run sends no item again.
27. On the host, the digest runs for 7 days in a row with no manual action.

Engineering:

28. `bun run check` passes with no warning.

## 16. Out of scope (deferred)

- Teams and more than one user. One installation serves one user.
- Model providers other than Anthropic. Owner requirement.
- A workflow engine. The SDK session is the durable unit.
- Semantic memory and embeddings. pgvector is the choice for later: release 0.8.7 supports Postgres 13 and later, and it installs as a server package plus one `CREATE EXTENSION vector` for each database. V1 adds no extension, no column and no index.
- The embedding model. Anthropic's docs say that Anthropic offers no embedding model. So embeddings need a model from another provider or a self-hosted model, and the "Claude only" rule needs a decision at that time.
- Fork from any step. V1 has only retry from the failed step.
- An observability product. The run history is enough.
- A second runner. The boundary exists and V1 has one runner.
- A web search tool. It arrives with M3. Its cost under the subscription is not checked.
- The Plan and Sources parts of the transcript. No V1 agent makes them. They arrive with M3.
- Stream text that survives a crash. The resumed turn writes the text again.
- Phone designs for Home, Agent and Usage. Only the approval screen and the run view are designed.
- Approve or deny inside the notification. The approval screen is the settled design.
- A native iOS companion app: approve and deny buttons on the notification, a Face ID gate on Approve, and a Live Activity for a live run. The owner decided to build the web UI first. It gets its own delta spec after V1. The owner already pays for the Apple Developer Program, so it has no extra money cost.
- Edits of agent settings in the UI. They are read-only. Settings live in the agent file.
- A login. The private network is the border in V1.
- Provisioning of the host, backups of Postgres and the process supervisor. They live outside this repository. `docs/` lists what the host must provide.

## 17. Open points

The owner answered all four points on 2026-11-27. No point is open.

| # | Point | Answer | What the answer leaves to do |
|---|---|---|---|
| O1 | Is graphile-worker the job queue? | Yes | Three limits from its docs are work for the platform: cron fires in UTC only (5.9), a job of a killed worker stays locked for 4 hours (5.5), and Bun is not a stated runtime (R6) |
| O2 | Which push service sends notifications to the phone? | Web Push | The check of risk R12 runs before any build on it. If it fails, Pushover is the fallback (owner, 2026-11-27). See R12 |
| O3 | Which machine hosts the service? | An always-on Linux machine of the owner. Its name is not in this repository | Install PostgreSQL 17, update Bun, measure the memory of one live run (5.15) |
| O4 | Is pgvector the plan for embeddings later, and does V1 do anything for it? | pgvector later. Nothing in V1 | The embedding model is a later decision (section 16) |

## 18. Assumptions

Correct any of these. Each one is a guess of the author, not a decision.

| # | Assumption |
|---|---|
| A1 | The digest reads RSS and Atom feeds only. It reads no mailbox |
| A2 | The digest arrives as one mail, sent over SMTP with credentials from the environment |
| A3 | The digest pays from the API credits with a small model |
| A4 | A schedule has an IANA time zone and follows DST. The platform adds this on top of the UTC cron of the queue |
| A5 | The default policy is `auto` for `read` tools and `ask` for `write` tools |
| A6 | The UI is a single-page app with TanStack Router and TanStack Query. The service serves the built files. No server rendering |
| A7 | V1 has no login. The private network is the only border, plus the `Host` and `Origin` check |
| A8 | Playwright runs the browser tests |
| A9 | A `queued` run looks like a scheduled entry with its reason. The prototype has no picture of it |
| A10 | The owner gets a notification when a run fails, not only for approvals and budget |
| A11 | The three later agents show in the UI as "not set up yet" from the first release |
| A12 | The platform stops a run after a failed tool call, as the prototype shows. The model does not get the error unless the tool asks for that |
| A13 | Each `ask` tool gets a required `reason` field, so the approval card can show why the agent asks |

## 19. Risks and unverified points

| # | Risk | Plan |
|---|---|---|
| R1 | A token from `claude setup-token` may not be able to read plan usage. Its docs say it can only make model requests. Not tested | Run this check first in the plan. If it fails, the budget uses only `rate_limit_event` |
| R2 | The docs describe `defer` only for `claude -p`, and say that it is ignored when several tool calls run at the same time. Test T6 covered one call through `query()` | Tested in C1 and C1b (2026-11-27). `defer` works with several calls, but the SDK keeps only the last one. The rule in 5.7 (defer all, match on resume, use each answer one time) ran each tool one time in 3 of 3 runs. It depends on the model calling the dropped calls again, which it did in 9 of 9 runs. The ledger (5.6) does not catch a repeat, because a repeat has a new tool call id. The guard is that each answer is used one time only: a repeat of an approved call gets a new approval. The live test `tests/live/approval.live.ts` keeps watch on it |
| R3 | The `tool_deferred_unavailable` result on resume (T7) has no known cause | Keep a live test for it. Read to the last result |
| R4 | `sessionStoreFlush: 'eager'` has the label alpha | Pin the SDK version. The kill-and-resume live test guards an upgrade |
| R5 | The usage call is experimental. Test T10 saw the 7-day window in the stable event. The 5-hour window in that event is not confirmed | Checked in C2 (2026-11-27): one window, `seven_day`, in a field that `sdk.d.ts` does not list. The five-hour window was `null` in the usage call, so its shape is not known. The Usage screen shows only what a stable source gives |
| R6 | graphile-worker requires Node 22.18 or later and does not mention Bun. The test covered a few minutes of basic use | An integration suite on Bun covers cron, catch-up, locks and shutdown |
| R7 | No tested method assigns a share of a plan window to one run. Interactive work of the owner changes the same value at the same time | Checked in C2 (2026-11-27): the change of the value cannot measure a run (whole-percent steps, no move in 4 runs). The owner picked a per-agent budget in `total_cost_usd` for each 7-day window (5.10, 2026-11-28) |
| R8 | Per-step cost is an estimate. The docs call the per-step output token count a placeholder, and call `total_cost_usd` a client-side estimate | Read token counts from the stream events. Label cost as an estimate where it matters |
| R9 | The plan limits assume "ordinary, individual usage". The docs do not define it for scheduled agents | No test can settle this. The budget keeps agent use low |
| R10 | The billing rule for the Agent SDK under a subscription changed once (a change was announced, then paused, in June 2026) | The pool is one value for each agent. An agent can move to the API pool with one edit |
| R11 | The docs give the monthly API credit amount for "Max" and do not split the tiers | The amount is a config value |
| R12 | Web Push on an iPhone needs an origin that the phone trusts. No source says if a service worker and a push subscription work on an origin of a private network | The first task of `notify` is a check on the phone of the owner with a page that only subscribes and shows one push. If it fails, the fallback is Pushover, the pick of the owner on 2026-11-27: one HTTP POST from the service, a `url` parameter of 512 characters at most that opens the approval screen on a tap, $4.99 once for each platform, an account and an API token. Pushover carries the notification text in clear, so the rule "the notification text holds no tool output" (5.12) matters more there. Pushover cannot approve or deny inside the notification |

The event watcher adds the risks below. Section 15 of the [event watcher spec](docs/specs/m2-event-watcher.md) gives the evidence.

| Name | Risk | Plan |
|---|---|---|
| Silent puller | The puller can stop with no sign: a token that ended, a queue that was removed, or a change of the queue API | The service sends a notification after 15 minutes of refused calls. The Relay card shows the last good pull. Tests cover a refused pull and a refused acknowledge |
| Delivery page | GitHub shows 202 for every delivery that the relay queues, so its delivery page cannot show that the host missed one | The Relay card counts the outcomes of the last hour. The service logs one line for each delivery with its outcome. The delivery check of `docs/release.md` reads the deliveries |
| Other apps events | A GitHub App may not get the `check_suite` events of another app, such as the Cloudflare checks | Closed on 2026-11-30: the App got 5 completed check suites of Cloudflare |
| Long stop | A stop longer than the keep time of the queue loses events. The keep time is 4 days by default and 14 days at most | The relay setup sets 14 days. GitHub redelivers only the past 3 days, so a redelivery cannot bring back a message that the queue deleted at an age of 3 days or more (`docs/host.md`) |
| Unsigned flood | A flood of unsigned requests costs Worker requests. No data says how often a URL of this kind gets one | The owner can set one rate limiting rule at Cloudflare, outside this repository. No allow list of GitHub addresses: GitHub does not recommend it |
| Cloudflare token | A Cloudflare token beside untrusted text could change what a deploy runs | Closed on 2026-11-30: a user token with read access read a build and its log, and a change of a trigger got 403 |
| Commit comment | The GitHub credential can create a commit comment, because the read permission for contents allows it | Accepted. The model gets no built-in tool, the tools send fixed `GET` requests, the token never enters the `claude` child, and the client of the tools refuses any other method. A leaked token can comment for one hour at most |
| Wrong signature | A model that obeys text in a log writes a broad failure signature, and a later real failure stays silent as a repeat | The Known issues screen shows the count of a finding and each sighting with its run, so the owner sees a fold of two facts and can mark the finding. A repeat of a `known` finding is silent. An `open` one stays at the top of the list. A `fixed` finding that comes back always pushes, even with a broad signature. `findings.list` lets the model reuse a signature, and the cap of 200 open findings for each kind and repository bounds the other case. No guarantee: the model makes the signature |
| Live run slots | A burst of failures takes the 4 live run slots, and a schedule of another agent starts late | The catch-up window of the schedule covers a late start. If this is a problem, a limit of live runs for each agent is a later platform change |
| Secret in a log | A job can print a secret into its log. The diagnosis can quote it, and the result sentence can carry it into the notification | GitHub hides the secrets that it knows. Web Push encrypts the payload. The prompt says to quote no value that looks like a credential. No guarantee |
| Web Push | Web Push on the phone of the owner was not verified (R12) | Closed on 2026-11-30: the phone check passed on an iPhone. Pushover stays the fallback for a later phone that fails |
| Small model | No data says how well a small model tells a flake from a new break | The triage quality check runs fixture failures with a known answer. It is not written yet. A poor result moves the model up one size, and the budget with it |
| Message order | The queue gives no order. A run can read a failure and a later event of the same check in the wrong order | Each run reads the present state first. No rule depends on the order |
| Removed log | GitHub can remove a log before the run reads it | The tool says so, and the diagnosis uses the diff and the check |
| Secret copies | The webhook secret has copies on the host, at the relay and in the GitHub App. A change of one copy alone stops the runs | If the host holds another value than the relay, the service rejects the messages, and 10 rejected messages in a row send a notification. If the relay holds another value than the App, the delivery shows as failed at GitHub |
| Re-run | GitHub may not send `check_suite` for every re-run of a failed job. No source was found | Open until the delivery check after the relay setup. A missed re-run means a missed fix or a missed repeat, not a missed first failure |
