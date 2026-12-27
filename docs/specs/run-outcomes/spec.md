# Spec: run outcomes

Removed with the agents in code (decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built in part. Issues 01, 02 and 04 are on `main` (PRs 307, 308 and 325). Issue 03, the agent page strip, is not built.
Date: 2026-12-12.

This is a delta spec on [the platform spec](../../../SPEC.md): section 5.3 (run lifecycle), section 5.7 (approvals) and section 7 (UI). It also touches [the event watcher spec](../m2-event-watcher.md), section 5.4 (the GitHub App). It changes only what it names. Where it is silent, those specs hold.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

The owner sees, for each agent, what its runs produced and what they cost, with no question to GitHub and no script:

- runs and cost,
- pull requests merged, closed and open,
- dollars per merged pull request,
- the time the runs worked, waited on the owner, waited on the budget, and sat in the queue,
- handoffs offered and taken.

The same numbers come from the API, so a later weekly report agent can read them.

## 2. Facts

Read on 2026-12-12, on `main` at `b73d94bf`, and from the live service through `tiller runs list` and `tiller runs show`.

### 2.1 The run history

1. The service holds 172 runs, from 2026-11-30 to 2026-12-12. They cost $58.88 in total.
2. Per agent:

   | Agent | Runs | Cost | Runs with a pull request | Handoffs offered |
   |---|---|---|---|---|
   | builder | 31 | $56.18 | 21 | 2 |
   | ci-triage | 56 | $0.27 | 0 | 20 |
   | event-watcher (removed) | 32 | $0.15 | 0 | 0 |
   | daily-digest | 21 | $0.34 | 0 | 0 |
   | live-check (removed) | 14 | $1.26 | 12 | 0 |
   | coding-agent (removed) | 11 | $0.63 | 0 | 0 |
   | dependabot-triage | 7 | $0.05 | 0 | 0 |

3. Several runs of one thread name the same pull request. The 21 builder runs with a pull request name 16 distinct pull requests. One pull request is named by 4 runs.
4. The state of those 16 builder pull requests on GitHub, read one by one on 2026-12-12: 14 merged and 2 closed. One closed one is on a scratch repository. So on real repositories, 14 of 15 merged. The owner's thread counted 16 of 17. This spec did not find the 2 more.
5. builder: $56.18 for 14 merged pull requests is $4.01 per merged pull request.
6. The 5 live-check pull requests are on a scratch repository. All 5 closed with no merge.
7. A run row has a `handoff` field when the run offers one (`platform/db/runs.ts`, `handoffTask`). A run that a handoff started has `handoff_from` (migration 0052). The API does not return `handoff_from` in a run, so this spec could not count taken handoffs. The owner's thread counts 0 taken of 22 offered. Of the 22 offered, ci-triage offered 20 and builder offered 2.
8. The owner did not know that the handoffs exist. At least two were good fixes: one flaky test that the owner later fixed by hand, and one dependency upgrade that is still not done.

### 2.2 Where the time of a long run went

9. 5 builder runs took more than 7h from creation to end: 1555m, 647m, 528m, 440m and 433m. The owner's thread named 476m in place of 433m. This spec measures from `createdAt` to `endedAt`.
10. The approval events of each run give the time of each wait (the `approval` event and its `approval.update`, both with `loggedAt`):

    | Run | Wall clock | Queued | Waited on the owner (`pr.open`) | Waited on the budget | The rest |
    |---|---|---|---|---|---|
    | builder #6 | 1555m | 0m | 1545m | 0m | 10m |
    | builder #12 | 647m | 0m | 647m (denied) | 0m | 1m |
    | builder #8 | 528m | 0m | 513m | 0m | 15m |
    | builder #29 | 440m | 0m | 438m | 0m | 1m |
    | builder #25 | 433m | 373m | 0m | 41m | 19m |

11. Over the 30 ended builder runs: 3944m wall clock, 3204m (81%) waited on the owner, 482m queued, 120m waited on the budget. The rest of each run is 0m to 19m.
12. So the long runs did not work long. They waited for the owner to approve `pr.open`.

### 2.3 What the code records now

13. Run states: `queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled` (`platform/runs/lifecycle.ts`). A run is created `queued` and never goes back to `queued`.
14. A run has `created_at`, `started_at` (the first move to `running`) and `ended_at` (`platform/db/runs.ts`, `moveRunIn`).
15. A run has `running_ms`, the time in `running` summed over its streams (migration 0021, M4 6.9). The executor uses it for the time limit of an agent.
16. A run enters `waiting` at one place only: `platform/db/approvals.ts`, in the same transaction that stores the approvals of the wait. Each approval has a `wait` number, a `kind` (`call`, `rerun`, `budget`), `created_at` and `answered_at`. The run resumes when the owner answered every approval of the wait (SPEC 5.7).
17. The approval that the service gives by itself (ticket loop spec 5.5) holds no wait. It sits at the end of wait 1 and writes no event.
18. `pull_request_states` (migration 0053) caches `open`, `closed` or `merged` for each pull request that a thread names, with `checked_at`. The thread feed reads GitHub again for a state that is a minute old and not merged (`platform/runs/pull-states.ts`). It reads only when the owner looks at a thread.
19. The comment of `platform/runs/pull-states.ts` says it: "The service learns it with a GitHub read, as it gets no pull request event."
20. The read is `ticketReader.readTick`, a GraphQL query of `number state merged headRefName` (`platform/tickets/github.ts`). It does not ask for `mergedAt` or `closedAt`.
21. The workspace row of a run keeps `repository` and `pull_request` (`platform/db/schema.ts`, `workspaces`).
22. The agent page has four tabs: Runs, Settings, Store, Source (`web/src/routes/agent.tsx`). No tab shows a total.

### 2.4 The GitHub App

23. `docs/host.md` (the App setup, steps 4 and 5) gives the App: Actions, Checks, Issues and Metadata read; Contents and Pull requests read and write. It subscribes to Check suite, Issues and Sub-issues. It does not subscribe to Pull request.
24. GitHub sends a `pull_request` event to an App with at least read access to the Pull requests permission. The `closed` action has `merged: true` for a merge and `merged: false` for a close with no merge (GitHub docs, "Webhook events and payloads", `pull_request`).
25. GitHub has no filter by action or by repository for an App event. A subscription to Pull request sends each action (opened, synchronize, labeled, closed, and more) of each pull request on each repository of the installation. The App is installed on all repositories of the owner (M2 5.4).
26. The owner's repositories got 483 new pull requests from 2026-11-30 to 2026-12-12 (GitHub search, `owner:jrnxf is:pr created:>=2026-11-30`), about 37 a day. Agent runs opened 21 of them.
27. The relay knows no event names (`relay/src/index.ts`). The receive steps already run one platform step for the `sub_issues` event of the `github` source (`platform/triggers/webhook.ts`), and it runs only when an agent of that source exists.
28. The App is private, so its public API page answers 404 to the owner's GitHub login. This spec could not read the live subscription and permissions. Facts 23 and 19 come from the docs and the code.

## 3. The proposal, checked against the code

The owner's thread proposed three parts. Two need a change.

| Proposed | What the code says | This spec |
|---|---|---|
| Record merged or closed from the App events that the service already receives | The service gets no pull request event (facts 19, 23). A subscription adds about 37 new pull requests a day and their other actions to the relay, for about 2 a day that runs opened (facts 25, 26) | Read the state with a timed sweep (5.1). The event path is an option for the owner (decision 1) |
| Record the time in each state | The stored rows already give it: `created_at`, `started_at`, `ended_at`, `running_ms` and the approval times (facts 14 to 16). Fact 10 is that derivation, done by hand on the live data | Derive the numbers at read time. No new state table (decision 2) |
| Show the numbers on each agent page and in the API | No page or route has them (fact 22) | As proposed, plus handoffs offered and taken |

## 4. Decisions for the owner

Decided by the owner on 2026-12-13, on a rally page with two real mocks.

1. **The source of the pull request state: a sweep job every 15m, with no App change.** It reads each pull request of a run that is not final. Latency is up to 15m. It also fills the history. Rejected: subscribe the App to Pull request and keep the sweep as the repair. Each delivery of fact 26 would go through the relay, the queue and the receive steps, and each agent of the `github` source would write one `ignored` log line for it. The page and a weekly report need minutes, not seconds, and that option needs the sweep anyway. No data picks 15m.
2. **The record of the time in each state: derive it at read time from the stored rows (5.2).** No migration. It covers the 172 runs of the history exactly, as fact 10 shows. Rejected: a new table with one row for each state that a run enters. It would hold a second record of facts that the approvals already hold, and the history would need a backfill from those same rows.
3. **The window of the agent page: 7d, 30d and all, with 7d as the default.** The page and a weekly report then show the same number.
4. **The place on the agent page: a strip of numbers at the top of the Runs tab.** Runs is the default tab, so the numbers show with no click. Nothing showed the 20 ci-triage handoffs of fact 8. Rejected: a new Outcomes tab.

## 5. Design

The design below follows the decisions of section 4.

### 5.1 Pull request outcomes

1. Migration `0068_pull_request_times.sql` adds `merged_at` and `closed_at` (both `timestamptz`, null) to `pull_request_states`. Check `main` and the open branches for the next free number first.
2. The GraphQL read of fact 20 also asks for `mergedAt` and `closedAt`. The thread feed path stores them too.
3. A graphile-worker cron task `outcomes:pull-states` runs every 15m. It reads each pull request that a workspace row names and that is not final:
   - no row in `pull_request_states`, or
   - `open`, or
   - `closed` with `closed_at` in the last 7d, as GitHub can reopen it.
   `merged` is final.
4. It reads one repository per call, with the reader of fact 20. A failed read writes one log line and leaves the row. The next tick tries again.
5. The first tick reads every pull request of the history: 21 on 2026-12-12. That is the backfill. No script.
6. With no GitHub App, the task does not start, and the states stay unknown.

### 5.2 The time in each state

For one run, from stored rows only:

| Number | Rule |
|---|---|
| Queued | `coalesce(started_at, ended_at, now()) - created_at` |
| Worked | `running_ms` |
| Waited on the owner | The sum over the waits of kind `call` or `rerun`: from the first `created_at` of the wait to the last `answered_at` of the wait. A wait with an approval that has no answer ends at `ended_at`, or at `now()` while the run waits |
| Waited on the budget | The same, for the waits of kind `budget` |
| Other | Wall clock minus the four above. It holds a stop of the service and the time to resume. It is shown only in the API |

Rules:

- A wait is the set of approvals of one run with one `wait` number. The approvals of one wait overlap in time, so the wait counts once, not once per approval.
- The approval that the service gives by itself (fact 17) is left out.
- A wait with approvals of both kinds counts as a wait on the owner. The owner answers it.

### 5.3 Handoffs

- Offered: the runs of the agent with `handoff_task` set.
- Taken: the offered runs that at least one run names in `handoff_from`. A retry of a taken handoff keeps `handoff_from` (`platform/controls/retry.ts`), so the count is of source runs, not of started runs.
- The API returns `handoffFrom` in a run, so the run page can link the source.

### 5.4 The numbers of one agent in one window

The window `[from, to)` selects the runs created in it. Every number comes from those runs.

| Number | Rule |
|---|---|
| Runs | The count, and the count of each end state. A run that has not ended counts as live |
| Cost | The sum of `cost_usd` |
| Pull requests | The distinct (`repository`, `pull_request`) of the workspace rows of the runs, split by the stored state: merged, closed, open, unknown |
| Dollars per merged pull request | Cost divided by merged pull requests. Null with 0 merged |
| Time | The sums of 5.2 |
| Handoffs | Offered and taken, as 5.3 |

A pull request that merges after its window ends still counts in the window of its runs. So the number of a recent window can go up later. A count by merge time would break the link between the cost and the merges that it paid for.

### 5.5 The API

| Route | Answer |
|---|---|
| `GET /api/outcomes?from=&to=` | The numbers of 5.4 for each agent id that has a run in the window, removed agents too |
| `GET /api/agents/:id/outcomes?from=&to=` | The numbers of one agent |

- `from` and `to` are ISO times. The default is the 7d up to now. An explicit range longer than 366d answers 400. The single-agent route also accepts `window=30d` or `window=all` in place of both dates. All includes the full history of the agent.
- Both routes take the runs token (`acceptsRunsToken: true`). The numbers hold no secret and no tool output.
- Times are milliseconds, cost is USD, as in `ApiRun`.
- The queries live in `platform/db/outcomes.ts`, with Drizzle. A later weekly report agent reads them through a read tool that calls the same function. That tool belongs to the report build.

### 5.6 The agent page

- The page shows the numbers of 5.4 for the window of decision 3.
- Times show as days, hours and minutes, with no space between a number and its unit: `2d 5h`, `10h 47m`, `18m`. Leave out the leading parts that are 0.
- Dollars per merged pull request shows `—` with 0 merged.
- Handoffs show as "offered / taken", such as `20 / 0`.
- The numbers load with a skeleton in the shape of the final layout. No "Loading..." text, and no layout shift.
- The numbers sit in a strip at the top of the Runs tab, above the runs toolbar, with the window control at its end (decision 4).

### 5.7 The GitHub App: events and permissions

| Event | Permission | Does the App have it? |
|---|---|---|
| None (decision 1) | Pull requests: read, for the sweep read | Yes. It has read and write (fact 23) |

The App settings do not change.

Fact 28 holds: this spec could not read the live App settings. The owner can confirm them on the App settings page.

## 6. The waves

### 6.1 Wave 1: the record and the numbers

| Task | File |
|---|---|
| The pull request outcomes | [01-pull-request-outcomes](issues/01-pull-request-outcomes.md) |
| The outcome numbers and the API | [02-outcome-numbers](issues/02-outcome-numbers.md) |

The outcome numbers read the columns of the pull request outcomes. It starts when that task is on `main`, or it rebases on it.

### 6.2 Wave 2: the page

| Task | File |
|---|---|
| The agent page outcomes | [03-agent-page-outcomes](issues/03-agent-page-outcomes.md) |

The owner picked the strip on the Runs tab (decision 4), so the build starts with no mock round.

### 6.3 Wave 3: the release

| Task | File |
|---|---|
| The version bump | [04-version-bump](issues/04-version-bump.md) |

The tag waits for the owner's word.

### 6.4 The owner's steps

1. Review and merge each pull request.
2. Tag the release and deploy.

## 7. Tests

Each test guards a named bug (`docs/testing.md`). The issue file of each task names its bugs.

| Bug | Task |
|---|---|
| "A merged pull request of an agent shows as open" | The pull request outcomes |
| "Two approvals of one wait count the wait twice" | The outcome numbers |
| "A pull request that 4 runs of one thread touched counts as 4 pull requests" | The outcome numbers |
| "A retried handoff counts as 2 taken handoffs" | The outcome numbers |

## 8. Done when

1. The code tasks are on `main`, and the release is deployed.
2. The builder page shows, for all time: 31 runs or more, $56.18 or more, 14 merged pull requests or more, and about $4 per merged pull request.
3. The builder page shows about 2d 5h waited on the owner for the runs up to 2026-12-12.
4. The ci-triage page shows 20 handoffs offered.
5. `GET /api/outcomes` with the runs token gives the same numbers as the pages.

## 9. Out of scope

- The weekly report agent and its read tool.
- A timeline of states on the run page.
- A change to the approval flow, such as an auto rule for `pr.open`. The numbers of fact 11 can argue for one, in a spec of its own.
- A count of merges by merge time (5.4).
- The App Pull request event (decision 1).
- A CLI command for the numbers. `curl` with the runs token reads the API.
