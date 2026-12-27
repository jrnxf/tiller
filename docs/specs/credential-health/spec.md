# Spec: credential health

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built. Each issue file names its pull request (PRs 298 to 300, 363, 385 and 386).
Date: 2026-12-12.

This is a delta spec on [the platform spec](../../../SPEC.md): section 5.3 (run lifecycle), 5.10 (usage budget) and 5.12 (notifications), and on [the run failure spec](../run-failure.md). It changes only what it names. Where it is silent, those specs hold.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

When the model API refuses the credential of a pool, the service stops that pool at once and tells the owner one time, in one place.

Today a refused credential fails each run of the pool, one by one. Each failure sends its own "Run failed" push, and no push names the credential.

The incident that drives this build, from the run history (172 runs, Nov 30 to Dec 12):

- On Dec 4 and 5, one revoked `CLAUDE_CODE_OAUTH_TOKEN` failed 10 runs of 3 agents: `ci-triage`, `event-watcher` and `coding-agent`.
- Each run failed with "Failed to authenticate: OAuth token revoked".
- The owner got 10 separate failure pushes, and no single alert that said "the plan token is dead".

## 2. Facts

Read on 2026-12-12, on `main` at `c1bf4cba`.

1. The service has two pools, `plan` and `api`. Each pool has one credential: `CLAUDE_CODE_OAUTH_TOKEN` for `plan`, `ANTHROPIC_API_KEY` for `api` (`platform/runtime/env.ts`, `credentialVariables`). An agent names its pool in its file (`platform/define/agent.ts`).
2. The service reads both credentials one time, in `loadConfig` (`platform/config.ts`, `planToken` and `apiKey`). A new value takes effect only after a restart. A deploy writes the env file from the deploy vault and restarts the service (`AGENTS.md`, "Add an environment variable").
3. The Dec 4 and 5 runs failed with kind `result`, so they got the `schema` layer. Two commits on Dec 5 changed this:
   - `dd9d762e` added the failure kind `model_api`. `claude` 2.1.332 ends a run on a model API error with a result of subtype `success`, `is_error` true and terminal reason `api_error`. The runner now maps it to `model_api` (`platform/runtime/runner.ts`, the 401 comment at the `model_api` kind).
   - `bd34ec2a` added the typed cause (`platform/runs/failure-cause.ts`). A cause with status 401 or 403 has the class `credential` (`failureClass`).
   So a revoked token today fails each run with layer `model_api`, status 401 and class `credential`. The gap is that the class acts on one run, not on the pool.
4. The status of a model API error comes from two trusted places, never from text (run failure spec 2.2 and 3):
   - A run with a workspace runs `claude` in a sandbox. Its requests pass the model proxy, which adds the credential of the host (`platform/model-proxy/proxy.ts`). The proxy stores each request in `model_requests`, with `status`, `error_type`, `pool` and `upstream_request_id`. `readFailedModelRequest` (`platform/db/model-requests.ts`) gives the failed record of a run. The result of the sandbox is not trusted: the runner sets its status to null (`RunFailure`, kind `model_api`).
   - A run with no workspace runs `claude` on the host with the credential in its env. Its result carries `api_error_status`, and the runner keeps it as the status.
