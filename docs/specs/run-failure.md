# Spec: the failure data of a run

Removed with the agents in code (decision [0022](../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built by the failure data task of the [interactive session build](interactive-session.md). The failure view task built the page on top of it (`web/src/components/run/failure-view.tsx`, with its view model in `web/src/api/failure-cause.ts`).
Date: 2026-12-05.

This is a delta spec on [SPEC.md](../../SPEC.md) and [the M4 spec](m4-coding-agent.md). It changes only what it names.

## 1. Objective

A failed run, and a queued run that a limit holds, carries a typed cause. The run page, the run list and the push alert read that cause. None of them reads the text of an error.

The owner's rules for the design (2026-12-05):

1. One failure model, not a list of known errors. A cause is a layer, the raw fields, the limit records and a status class. The status class picks the next action.
2. The service keeps the cause on the run, where the failure is made. The web app does not guess.
3. No rule reads message text. The service shows the raw text, and never parses it.
4. One push for the account when a limit holds many agents. The title comes from the scope of the held limit.
5. A queued run that a budget limit holds gets a "Start past the limit" control. It overrides one limit for one run.

## 2. The model

### 2.1 The layers

The layer is the place in the call chain where the failure is made.

| Layer | What failed | Credential of the layer |
|---|---|---|
| `model_api` | The model API answered with an error | The plan token or the API key, by the pool of the run |
| `model_proxy` | The model proxy of the host refused the request. The model API never got it | None |
| `sandbox` | The sandbox: its start, its memory, its disk, or the `claude` process in it | None |
| `tool` | A tool of the agent | None |
| `github` | GitHub, called by a tool | The GitHub App |
| `budget` | The budget checks of the service, before the start | None |
| `schema` | The result of `claude`: no result that fits the schema, or another error result | None |
| `platform` | The service itself | None |

A new layer needs one line here, one value in the `failure_layer` check, and one line in the layer table of the web app.

### 2.2 The raw fields

| Field | Where it is kept |
|---|---|
| Layer | `runs.failure_layer` |
| Status | `failure_facts.status`: the HTTP status of the model API, the proxy or GitHub. `"refused"` when the service refused a start. Null when no status is known |
| Error type | `failure_facts.errorType`: the `error.type` of the JSON error body of the model API, or the type that the proxy sent. For the schema layer, the subtype of the result, such as `error_max_turns` |
| Step and time | `runs.failed_step`, `runs.ended_at` |
| Request id | `runs.failure_request`: the `request_id` of the failed record in `model_requests`. `failure_facts.upstreamRequestId`: the `request-id` reply header of the model API |
| Raw text | `runs.failure_message`, `runs.failure_detail`, and `model_requests.error` of the failed request |

The error type comes from a JSON field of the reply body, not from its text.

### 2.3 Limit records

One record shape for every limit. `failure_facts.limits` holds the records of a failed run. The hold of a queued run holds the records of its hold.

| Field | Meaning |
|---|---|
| `limit` | Which limit: `agent_budget`, `agent_share`, `api_cap`, `plan_ceiling`, `plan_window`, `run_spend`, `run_time`, `sandbox_disk`, `run_memory`, `sandbox_memory`, `host_memory`, `pool_memory`, `free_disk` |
| `scope` | Whose limit: `run`, `agent`, `pool` (all agents of a pool), `account` (the Claude account), `host` |
| `held` | True for the limit that holds or failed the run. The other records are context, for example the budget of the agent, which is fine |
| `used`, `max`, `unit` | The use and the limit, in `usd`, `fraction` (0 to 1), `mb`, `gb` or `minutes`. For `free_disk`, `used` is the free disk and `max` is the free disk that a start needs: the run waits while `used` is below `max` |
| `need` | The room that this run needs, for `sandbox_memory`. Else null |
| `window` | The plan window (`five_hour`, `seven_day`) or the budget period (`week`, `month`). Null when the limit has none |
| `resetsAt` | When the limit frees up by itself. Null when it does not |
| `settings` | The settings that change the limit: `{ key, where, change }`. `where` is `agent` (the agent file), `repository` (the run profile of the repository, `.tiller/profile.jsonc`) or `host` (the env of the host, from the deploy vault). `change` is `raise` or `lower` |
| `overridable` | True when "Start past the limit" can pass this limit for this run |
| `override` | `{ by, at }` when the owner started this run past this limit. Else null |
| `holds` | For a queued hold: the other agents whose runs this limit holds now |

The settings of each limit:

| Limit | Scope | Settings |
|---|---|---|
| `agent_budget` | agent | `budget.usdPerWeek` or `budget.usdPerMonth` (agent, raise) |
| `agent_share` | pool | `AGENT_PLAN_USD_PER_WEEK` (host, raise) |
| `api_cap` | pool | `API_CREDIT_MONTHLY_USD` (host, raise) |
| `plan_ceiling` | account | `PLAN_CEILING` (host, raise) |
| `plan_window` | account | None |
| `run_spend` | run | `limits.maxUsd` (agent, raise) |
| `run_time` | run | `limits.maxMinutes` (agent, raise) |
| `sandbox_disk` | run | `limits.diskGb` (repository, raise) |
| `run_memory` | run | `limits.memoryMb` (repository, raise) |
| `sandbox_memory` | host | `limits.memoryMb` (repository, lower) and `SANDBOX_MEMORY_TOTAL_MB` (host, raise). The repository sizes its own memory, so a lower value is a fix only when the profile asked for more than its runs need (run profile spec 3.4) |
| `host_memory` | host | `SANDBOX_MEMORY_TOTAL_MB` (host, lower), so the sandboxes fit in the memory of the host. Never "raise `limits.memoryMb`": the sandbox was under its limit |
| `pool_memory` | host | `SANDBOX_MEMORY_TOTAL_MB` (host, raise). The pool of all sandboxes was full. Never "raise `limits.memoryMb`": the sandbox was under its limit |
| `free_disk` | host | `SANDBOX_MIN_FREE_DISK_GB` (host, lower) |

The four budget limits (`agent_budget`, `agent_share`, `api_cap`, `plan_ceiling`) are overridable for a queued run.

### 2.4 The status class

The class reads the limit records, the status and the layer, in this order. It reads nothing else.

| Class | Rule | Next action | Retry |
|---|---|---|---|
| `limit` | A limit record has `held` true | Wait for the reset, go on past the limit, or change the setting | At the reset, or after the change |
| `credential` | Status 401 or 403. Status 402 from the `model_api` layer: the API sends `402 billing_error` for the billing of the account behind the key | Fix the credential of the layer, then retry | Last, as an outline button "after the fix" |
| `unreachable` | Status 429, or 500 and up | Retry now | First: a retry can pass |
| `input` | Anything else | Read the raw error and the last message of the agent, then fix the input | Last, as an outline button "after the fix" |

`platform/runs/failure-cause.ts` holds the rule (`failureClass`). The API sends the class, so the run page, the run list and the push say the same thing.

## 3. Where each cause is made

| Failure | Layer | Status and error type | Limit records |
|---|---|---|---|
| The site of the failure names its layer: a limit of the run, the sandbox start, a GitHub error | That layer | What the site knows | What the site knows |
| The stream has a failed model request (an error status, a refusal or an error event, with no later success of the same path and model that started after the failed request ended), and the run failed on the model (kind `model_api`, `result` or `process`) | `model_proxy` when the proxy refused it, else `model_api` | The record: status, error type, request ids | `run_spend`, held, when the spend cap ended the run |
| The model API failed the run, with no failed record (a run with no sandbox) | `model_api` | The `api_error_status` of the result | None |
| A tool failed, on an error of GitHub (the class `GitHubError`) | `github` | The HTTP status of GitHub | None |
| A tool failed, on another error | `tool` | Null | None |
| An error result of subtype `success` with an `api_error_status`, such as a prompt that is too long (a run with no sandbox) | `model_api` | The status, and the terminal reason (`prompt_too_long`) | None |
| Another error result (kind `result`) | `schema` | Null, the terminal reason or the subtype of the result | None |
| The `claude` process failed, or the start failed after the sandbox was made | `sandbox` | Null | None |
| The time limit or the disk limit of the run | `platform` for the time, `sandbox` for the disk | Null | `run_time` or `sandbox_disk`, held |
| The kernel killed `claude` at the memory limit of the sandbox: the process exited with code 137, and since claude was last known to be alive the control group of the container counts one more kill (`oom_kill` in `memory.events`) and one more time at its own limit (`oom`). The counts cover the whole life of the container, and a command killed at the limit is part of a normal run, so only a rise counts. The service reads the scope of the container on the host: crun puts the limit on the scope and on the group `container` below it, and the kernel can count the `oom` on the scope alone. The baseline is the read at the start of the stream. Each tool result starts a new read, and that read becomes the baseline only at a step start or tool result that came from the runner after the read ended, since only claude makes these two events, so they show claude lived after the read. The service numbers each event as it comes, because it stores the events one at a time and can handle an event late. Command output, steers, service lines and the events at the end of the stream do not count. So a kill of claude while a read runs still counts. The `oom` count is compared with the newest read that ended before the kill, so a command killed at the limit after the baseline does not make a host kill look like a kill at the limit | `sandbox` | Null | `run_memory`, held. `used` is the memory peak of the container in MB, `max` is `limits.memoryMb` of the run profile |
| The kernel killed `claude` at the memory pool of all sandboxes: as above, but `oom` of the container did not rise. The `oom` count in `memory.events.local` of the pool rose, and the rise of `oom_kill` in the tree of the pool is not above the rise of `oom` in that tree. So the pool hit its own limit and killed inside itself | `sandbox` | Null | `pool_memory`, held. `max` is `SANDBOX_MEMORY_TOTAL_MB`, the setting. The pool holds it plus 64 MiB of headroom for conmon. `run_memory` as context, not held, with the peak and the limit of the container |
| The kernel killed `claude` because the host ran out of memory: as above, but `oom` of the container did not rise, and the `oom` of the pool does not explain the kill. So the kill came from a group above the pool or from the whole host | `sandbox` | Null | `host_memory`, held. `run_memory` as context, not held, with the peak and the limit of the container |
| The run can never fit in the sandbox memory | `sandbox` | `"refused"` | `sandbox_memory`, held |
| Anything else | `platform` | Null | None |

A failure of the model is the first rule, because the record of the proxy is the one fact that the sandbox cannot forge (M4 6.11). A later request of the same path and model that started after the failed one ended and passed means that the run did not fail on the failed one. A concurrent side request that started before the failure ended does not hide it.

What `claude` 2.1.332 sends for each status of the model API (the repro of the model API failure fix): a 401, 402, 429 and 529 end as a result of subtype `success`, `is_error` true and terminal reason `api_error`. A 400 for a prompt that is too long ends the same, with terminal reason `prompt_too_long`. The classes: 401 credential, 402 credential (billing), 429 and 529 unreachable, 400 input.

## 4. Data

### 4.1 Migration `0045_run_failure.sql`

```sql
-- Up Migration
ALTER TABLE runs
  ADD COLUMN failure_layer text CHECK (failure_layer IN
    ('model_api', 'model_proxy', 'sandbox', 'tool', 'github', 'budget',
     'schema', 'platform')),
  ADD COLUMN failure_request uuid,
  ADD COLUMN failure_facts jsonb;

ALTER TABLE model_requests
  ADD COLUMN pool text CHECK (pool IN ('plan', 'api')),
  ADD COLUMN error_type text,
  ADD COLUMN upstream_request_id text;

CREATE TABLE budget_overrides (
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN
    ('agent', 'ceiling', 'agent-share', 'api-cap')),
  by text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, reason)
);
```

- `failure_request` has no foreign key: a record of the proxy can wait in memory after a database error, and the end of the run must not fail on it.
- A run that failed before this migration has no layer. The API sends `failureCause: null` for it, and the page keeps its view of today.
- `model_requests.pool` is null for a record from before the migration.

### 4.2 The API

`ApiRun` gets two fields, in `platform/http/api-types.ts`:

```ts
type ApiRun = {
  // ...
  // The typed cause of a failed run. Null for a run that is not failed, or
  // that failed before the cause was kept.
  failureCause: ApiFailureCause | null
  // Why a queued run waits, from the executor. Null for a run that does not
  // wait, and in a list read that does not know.
  hold: ApiFailureCause | null
}

type ApiFailureCause = {
  layer: ApiFailureLayer
  class: "credential" | "limit" | "unreachable" | "input"
  status: number | "refused" | null
  errorType: string | null
  requestId: string | null
  upstreamRequestId: string | null
  limits: ApiLimitRecord[]
}
```

`RunDetailResponse` gets `failedRequest`: the record of `failure_request` with its raw error text, or null.

A queued entry of the feed keeps its `reason` sentence. A budget hold now names its limit in it, in place of "Waits for a free slot or for budget."

### 4.3 Start past the limit

`POST /api/runs/:id/budget-override`, no body.

| Answer | When |
|---|---|
| 200 `{ run }` | The run is queued, and a budget limit holds it. The service stores `(run, reason, "owner", now)` and checks the run again at once |
| 404 | No run with the id |
| 409 `conflict` | The run is not queued, or no budget limit holds it now |

The admission rule: a run with an override for a reason passes that check of `startDecision`. Its live checks treat the override as an approved budget ask for the same reason, so the run goes on to its end and is not asked again. Another limit still holds it. The owner can override that one too, once.

The event: the service sends a state notice for the run after the store, so the run list and the page get a `run` frame and read the hold again. A queued run has no event log yet: its first event takes seq 1. So the override is not a stored event. The `budget_overrides` row is the record, and the limit record shows it as `override`.

## 5. The push

The title names the scope of the held limit. One template for each reason. "Thu 14:00" is the reset time in the time zone of the host.

| Reason | Title | Body |
|---|---|---|
| `agent`, queued | `coding-agent used its weekly budget` (`monthly` for the API pool) | `It spent $5.02 of $5.00 this week. Run 12 waits until Thu 14:00, or raise its budget.` |
| `ceiling`, queued | `Account at 94%: agent runs wait` | `Your Claude account used 94% of its 7-day window. Agents stop at 90%. coding-agent and ci-triage wait until Thu 14:00. Their own budgets are fine.` The last sentence only when the budget of each named agent is fine |
| `agent-share`, queued | `Agents used their share of the plan` | `All plan-pool agents spent $40.10 of $40.00 this week (AGENT_PLAN_USD_PER_WEEK). coding-agent and ci-triage wait until Thu 14:00.` |
| `api-cap`, queued | `API credits for December are used` | `All API-pool agents spent $100.40 of $100.00 this month. ci-triage waits until Jan 1.` |
| `rejected`, paused | `The plan paused run 12` | `The 5-hour window is full. coding-agent resumes at 23:00.` |

For an ask, the title ends "asks to go on" in the place of "wait": `Account at 94%: run 12 asks to go on`. An ask has its own approval, so each ask is one push. The time is "23:00" on the same day, "Thu 14:00" within 6 days, else "Jan 1".

The grouping rule: the ceiling, the agents share and the API cap hold every agent of the pool. The notifier collects the queued holds of one reason and one reset time for 2 seconds, and sends one push that names each agent. A later hold with the same reason and reset time sends no new push while a run of that push still waits. When each of those runs leaves the hold (it starts or it ends), the next hold sends a new push. A run that leaves the hold within the 2 seconds drops out of the push, and an empty group sends nothing. A hold of one agent (`agent`) groups the same way for that agent only: one push for each agent, which names each held run of it. `platform/notify/budget-push.ts` holds the rule.

## 6. Out of scope

- The page. The failure view task built it from this data.
- A live `model.error` line in the stream of a run. The failed request is on the run when it ends.
- The status of a failed call that the ledger replays after a restart. It keeps its text, and its status is null.
