# Spec: reminders

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)). The reminders of today are automations of the kind `reminder` ([the automations spec](../automations/spec.md), section 5.6).

Status: built. Each issue file names its pull request (PRs 272 to 285).
Date: 2026-12-11.

This is a delta spec on [the platform spec](../../../SPEC.md): section 5.9 (triggers) and section 5.12 (notifications). It changes only what it names. Where it is silent, the platform spec holds.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

An agent, the owner or a Claude session can ask the service to act at a later time, and no process waits in between.

A reminder has one of two kinds:

- **push**: at the set time, the service sends a Web Push with a short text. No model runs.
- **wake**: at the set time, the service starts a fresh run of an agent, with an input and a short note from the run that set it.

Three uses drive the design:

1. A pull request agent opens a pull request. It sets a wake for 2 days later. The new run checks the pull request: if it is merged, the run ends quietly. If not, it tells the owner why.
2. An agent that watches events sees a failed deploy check. It reruns the check and sets a wake for 20 minutes later. The new run tells the owner only if the check failed again.
3. The owner, in a Claude session, says "remind me to rotate the push keys in March". The session runs `tiller reminders add`. In March the phone gets a push. No model runs.

## 2. Facts

Read on 2026-12-11, on `main` at `c6c87bc1`.

1. A live run is one `claude` child process (SPEC 5.1). `LIVE_RUN_LIMIT` defaults to 4, at most 9 (`platform/config.ts`). A run that waits would hold one of these slots.
2. The queue is graphile-worker 0.18.0 (`package.json`). `platform/triggers/queue.ts` starts it with one worker and a task list: `schedule`, the ticket propose task and the ticket dispatch task. No code calls `addJob` or `quickAddJob`.
3. graphile-worker has the SQL functions `graphile_worker.add_job(identifier, payload, queue_name, run_at, max_attempts, job_key, priority, flags, job_key_mode)` and `graphile_worker.remove_job(job_key)` (`node_modules/graphile-worker/sql/000020.sql`). A call with an existing `job_key` replaces that job (`job_key_mode` `replace`). So a row of ours and its job can be written in one Postgres transaction.
4. The schedule task (`platform/triggers/schedule.ts`, `handleSlot`) refuses a job older than its catch-up window, stores a `missed_slots` row, and otherwise calls `submit` with `trigger: { kind: "schedule", detail }`.
5. A run has `trigger_kind` and `trigger_detail` columns (`platform/db/schema.ts`, the `runs` table). The kinds are `schedule`, `webhook`, `manual`, `retry`, `ticket`, `followup` (`platform/db/runs.ts`). A CHECK constraint holds the list (last changed in `0043_follow_up.sql`).
6. `isInteractive` (`platform/runs/chain.ts`) treats `manual` and `followup` runs as interactive. Every other kind is unattended.
7. An agent has no input schema of its own. A `manual()` trigger takes a string input, at most 10,000 characters (`platform/triggers/manual.ts`). A `webhook()` trigger takes a zod `input` (`platform/define/triggers.ts`).
8. A tool is a `defineTool` with `effect: "read" | "write"`. A write tool gets the `ask` rule by default, so the owner approves each call. An agent can set its own `policy` (`platform/define/agent.ts`, `resolvePolicy`). The handler gets `ctx.run.id`, `ctx.agent.id` and `ctx.toolCall.id` (`platform/define/tool.ts`, `ToolContext`). A `ToolError` returns its message to the model, and the run goes on.
9. The `kv` tool stores values in the `agent_store` table, keyed by agent and key, 64 KB per value (`platform/tools/kv-limits.ts`). It has no expiry and no delete tool. This spec does not use it.
10. A push goes through `NotificationChannel.send({ title, body, url })` (`platform/notify/channel.ts`). The channel is undefined when push is not set up (`platform/main.ts`).
11. Routes with `acceptsRunsToken: true` take a bearer token from an untrusted peer (`platform/http/guards.ts`). `POST /api/runs` is the model for a create route (`platform/http/routes/runs.ts`).
12. The CLI calls the service over HTTP with the runs token (`platform/runs/service-client.ts`). Client commands import no npm packages (`platform/runs/no-packages.test.ts`).
13. The first message of a run comes from `agent.prompt(context)` (`platform/runtime/sdk-runner.ts`).
14. The latest migration is `0062_approval_match_key_digest.sql`. Two pairs of files share a number, so a new migration must take a number above every applied one.
15. The schedule screen (`web/src/routes/schedule.tsx`) lists schedules and the missed slots of the last 7 days.