5. `statusOf` (`platform/runs/error-status.ts`) maps the error type of an error event inside a 200 stream to its status: `authentication_error` is 401, `permission_error` is 403, `billing_error` is 402.
6. The model proxy makes its own refusals with status 402, 413, 429, 500 and 502 (`apiError` calls in `platform/model-proxy/proxy.ts`). It never makes a 401 or a 403. A refusal of the proxy has `refusal` set in its record, and `causeOf` gives it the layer `model_proxy`. So a 401 with layer `model_api` always came from the model API.
7. A queued run that cannot start yet is held, not failed. `claim` in `platform/runs/executor.ts` returns `"held"`, the run goes to `parked`, and `unpark` or `scheduleRecheck` puts it back in the queue. The budget check (`enforcer.checkStart`) and the room check (`admission.admit`) both hold this way. A held run has a typed cause (`Executor.hold`) and a reason sentence (`holdReason`).
8. A live run that the plan rejects (a 429 of a full plan window) does not fail. `enforcer.stop` gives a `budgetStop`. The executor opens a pause approval (`pauseApproval` in `platform/budget/enforce.ts`, `toolUseId` `budget:rejected`), moves the run to `waiting`, pauses its workspace, and resumes it on the same session at `resumeAt`. This needs a session id. `arm` sets no timer for an approval whose `resumeAt` is null.
9. A run state moves only as `allowedMoves` says (`platform/runs/lifecycle.ts`). A `running` run cannot go back to `queued`.
10. The notifier sends one "Run failed" push for each failed run (`platform/notify/notifier.ts`, the `state` case). Budget pushes go through `createBudgetPusher` (`platform/notify/budget-push.ts`), which groups holds of one reason into one push.
11. `GET /api/events` is the SSE stream of all live runs. Its first frame is a `snapshot` (`platform/http/routes/events.ts`). The web app frame is `web/src/components/shell.tsx`, which wraps every page.
12. The model proxy allows `POST /v1/messages` and `POST /v1/messages/count_tokens` only (`PATHS` in `platform/model-proxy/proxy.ts`). `claude` sends both with the plan token through the proxy.
13. The latest migration is `0065_reminder_repository.sql`.

## 3. Decisions

The owner proposed the shape. The code changes it in five places. Each change is marked "changed from the proposal".

1. **One trigger: a 401 with layer `model_api`.** A 403 and a 402 do not pause the pool in this build. See 4.1.
2. **The pause is per pool.** A 401 of the plan pool pauses `plan`. The `api` pool keeps running, and the other way round.
3. **The pause lives in Postgres**, so a restart or a deploy keeps it. The resume check decides when it ends, not the restart.
4. **A queued run of a paused pool is held**, as a budget hold is. It is not failed. Changed from the proposal: a retry, a follow-up and a manual start of a paused pool are held too, as each is a new queued run.
5. **A live run that gets a 401 pauses, as a plan rejection does.** It moves to `waiting` and resumes on its session when the pool resumes. Changed from the proposal: the proposal named only new runs. A live run would otherwise fail and lose its work.
6. **The resume check is a real call to the model API with the credential of the pool.** It runs at each start of the service, when the owner presses "Check now", and every 30m while the pool is paused. Changed from the proposal: a restart alone does not resume the pool. A restart with the same dead token would let the queue fail again.
7. **One push at the pause, and one push at the resume.** Changed from the proposal: the proposal named one push. The resume push confirms the fix to the owner, who is usually away from the console after a deploy.
8. **No "Run failed" push for a run that the pause covers.** Changed from the proposal: the proposal did not name it. Without this rule the owner still gets one push for each run that failed with no session.

## 4. The design

### 4.1 How a 401 is told apart from other model API errors

The rule is one pure function, `isCredentialRefusal(cause)`, in `platform/runs/failure-cause.ts`:

```ts
// True when the model API refused the credential of the pool itself.
export function isCredentialRefusal(
  cause: Pick<FailureCause, "layer" | "status" | "errorType">,
): boolean {
  return cause.layer === "model_api" && statusOf(cause) === 401
}
```

It reads the typed cause that `causeOf` already makes, so it reads no text. It covers both paths of fact 4:

| Run | Where the 401 comes from |
|---|---|
| With a workspace | The record of the model proxy: `status` 401, or an error event with `error_type` `authentication_error` in a 200 stream (`statusOf` gives 401) |
| With no workspace | `api_error_status` 401 of the result of `claude` on the host |

A forged 401 in the result of a sandbox does not count: the runner sets its status to null (fact 4), so `causeOf` gives no status. A proxy refusal never counts: it has the layer `model_proxy` (fact 6).

