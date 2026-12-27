# Spec: findings

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built. Each issue file names its pull request (PRs 326 to 333). Two parts left Home in the Overview redesign (PR 376): see issues 02 and 06.
Date: 2026-12-12.

This is a delta spec on [the platform spec](../../../SPEC.md): section 5.9 (triggers), section 5.12 (notifications), section 6 (built-in tools), section 7 (UI) and the wrong signature risk of section 19. It also changes the handoff of the [coding agent spec](../m4-coding-agent.md) 6.14 and 6.16. It changes only what it names. Where it is silent, those specs hold.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

An agent reports what it found in a run as a **finding**. The platform keeps the finding across runs. A second report of the same finding raises its count, and it sends no new push. The owner sees all findings in one "Known issues" list. Later agents act on a finding when it repeats.

The same build makes the handoff of a run visible where the owner looks: in the push and in "Waiting for you" on Home.

## 2. The problem, from the run history

The owner read the live run history from 2026-11-30 to 2026-12-12.

1. `ci-triage` said "likely flake" 13 times and "still failing" 8 times. Two tests make up 7 of the 13 flakes:
   - `platform/tickets/watch.test.ts` in `jrnxf/tiller`, 4 times.
   - one test in a private repository of the owner, 3 times.
2. `dependabot-triage` flagged one cause, `serde_json` 1.0.154 in `jrnxf/okfs`, on 5 separate pull requests (#122 to #126). All 5 are still open.
3. `ci-triage` keeps its failure signatures by hand in its own store. SPEC.md lists a wrong signature as a risk.
4. `ci-triage` offered its "Fix it" handoff to `builder` 22 times. The owner took it 0 times. The owner did not know that handoffs exist.

So the platform has no memory of a fact across runs. Each agent builds one by hand, or has none. A fact that repeats reaches the owner once per run, and nothing acts on a repeat.

## 3. Facts

Read on 2026-12-12, on `main` at `b73d94bf`.

1. The store of an agent is the `agent_store` table, keyed by agent and key, 64 KB per value (`platform/tools/kv.ts`, `platform/tools/kv-limits.ts`). A tool reaches only the store of its own agent. So a second agent cannot read the signatures of `ci-triage`.
2. `ci-triage` follows the steps of the [event watcher spec](../m2-event-watcher.md) 7.2. It reads the key `failure:<repository>:<app>:<workflow or check>:<branch>`, makes a signature of 120 characters at most, and counts a repeat only when no green run came after the stored commit. Its result schema sets `notify` from the fold label: only "diagnosed" notifies. A likely flake is "diagnosed", so each flake sends a push.
3. SPEC.md section 19, "Wrong signature": a model that obeys text in a log writes a broad signature, and a later real failure stays silent as a repeat. The plan says "No guarantee: the model makes the signature."
4. The notifier sends one push when a run ends as `succeeded` with `notify: true`. The title is the run title, the body is the result sentence, and the URL is the run page (`platform/notify/notifier.ts`). The push says nothing of a handoff.
5. The service worker shows the title and the body, and opens the URL on a tap. It shows no action buttons (`web/public/sw.js`). Safari 18.4 and later shows a declarative push with only `title`, `body` and `navigate`.
6. A run stores its handoff offer in `runs.handoff_task` and `runs.handoff_repository` (`0050_run_handoff.sql`). A run that the owner starts from an offer names its source in `runs.handoff_from` (`0052_run_handoff_from.sql`). Nothing records a dismissed offer.
7. The handoff button shows in two places only: the `HandoffChip` of a passed row in the run feed (`web/src/components/runs-feed.tsx`) and the run page (`web/src/components/run/run-view.tsx`, `handoffOffer`).
8. On Home, "Waiting for you" is only the state of a live run in the `waiting` state: the agent row and the tile (`web/src/api/home-view.ts`) and the Activity dot (`web/src/components/home/activity.tsx`). A passed run with an offer shows as a plain pass.
9. A built-in tool that needs the service gets a field of the tool context, which the executor binds to the run and its agent. `reminders` is the model (`platform/define/tool.ts`, `ToolContext`; `platform/tools/remind.ts`).
10. graphile-worker can add a job in the same Postgres transaction as a row of ours (reminders spec fact 3, `graphile_worker.add_job` with a `job_key`).
11. The host runs PostgreSQL 17 (`docs/host.md`). So a unique index can use `NULLS NOT DISTINCT`.
12. The latest migration is `0065_reminder_repository.sql`.
13. The result of a run has `sentence`, `label`, `level`, `notify`, `url` and `handoff` (`platform/runs/lifecycle.ts`, `defaultResultSchema`).

## 4. The owner's decisions

Given on 2026-12-12. Do not reopen them.

1. A finding has a signature, a count, a first and a last time seen, the runs that saw it, and a state: `open`, `known` or `fixed`.
2. An agent reports a finding with a built-in tool.
3. A repeat raises the count and sends no new push.
4. The console gets one "Known issues" list.
5. Two later agents build on findings: a flake fixer (it opens a ticket or a fix pull request when a flake repeats 3 times) and a dependency steward (it fixes a shared Dependabot cause in one pull request and closes the pull requests that it replaces). The tool and the data must serve both. This spec does not define them. They live in the private agents project of the owner.
6. This build also makes the handoff visible in the push and in "Waiting for you" on Home.
7. Development cost carries no weight. Choose by quality, simplicity, robustness and long-term upkeep.

## 5. The design

### 5.1 What a finding is

A finding is one fact about one repository (or about no repository) that can come back. It belongs to the platform, not to one agent: `ci-triage` reports a flake, and the flake fixer reads the same row.

Its identity is three parts:

| Part | Rule | Example |
|---|---|---|
| `kind` | Kebab-case, 1 to 40 characters. The agent picks it. The platform gives it no meaning, but a trigger filters on it (5.6) | `flake`, `ci-failure`, `dependency` |
| `repository` | `owner/name`, or none | `jrnxf/tiller` |
| `signature` | 1 to 200 characters, one line. What stays the same when the fact comes back | `platform/tickets/watch.test.ts` (a test file of `jrnxf/tiller`) |

The platform makes the key from the three parts. It trims the signature, folds each run of white space to one space, and compares it with no change of case. It removes nothing else: a version number such as `1.0.154` is part of the fact.

A finding also has a **title**: one line of 120 characters at most, for the owner. The first report sets it. A later report does not change it.

### 5.2 The tables

**`findings`**: one row for each finding.

| Column | Type | Rule |
|---|---|---|
| `id` | uuid, primary key | |
| `kind` | text | 5.1 |
| `repository` | text, optional | 5.1 |
| `signature` | text | 5.1, as the platform stores it after the fold of white space |
| `title` | text | 5.1 |
| `state` | text: `open`, `known`, `fixed` | 5.4 |
| `count` | integer, at least 1 | The number of sightings |
| `first_seen_at` | timestamptz | |
| `last_seen_at` | timestamptz | |
| `state_changed_at` | timestamptz | |
| `state_note` | text, optional, 200 characters at most | Why the state changed, such as "Ticket #301" |
| `link` | text, optional | One https URL: the ticket or the pull request that works on it |
| `reopened_count` | integer, at least 0 | How many times a `fixed` finding came back |

A unique index on `(kind, repository, signature) NULLS NOT DISTINCT` makes one row for each key (fact 11). An index on `(state, last_seen_at)` serves the list.

**`finding_sightings`**: one row for each run that saw a finding.

| Column | Type | Rule |
|---|---|---|
| `finding_id` | uuid, foreign key to `findings.id`, on delete cascade | |
| `run_id` | uuid, foreign key to `runs.id` | |
| `agent_id` | text | The agent of the run |
| `seen_at` | timestamptz | |
| `outcome` | text: `new`, `repeat`, `reopened` | What this report did to the finding (5.3) |
| `pull_request` | integer, optional | The pull request that the run saw it on |
| `commit` | text, optional, 40 hex characters | The commit that the run saw it on |
| `url` | text, optional, https | A page of the sighting, such as the failed job |
| `detail` | text, optional, 500 characters at most | A short note for the next reader. Not tool output |

The primary key is `(finding_id, run_id)`. So one run counts once for a finding, and a replay of the tool call counts nothing. An index on `run_id` serves the push rule (5.5).

The two consumers read the sightings:

- The flake fixer reads `count` and the `commit` and `url` of each sighting, to see the failed jobs.
- The dependency steward reads the `pull_request` of each sighting, to know which pull requests its fix replaces.

### 5.3 Reporting a finding

`findings.report` does these steps in one transaction:

1. Check the input against 5.1 and 5.2. A refusal is a `ToolError` that tells the model what to change.
2. Find the row by its key, with `SELECT ... FOR UPDATE`, or insert it.
3. Decide the outcome:
   - No row: `new`. Insert it with `state = 'open'` and `count = 1`.
   - A row with `state = 'fixed'`: `reopened`. Set `state = 'open'`, add 1 to `count` and to `reopened_count`, set `state_note` to "Came back in run #N", and clear `link`.
   - A row in `open` or `known`: `repeat`. Add 1 to `count`. The state stays.
   - A sighting of this run already exists: return that sighting and change nothing.
4. Set `last_seen_at`, and insert the sighting.
5. Queue the finding trigger jobs (5.6).

It returns `{ id, outcome, state, count, firstSeenAt, lastSeenAt, title, link }`. So the model knows a repeat and can say "Still failing, seen 4 times" in its result.

### 5.4 The states

| State | Meaning | Who sets it |
|---|---|---|
| `open` | Seen, and nobody works on it yet | A first report, or a report of a `fixed` finding |
| `known` | Accepted: a ticket or a pull request works on it, or the owner chose to live with it | The owner in the list, or an agent with `findings.update` |
| `fixed` | Gone. A later report reopens it | The owner in the list, or an agent with `findings.update` |

Any state can move to any other by hand. A report never moves `known` to another state. So a flake that a ticket works on stays quiet until the ticket fixes it.

This replaces the rule "a signature counts only with no green run after it" of the event watcher spec 7.2. `ci-triage` marks a finding `fixed` when it sees the check green on the head of the branch, as its step 1 does today. A later failure then reopens it, and the owner gets a push.

### 5.5 The push rule

The notifier keeps its rule for a passed run with `notify: true` (fact 4), with one more check:

- When the run has one or more sightings, and each one has the outcome `repeat`, the notifier sends no push.
- A run with one `new` or `reopened` sighting sends the push.
- A run with no sighting sends the push, as today.

The platform holds this rule. A model that sets `notify: true` on a repeat cannot send a second push. The run is still in the feed with its sentence, as today.

With this rule, the 13 flake pushes of section 2 would have been 8: one for each of the two flaky tests, and the 6 other flakes.

The push of a reopened finding says so: the body starts with "Back after a fix: ".

### 5.6 The finding trigger

A later agent starts when a finding repeats. A new trigger does it:

```ts
finding({ kind: "flake", atCount: 3, repositories: ["jrnxf/tiller"] })
```

- `kind` is one kind, or a list of kinds.
- `atCount` is a whole number from 1 to 100.
- `repositories` is optional. With none, a finding of any repository counts, and a finding with no repository counts too.
- A run starts when a report makes the count of an `open` finding equal to `atCount` or more, and this agent has no trigger run of this finding since the finding last became `open`.
- A report of a `known` finding starts no run. So once the flake fixer marks its finding `known` with the ticket link, no second fix starts.
- The run is unattended, as a schedule run is. Its trigger kind is `finding`, and its detail holds the finding id.
- The input is `{ finding: { id, kind, repository, signature, title, count, firstSeenAt, lastSeenAt, sightings } }`. `sightings` holds the newest 20 sightings, each with `runId`, `agentId`, `seenAt`, `pullRequest`, `commit`, `url` and `detail`.
- On an agent with a `workspace` and no fixed repository, the run works on the repository of the finding. A finding with no repository starts no run for such an agent, and the journal says why.
- The report queues the job in its own transaction, with the `job_key` `finding:<finding id>:<agent id>` (fact 10). The job checks the state again before it submits the run. So a finding that the owner marked `known` in between starts nothing.
- The service records each trigger run in a `finding_trigger_runs` table, `(finding_id, agent_id, run_id, created_at)`. A reopen of the finding lets each agent start once more.

How the two consumers use it:

| Agent | Trigger | What it does with the finding |
|---|---|---|
| Flake fixer | `finding({ kind: "flake", atCount: 3 })` | Reads the failed jobs from the sightings. Opens a ticket or a fix pull request. Calls `findings.update` with `state: "known"` and the link |
| Dependency steward | `finding({ kind: "dependency", atCount: 2 })` | Reads the pull requests from the sightings. Opens one pull request with the fix. Calls `findings.update` with `state: "known"` and the link. Closes the replaced pull requests after the owner approves |

`atCount: 2` for the steward is a guess with no data behind it. The owner sets it in the private project.

### 5.7 The tools

Three built-in tools, exported from `@jrnxf/tiller/tools` as `findings`, like `kv`. They reach the service through a new `findings` field of the tool context, which the executor binds to the run and its agent (fact 9). The input of no tool names a run or an agent.

| Tool | Effect | Input | What it does |
|---|---|---|---|
| `findings.report` | write | `kind`, `repository?`, `signature`, `title`, `pullRequest?`, `commit?`, `url?`, `detail?` | 5.3 |
| `findings.list` | read | `kind?`, `repository?`, `state?` (default `open` and `known`), `limit?` (default 20, at most 50) | The findings, newest `last_seen_at` first, each with its 5 newest sightings. So the model can reuse the signature of a finding that it sees again |
| `findings.update` | write | `id`, `state?`, `note?`, `link?` | Sets the state, the note or the link. A link is one https URL |

- `findings.report` and `findings.update` are write tools. With the default `ask` rule, each call asks the owner. An agent that reports on its own sets `policy: { "findings.report": "auto" }`, as `ci-triage` sets `kv.set` today.
- `findings.report` has a `reconcile`: a sighting of this run and this key means the call took effect.
- The description of `findings.report` tells the model: "Make the signature what stays the same when the fact comes back: a test name, a package and its version, an error with its numbers and paths removed. Call `findings.list` first, and reuse the signature of a finding that is the same fact."
- The `detail` field description says: "A short note for the next reader. Do not paste log output."

### 5.8 The Known issues list

A new screen, "Known issues", at `/known-issues`, in the sidebar after Runs. It lists the findings:

- Default filter: `open` and `known`. Filters: state, kind, repository.
- Order: `open` first, then `known`, then `fixed`. In each group, the newest `last_seen_at` first.
- Each row: the title, the kind, the repository, the count ("seen 4 times"), the first and the last time seen (`3d ago`, `18m ago`), the state, and the link.
- A row opens a panel with the signature, the state note, and the sightings, newest first. Each sighting links to its run, and to its pull request or its `url`.
- Actions on a row: "Mark known", "Mark fixed", "Reopen". Each takes an optional note.
- When the newest sighting run has an open handoff offer (5.9), the row shows its button.
- Home gets one line in its rail: "Known issues: 3 open", with a link to the screen. With none, the line is absent.
- The screen loads with a skeleton in its final shape. It shows no "Loading" text.

The API, each route with `acceptsRunsToken: true`, so a Claude session of the owner can read it too:

| Method and path | What it does |
|---|---|
| `GET /api/findings` | The list, with the filters of the screen |
| `GET /api/findings/:id` | One finding with its sightings |
| `PATCH /api/findings/:id` | `{ state?, note?, link? }` |

### 5.9 The handoff where the owner looks

Facts 4 to 8 show why the owner never saw the handoff. Three changes:

1. **The push.** When a run that sends a push (5.5) also offers a handoff, the push body gets a second line: "`<label>`: tap to hand it to `<agent>`." The URL is the run page with `?handoff=open`. The run page then opens the handoff dialog at once, when the offer is still open. This needs no action button (fact 5).
2. **"Waiting for you" on Home.** Home gets a "Waiting for you" section at the top of its main pane. It lists:
   - each live run in the `waiting` state, with its question, as the agent row says today;
   - each open handoff offer of the last 7 days: the agent and run number, the result sentence, the handoff button, and a "Dismiss" button.
   The section is absent when it has no row. It shows 5 rows at most, and a link to the rest in the run feed.
3. **The state of an offer.** An offer is open until one of these:
   - **taken**: a run names it in `handoff_from` (fact 6);
   - **dismissed**: the owner pressed "Dismiss". A new column `runs.handoff_dismissed_at` records it, and `POST /api/runs/:id/handoff/dismiss` sets it;
   - **old**: it is older than 7 days.
   A taken offer shows "Handed off as run #N" in the feed and on the run page, in place of its button. A dismissed or old offer still shows its button on the run page, so the owner can take it later.

An offer can now be counted: offered, taken, dismissed. That gives the data to judge the handoff after this build, in place of the 22 to 0 of section 2.

### 5.10 Limits

The limits are guesses with no data behind them. Each one is a constant in one file.

| Limit | Value | Why |
|---|---|---|
| Signature | 200 characters | Room for a test path and its name |
| Title | 120 characters | One line in the list and in a push |
| Detail of a sighting | 500 characters | A note, not a log |
| `open` findings per kind and repository | 200 | Stops a model that makes a new signature for each run from filling the table. At the cap, `findings.report` refuses a new key with a `ToolError`, and a repeat still counts |
| Sightings in a trigger input | 20 | The newest ones. The run reads more with `findings.list` |
| Age of an open handoff offer on Home | 7d | The push and the feed already cover the first days |

### 5.11 The wrong signature risk

The risk of fact 3 changes:

- A wrong broad signature still folds two facts into one. Now the owner sees it: the Known issues list shows the count and each sighting with its run.
- A repeat of a `known` finding is silent. A repeat of an `open` finding is silent too, but the finding stays at the top of the list.
- A `fixed` finding that comes back always pushes (5.5), even with a broad signature.
- `findings.list` lets the model reuse a signature, so two runs make two keys less often. The cap of 5.10 bounds the other case.

SPEC.md 19 gets the new plan. It is still "No guarantee: the model makes the signature".

## 6. The waves

Each task is one pull request. A pull request names its issue file.

### 6.1 Wave 1: the store, and the handoff

The two tasks do not touch the same files. They can run at one time.

| Task | File |
|---|---|
| The findings store | [01-findings-store](issues/01-findings-store.md) |
| The handoff where the owner looks | [02-handoff-reach](issues/02-handoff-reach.md) |

### 6.2 Wave 2: the tools and the push rule

These start after the findings store is on `main`, or stack on its branch.

| Task | File |
|---|---|
| The findings tools | [03-findings-tools](issues/03-findings-tools.md) |
| The repeat push rule | [04-repeat-push-rule](issues/04-repeat-push-rule.md) |

### 6.3 Wave 3: the trigger and the screen

| Task | File |
|---|---|
| The finding trigger | [05-finding-trigger](issues/05-finding-trigger.md) |
| The Known issues screen | [06-known-issues-screen](issues/06-known-issues-screen.md) |

### 6.4 Wave 4: the release

| Task | File |
|---|---|
| The version bump | [07-version-bump](issues/07-version-bump.md) |

The tag waits for the owner's word.

### 6.5 The owner's steps

1. Review and merge each pull request.
2. Tag the release and deploy it.
3. In the private agents project, change `ci-triage`: report each flake and each failure with `findings.report`, mark a finding `fixed` when the check is green, and stop the `failure:` keys in its store.
4. Change `dependabot-triage` the same way, with the kind `dependency` and the pull request of each sighting.
5. Write the flake fixer and the dependency steward, with the finding trigger.

## 7. Tests

Each test guards a named bug (`docs/testing.md`). The issue file of each task names its bugs.

| Bug | Task |
|---|---|
| "two runs that see the same fact at one time make two findings" | The findings store |
| "a replayed report counts twice" | The findings store |
| "a fixed finding that comes back stays fixed" | The findings store |
| "the owner never sees a handoff in the push" | The handoff where the owner looks |
| "a taken handoff still asks for the owner on Home" | The handoff where the owner looks |
| "an agent reports a finding for another agent's run" | The findings tools |
| "a repeat of a flake sends a push each time" | The repeat push rule |
| "a fixed failure that comes back sends no push" | The repeat push rule |
| "a flake starts the fixer at each report after the third" | The finding trigger |
| "a finding marked known in between still starts the fixer" | The finding trigger |

No browser test is planned. The screen logic goes in view models with unit tests.

## 8. Done when

1. The six code tasks are on `main`.
2. A run that calls `findings.report` twice on the same key, in two runs, leaves one finding with `count = 2` and two sightings, and sends one push.
3. A finding marked `fixed` and reported again is `open`, and its run sends a push that starts with "Back after a fix: ".
4. A test agent with `finding({ kind: "flake", atCount: 3 })` starts once at the third report, and not at the fourth.
5. The push of a passed run with a handoff names the handoff, and its tap opens the handoff dialog.
6. Home shows an open handoff offer under "Waiting for you", and hides it after the owner takes it or dismisses it.
7. SPEC.md 5.9, 5.12, 6, 7 and 19, and `docs/agents.md`, describe findings, the trigger and the handoff changes.

## 9. Out of scope

- The flake fixer, the dependency steward and the changes to `ci-triage` and `dependabot-triage`. They live in the private agents project (owner decision 5).
- A backfill of findings from the run history before this build.
- A merge of two findings in the console. The owner marks the wrong one `fixed` with a note.
- A delete of a finding.
- Action buttons in a push. The service worker and Safari's declarative push have none (fact 5).
- The `kv` store. It stays as it is.

## 10. Open points for the owner

Each one has a pick. The build uses the pick unless the owner says otherwise.

1. **A finding trigger, or a schedule that reads `findings.list`.** Pick: the trigger (5.6). A schedule makes runs that find nothing, and acts late by up to its period. The trigger adds one table and one job, on the reminder pattern.
2. **Findings shared by all agents, or kept per agent.** Pick: shared (5.1). The flake fixer must read what `ci-triage` reported. A per-agent store would need a cross-agent read, which `kv` refuses by design (fact 1).
3. **The platform holds the push rule, or the agent does.** Pick: the platform (5.5). The rule then holds for each agent, and a model cannot break it.