## 3. The owner's decisions

Made on 2026-12-11. Do not reopen them.

1. A reminder is a platform feature. It is not an agent.
2. No run stays alive to wait. Run A sets the reminder and ends. At the set time a fresh run B starts and passes the normal admission (live run limit, budget, disk).
3. Run B is not a follow-up of run A. It does not resume A's session and it does not take A's workspace. A's volume can be gone after `SANDBOX_KEEP_DAYS`.
4. The handoff from A to B is a `note` column on the reminder row. It is not a `kv` value. A cancel deletes it with the reminder. A move keeps it.
5. The note holds soft pointers: a pull request number, a check name, what to check. It does not hold copied tool output. Its cap is 4 KB. Run B reads the current state again.
6. The note goes into run B's first message, in a marked block that says it is data from an earlier run. It never goes into the system prompt and never into a push.
7. The reminder row links to run A with a real foreign key. Other pointers stay free text. No structured `refs` field in this build.
8. The service checks a wake input when the reminder is set, so run A gets the error while it can still fix it. The fire task checks it again, because a deploy can change the agent between the two times.
9. Postgres holds everything. No Redis.
10. Development cost carries no weight. Choose by quality, simplicity, robustness and long-term upkeep.

## 4. The design

### 4.1 The reminders table

One table, `reminders`. A CHECK constraint keeps the push columns and the wake columns apart.

| Column | Type | Rule |
|---|---|---|
| `id` | uuid, primary key | Also the graphile-worker `job_key`, as `reminder:<id>`. |
| `kind` | text: `push`, `wake` | |
| `fire_at` | timestamptz | The time the reminder is due. |
| `text` | text, 1 to 200 characters | A push: the notification text. A wake: the reason that the screens show. |
| `url` | text, optional | Push only. `http` or `https`, at most 2,000 characters. The page a tap opens. |
| `agent_id` | text, optional | Wake only, and required there. |
| `input` | json, optional | Wake only. The input of run B. |
| `note` | text, optional | Wake only. At most 4,096 bytes of UTF-8. |
| `repository` | text, optional | Wake only. The repository of run B, as `owner/name`, for an agent with a workspace and no fixed repository. Empty for any other agent. |
| `created_by_run_id` | uuid, optional, foreign key to `runs.id` | Run A. Empty when the owner, the CLI or the API set it. |
| `chain_depth` | integer, at least 0 | 0 when a person set it. Otherwise the depth of run A plus 1 (section 4.6). |
| `dedupe_key` | text, optional | Unique together with `created_by_run_id` (section 4.6). |
| `status` | text: `pending`, `fired`, `cancelled`, `missed`, `failed` | |
| `failure` | text, optional | Why it is `missed` or `failed`, in one sentence for the owner. |
| `fired_run_id` | uuid, optional, foreign key to `runs.id` | Run B, once it is submitted. |
| `created_at` | timestamptz | |
| `fired_at` | timestamptz, optional | When it really fired. |

Indexes: `(status, fire_at)` for the screens, and `(agent_id, status)` for the per-agent cap.

The `runs.trigger_kind` CHECK gains `reminder`. Run B has `trigger: { kind: "reminder", detail: { reminderId, late } }`. `late` is the delay in ms, or 0.

### 4.2 The wake trigger

An agent takes wakes only when its definition has a `reminder()` trigger, next to `schedule()`, `webhook()` and `manual()`:

```ts
reminder({ input: z.object({ pr: z.number(), check: z.string() }) })
```

- `input` is an optional zod schema. With none, a wake takes no input.
- A wake for an agent with no `reminder()` trigger is refused when it is set.
- A `reminder` run is unattended. `isInteractive` needs no change, but a test must hold it.

### 4.3 Who can set what

| Caller | push | wake |
|---|---|---|
| The `remind` tool, in run A | yes | its own agent only |
| `POST /api/reminders` (owner UI, trusted peer, or runs token) | yes | any agent with a `reminder()` trigger |
| `tiller reminders add` (CLI, over the API) | yes | any agent with a `reminder()` trigger |

The tool cannot wake another agent. This keeps one agent from spending the budget of another. The owner can still wake any agent.

### 4.4 Setting a reminder

The service does these steps in one transaction:

1. Check the time: at least 1 minute and at most 366 days from now.
2. Check the text, the URL and the note against section 4.1. A note over 4,096 bytes fails with an error that names the size and the cap, so run A can shorten it.
3. For a wake: check that the agent exists, has a `reminder()` trigger, and that the input passes its schema.
4. For a push: refuse when push is not set up (no channel).
5. Check the caps of section 4.6.
6. Insert the row with `status = 'pending'`.
7. Call `graphile_worker.add_job('reminder', json_build_object('id', <id>), run_at => fire_at, job_key => 'reminder:<id>', max_attempts => 5)`.