Why 401 alone:

| Status | Error type | Pool-wide? | In this build |
|---|---|---|---|
| 401 | `authentication_error` | Yes. The credential is bad for every request | Pauses the pool |
| 403 | `permission_error` | No. The API sends it for one model or one feature that the account may not use. Other requests of the pool can pass | Fails the run, as today (class `credential`) |
| 402 | `billing_error` | Yes for the `api` pool. The fix is a credit top-up, with no restart | Open point 1 |
| 429, 5xx | `rate_limit_error`, `overloaded_error`, `api_error` | No. They pass by themselves | As today (class `unreachable`, plan pause for a full window) |

The run history holds 10 failures with 401, and no 402 or 403. So no data shows how often a 402 or a 403 happens.

### 4.2 The pause state

The migration `0066_credential_pauses.sql`. Take a number above every migration on `main` at build time.

```sql
-- Up Migration
CREATE TABLE credential_pauses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool text NOT NULL CHECK (pool IN ('plan', 'api')),
  paused_at timestamptz NOT NULL DEFAULT now(),
  -- The run whose 401 paused the pool.
  run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
  status integer NOT NULL,
  error_type text,
  upstream_request_id text,
  -- The last resume check: when, and its HTTP status or "error".
  checked_at timestamptz,
  check_result text,
  resumed_at timestamptz,
  resumed_by text CHECK (resumed_by IN ('check', 'owner'))
);

-- One open pause per pool.
CREATE UNIQUE INDEX credential_pauses_open
  ON credential_pauses (pool) WHERE resumed_at IS NULL;
```

- An open row (`resumed_at` null) means the pool is paused. A closed row is history.
- The row never holds the credential, and no hash of it.
- The unique index makes the pause idempotent. When two runs get a 401 at the same time, the second insert conflicts and does nothing (`ON CONFLICT DO NOTHING`). So only the first 401 sends a push.

A module `platform/runs/credential-health.ts` owns the state:

```ts
export type CredentialHealth = {
  /** The open pause of a pool, or null. Sync: read from memory. */
  paused(pool: Pool): CredentialPause | null
  /** Opens a pause. Returns false when the pool was paused already. */
  pause(pool: Pool, from: { runId: string; cause: FailureCause }): Promise<boolean>
  /** Runs the resume check now. Resumes the pool when it passes. */
  check(pool: Pool, by: "check" | "owner"): Promise<CheckResult>
  /** Reads the open pauses at the start, and checks each. */
  recover(): Promise<void>
  close(): void
}
```

It keeps the open pauses in memory, so `claim` reads them with no database call. Each write goes to Postgres first, then to memory.

### 4.3 The queue hold

In `claim` (`platform/runs/executor.ts`), for a new run, before the budget check:

1. Read the pool of the agent.
2. If `credentialHealth.paused(pool)` is not null, release the room (`admission.release`) and return `"held"`. Set no recheck timer. The resume calls `wake()`.

The check comes before the budget check, so a paused pool sends no budget push.

The hold of the run (`Executor.hold`) is a `FailureCause`:

| Field | Value |
|---|---|
| `layer` | `model_api` |
| `status` | The status of the pause row (401) |
| `errorType` | The error type of the pause row |
| `requestId`, `upstreamRequestId` | From the run that paused the pool |
| `limits` | Empty |

`failureClass` gives it the class `credential`, so the failure view of the run page shows "Fix the credential" with no new code. The reason sentence (`holdReason`): "Waits for a working plan token." (or "API key" for the `api` pool).

A resume of a `waiting` run (`resuming` in the executor) checks the pause too, so a manual approve of a credential pause while the pool is still paused holds the resume.

### 4.4 A run that is live at the first 401

The run ends with `outcome.status === "failed"`. In the `failed` case of the executor, after the plan rejection (`budgetStop`) and before `fail`:

1. Make the cause as `fail` does today (`readFailedModelRequest`, then `causeOf`).
2. If `isCredentialRefusal(cause)`:
   1. `credentialHealth.pause(pool, { runId, cause })`.
   2. If the stream has a session id, open a credential pause approval and move the run to `waiting`, as the plan rejection does (fact 8). Pause its workspace. The run does not fail.
   3. If the stream has no session id, fail the run as today. The pause push names it.

The credential pause approval:

| Field | Value |
|---|---|
| `kind`, `toolName` | `budget` |
| `toolUseId`, `matchKey` | `budget:credential` |
| `input` | `{ budget: "credential", pool }` |
| `question` | `The model API refused the plan token. Resume this run?` |
| `effect` | `The service resumes the run on the same session when the plan token works again. Approve to resume it now. Deny to stop the run.` |
| `resumeAt` | null. `arm` sets no timer, so the resume of the pool answers it |

Other live runs of the same pool get their own 401 on their next model request. Each pauses the same way, and the pause insert is a no-op for them. The service does not cut a live run on purpose: a live run with a 401 has already stopped, and a live run with no 401 yet can still finish a tool call.

A run that the owner cancels while it waits for the pool ends as `cancelled`, as today.

### 4.5 The resume check

One call to the model API with the credential of the pool, made by the service on the host, not through a sandbox:

```http
POST https://api.anthropic.com/v1/messages/count_tokens
authorization: Bearer <plan token>        (plan pool)
anthropic-beta: oauth-2025-04-20          (plan pool)
x-api-key: <API key>                      (api pool)
anthropic-version: 2023-06-01

{"model": "<the cheapest model in platform/budget/prices.ts>",
 "messages": [{"role": "user", "content": "ok"}]}
```

- The headers come from the same function as the proxy (fact 12), moved to a shared module, so the check and a run send the credential the same way.
- `count_tokens` makes no model output, so it costs no tokens. Unverified: that `count_tokens` answers 401 for a revoked plan token. Issue 03 checks it live before the build relies on it. If it does not, the check uses `POST /v1/messages` with `max_tokens` 1 on the cheapest model.

| Answer | What the service does |
|---|---|
| 2xx | The check passes. Resume the pool (below) |
| 401 | The check fails. Keep the pause. Store `checked_at` and `"401"` |
| Any other status, or no answer in 10s | The check says nothing about the credential. Keep the pause. Store `checked_at` and the status or `"error"` |

Only a 2xx resumes. A network error must not resume a pool with a dead token.

When the check runs:

1. At each start of the service, for each open pause (`recover`). A deploy with a new token restarts the service, so this is the normal path after a fix.
2. When the owner presses "Check now" in the console: `POST /api/credentials/:pool/check`. The answer is the new state of the pool.
3. Every 30m while a pool is paused. A token cannot change without a restart (fact 2), so this timer only heals a pause from a 401 that the API sent in error. The run history has no such 401, so no data shows how often it happens. The cost is one free call each 30m.

The resume, in this order:

1. Close the row: `resumed_at` now, `resumed_by`.
2. Approve each open credential pause approval of the runs of the pool, as `service`. The executor resumes each on its session.
3. Call `wake()`, so the held queued runs go back to the queue in their order.
4. Send the resume notice (4.6).

The runs then pass the normal admission: the live run limit, the budget and the room. A long queue does not start all at once.

### 4.6 The push

One push at the pause, one at the resume. The pause push is sent from the `credential` notice of the executor, after the insert that opened the row, so a second 401 sends nothing.

| When | Title | Body | URL |
|---|---|---|---|
| Pause, plan pool | `Plan token refused: plan agents stopped` | `The model API answered 401 to run 12 of ci-triage. New plan runs wait. Put a new CLAUDE_CODE_OAUTH_TOKEN in the deploy vault and deploy.` | The home page |
| Pause, api pool | `API key refused: API agents stopped` | `The model API answered 401 to run 12 of ci-triage. New API runs wait. Put a new ANTHROPIC_API_KEY in the deploy vault and deploy.` | The home page |
| Resume | `Plan token works again` (or `API key works again`) | `4 runs of 3 agents go on. The pool was stopped for 14h.` When no run waits: `No run waited. The pool was stopped for 14h.` | The home page |

- The body names the first run only. The banner lists the rest.
- The push holds no part of the error text and never the credential.
- A run whose cause is a credential refusal of a paused pool sends no "Run failed" push (decision 8). The rule sits in the `state` case of the notifier: it reads `failureCause` of the run and the open pause of its pool.

### 4.7 The console banner

A banner at the top of every page, in `web/src/components/shell.tsx`, above `main`. It shows while a pool is paused, one banner for each paused pool.

```text
Plan token refused 14h ago. 6 runs of 3 agents wait.
Put a new CLAUDE_CODE_OAUTH_TOKEN in the deploy vault and deploy.
Last check 2m ago: 401.                                   [Check now]
```

- "Check now" calls `POST /api/credentials/:pool/check`. While the call runs, the button shows a spinner and stays the same width. A failed check updates the "Last check" line. A passed check removes the banner.
- The banner uses the danger tone of the design system. It has no close button: it goes away only when the pool resumes.
- Each run that waits shows the credential hold on its own page (4.3), so the banner does not list them.

The data:

- `GET /api/credentials` gives `{ pools: ApiCredentialPause[] }`, the open pauses only.
- `GET /api/events` sends a `credentials` frame after the `snapshot`, and again on each pause, check and resume. The banner reads the frame, so it shows and goes away with no reload.

```ts
type ApiCredentialPause = {
  pool: "plan" | "api"
  /** The env key that holds the credential. */
  variable: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY"
  pausedAt: string
  status: number
  runId: string | null
  /** The runs that wait for the pool: queued or paused. */
  waiting: { runs: number; agents: string[] }
  checkedAt: string | null
  checkResult: string | null
}
```

The CLI gets the same facts: `tiller runs list` prints one line above the runs while a pool is paused.

## 5. Out of scope

- A missing credential at start. The run fails with `MissingCredentialError`, as today. Open point 2.
- A change of the credential with no restart. The service reads it one time (fact 2).
- The GitHub App and other tool credentials. They have the `github` and `tool` layers.
- A browser test for the banner. Scored 40 of 100: the banner is one conditional render of one frame. Unit tests of the view cover it.

## 6. Open points for the owner

1. **402 `billing_error` for the `api` pool.** It stops every run of the pool, as a 401 does. The fix is a credit top-up, with no deploy, so the 30m check would find it. Recommendation: add it in a later change, after a 402 shows up in the run history. No 402 is in the history now.
2. **A missing credential.** An agent of a pool with no credential fails at each start. Recommendation: no change. The deploy vault sets both keys, and no run in the history failed this way.

## 7. Waves

| Wave | Issues |
|---|---|
| 1 | [01 the pause store](issues/01-pause-store.md) |
| 2 | [02 pause and hold](issues/02-pause-and-hold.md), [03 the resume check](issues/03-resume-check.md) |
| 3 | [04 the pushes](issues/04-pushes.md), [05 the console banner](issues/05-console-banner.md) |
| 4 | [06 the version bump](issues/06-version-bump.md) |

## 8. Done when

1. A 401 of the model API on one plan-pool run opens one pause row, and sends one push.
2. Each later plan-pool run waits as `queued` with the credential hold. None fails. The `api` pool runs on.
3. A run that was live at the 401 waits as `waiting`, and resumes on its session after the fix.
4. After a deploy with a new token, the check at start passes. The pool resumes, the held runs start in order, and one resume push comes.
5. A restart with the same dead token keeps the pool paused.
6. The banner shows on every page while the pool is paused, and goes away on the resume with no reload.
7. A forged 401 in the result of a sandbox pauses nothing.
8. `bun preflight` passes.