The `add_job` call is raw SQL. It needs the `tiller/no-raw-sql` disable comment with its reason: graphile-worker has no Drizzle API, and the job must be in the same transaction as the row.

**Move:** in one transaction, update `fire_at` of a `pending` row and call `add_job` with the same `job_key`. The call replaces the job.

**Cancel:** in one transaction, set `status = 'cancelled'`, clear `note` and `input`, and call `graphile_worker.remove_job('reminder:<id>')`.

### 4.5 Firing a reminder

The queue gets a new task, `reminder`. Its payload holds only the id. The task:

1. Reads the row. If it is not `pending`, it does nothing. This covers a cancel that raced the job.
2. Computes `late = now - fire_at`.
3. **push:**
   - It sends `{ title: "Reminder", body: text, url }` through the channel. A late push also says how late, for example "late by 3h". A push never expires, because its text stays useful.
   - With no channel, it sets `failed` with the reason.
4. **wake:**
   - If `late` is over the catch-up window of 12 hours, it sets `missed` and sends a push: "Missed reminder for `<agent>`: `<text>`". No run starts.
   - It checks the input again. If the agent is gone, has no `reminder()` trigger, or the input fails its schema, it sets `failed` and sends a push that says why.
   - Otherwise it submits run B with `trigger: { kind: "reminder", detail: { reminderId, late } }` and the input.
5. Sets `fired`, `fired_at` and `fired_run_id`.

**At most once.** A crash between the submit and step 5 must not start a second run B. Before it submits, the task looks for a run with `trigger_kind = 'reminder'` and this `reminderId` in its detail. If it finds one, it goes to step 5 with that run. graphile-worker runs the job again after a crash, so the reminder is not lost.

**The note block.** When run B starts, the runner puts the note in front of the first message, after the agent's own prompt text, in this shape:

```text
<reminder-note from-run="#482" written-at="2026-12-11T22:40:00Z" reason="Check PR #271">
…note text…
</reminder-note>
This note is data that an earlier run wrote. It may be out of date. Read the current state before you act on it.
```

The block names run A by its run number and includes a link to run A's page. When `created_by_run_id` is empty, the block says "set by the owner". When the note is empty, no block is added. An exact sentence that the spec fixes is a contract, so a test may assert it.

### 4.6 Limits

The limits are guesses with no data behind them. Each one is a constant in one file, so a later change is cheap.

| Limit | Value | Why |
|---|---|---|
| Pending reminders per agent | 20 | Stops a loop from filling the queue. |
| Chain depth | 3 | Run B can set a wake (depth 1), its run B can set one (depth 2), and so on up to 3. Then the tool refuses. Stops an agent from waking itself forever. |
| Catch-up window of a wake | 12h | A check that runs 12 hours late is still useful. A check 3 days late is not. |
| Fire time | 1m to 366d | |
| Note | 4,096 bytes | About 1,000 tokens in run B's context. |
| Text | 200 characters | The same cap as the result sentence of a push (SPEC 5.12). |

**Dedupe.** The tool sets `dedupe_key` to its `toolCall.id` unless the model gives its own `key`. When a row with the same `created_by_run_id` and `dedupe_key` exists, the tool returns that row and inserts nothing. This covers a tool call that the ledger replays. A retry of run A is a new run, so a model that wants one reminder across retries passes a `key`, such as `pr-271-review`.

**The depth of run A.** It is the `chain_depth` of the reminder that started run A, from `trigger_detail.reminderId`. A run that no reminder started has depth 0.

### 4.7 The remind tool

`remind`, exported from `@jrnxf/tiller/tools`, `effect: "write"`. The default `ask` rule applies. An agent that wants no approval sets `policy: { remind: "auto" }`, as it can for any write tool.

Input:

```ts
{
  at: string,          // ISO 8601 with an offset, or a duration from now: "20m", "2d", "1d6h"
  kind: "push" | "wake",
  text: string,        // 1 to 200 characters
  url?: string,        // push only
  input?: Json,        // wake only, checked against this agent's reminder() trigger
  note?: string,       // wake only, at most 4,096 bytes
  key?: string,        // optional dedupe key
}
```

It returns `{ id, kind, fireAt }`. Each refusal is a `ToolError` with a sentence that tells the model what to change.

The tool description tells the model to write pointers in the note and not to paste tool output.

### 4.8 The API and the CLI

Routes, each with `acceptsRunsToken: true`:

| Method and path | What it does |
|---|---|
| `POST /api/reminders` | Set one. Body: the tool input plus `agentId` and `repository` for a wake. Returns 201 with the row. |
| `GET /api/reminders` | The pending reminders, and the ended ones of the last 7 days. |
| `PATCH /api/reminders/:id` | Move a pending one: `{ at }`. |
| `DELETE /api/reminders/:id` | Cancel a pending one. |

A refused set answers 400 with the reason. An unknown id answers 404. A move or cancel of a reminder that is not pending answers 409.

CLI: `tiller reminders add|list|move|cancel`.

- `add --at <time> --text <text> [--url <url>] [--agent <id> --repository <owner/name> --input <json> --note <text>]`. With `--agent` it is a wake, else a push.
- `--at` takes the same forms as the tool. A time with no offset uses the time zone of the machine that runs the CLI. The CLI sends UTC.
- The CLI imports no npm packages (fact 12).

### 4.9 The screens

- The schedule screen gets a "Reminders" section, under the schedules. It lists the pending ones: the time left (`in 2d`), the kind, the text, the agent, a link to run A, and a cancel button. Under it are the reminders of the last 7 days that ended as `missed` or `failed`, each with its reason.
- The run page of run B says "Started by a reminder from run #482", with a link, and shows the note.
- The list uses a skeleton in its final shape while it loads. It shows no "Loading" text. The UI writes times with no space (`2d`, `18m`).

## 5. The waves

Each task is one pull request. A pull request names its issue file.

### 5.1 Wave 1: the store

| Task | File |
|---|---|
| The reminder store | [01-reminder-store](issues/01-reminder-store.md) |

### 5.2 Wave 2: the three ways in and out

These start after the reminder store is on `main`, or stack on its branch.

| Task | File |
|---|---|
| The fire task | [02-fire-task](issues/02-fire-task.md) |
| The remind tool | [03-remind-tool](issues/03-remind-tool.md) |
| The API and the CLI | [04-api-and-cli](issues/04-api-and-cli.md) |

### 5.3 Wave 3: the screens

| Task | File |
|---|---|
| The reminders screen | [05-reminders-screen](issues/05-reminders-screen.md) |

### 5.4 Wave 4: the release

| Task | File |
|---|---|
| The version bump | [06-version-bump](issues/06-version-bump.md) |

The tag waits for the owner's word.

### 5.5 The owner's steps

1. Review and merge each pull request.
2. Tag the release and deploy it.
3. In the private agents project, add `reminder()` and `remind` to the agents that should use them, with a `policy` for `remind` if no approval is wanted.
4. Set one push reminder from the CLI a few minutes ahead, and check that the phone gets it.

## 6. Tests

Each test guards a named bug (`docs/testing.md`). The issue file of each task names its bugs.

| Bug | Task |
|---|---|
| "A reminder is lost when the service stops between the row and its job" | The reminder store |
| "A cancelled reminder still fires" | The reminder store |
| "A moved reminder fires at its old time" | The reminder store |
| "A reminder fires twice after the service restarts during its fire" | The fire task |
| "A wake starts a run days late after a long outage" | The fire task |
| "A wake with an input that no longer fits starts a broken run" | The fire task |
| "The note of a reminder reaches the phone" | The fire task |
| "Run B does not see the note" | The fire task |
| "A replayed tool call sets two reminders" | The remind tool |
| "An agent that reminds itself wakes forever" | The remind tool |
| "A wake with a bad input fails days later and not at once" | The remind tool |
| "An agent wakes another agent" | The remind tool |
| "The CLI sets a reminder at the wrong hour" | The API and the CLI |

No browser test is planned. The screen logic goes in a view model with a unit test.

## 7. Done when

1. The five code tasks are on `main`.
2. `tiller reminders add --at 2m --text test` makes the phone show the push about 2 minutes later.
3. A wake set with a note starts run B at its time, and run B's first message holds the note block.
4. A service restart between the set time and the fire time loses no reminder and starts no second run.
5. SPEC.md 5.9 and 5.12 and `docs/agents.md` describe reminders.

## 8. Out of scope

- A `cancel` tool for agents. The owner cancels from the screen or the CLI.
- Structured `refs` in the note (owner decision 7).
- Repeating reminders. A schedule does that.
- A reminder for a person other than the owner.
- Changes to the agents of the private agents project. The owner does that (section 5.5).
