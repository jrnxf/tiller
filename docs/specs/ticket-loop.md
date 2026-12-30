# Spec: the ticket loop

Removed with the agents in code (decision [0022](../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: built, on `main` since release 0.1.0-pre.11. The owner accepted the design on 2026-12-03, after six review rounds, and answered the picks (section 12.1). The pick of section 5.6 is closed: `claude` runs in the sandbox (coding agent spec, decision D1, 2026-12-04). The module review of 2026-12-07 checked the code against criteria 69 to 89. Lines that start with "Built:" say where the build differs from the design. The pilot (criteria 87 and 88) has not run.
Date: 2026-12-03. Updated 2026-12-07.

> Note (2026-12-10): the agent `builder-agent` is now named `builder`, and the ticket agent is merged into it. `review-agent` is now `pr-review`. The text below keeps the names of its time.

This is a delta spec against `SPEC.md`. It changes only what it names. Where it is silent, `SPEC.md` holds. "V1 5.7" means section 5.7 of `SPEC.md`. It builds on the coding agent spec (`docs/specs/m4-coding-agent.md`) and on the change to that spec in pull request 39 (the coding agent works on any repository through a GitHub App). Section 2 says where it depends on them.

Names in this file: each check, fact, decision, assumption and risk has a plain name, not a code. Success criteria have numbers, 69 to 89 (V1 ends at 28, the coding agent spec holds 29 to 49, the event watcher spec holds 50 to 68).

## 1. Objective

The owner wants the platform to work through tickets with little hand-holding.

1. The owner writes a spec and its tickets with Matt Pocock's `/to-spec` and `/to-tickets` skills. The tracker is GitHub Issues.
2. The owner approves the ticket list once.
3. A dispatcher starts the coding agent on each ticket that has no open blocker.
4. The coding agent opens a pull request that closes the ticket.
5. The owner reviews and merges. The next tick of the dispatcher picks up the tickets that the merge unblocked.

The ticket loop is a success when all of these are true:

1. An approved list of tickets on the pilot repository ends with one merged pull request for each ticket. The owner did nothing but approve the list, approve each `pr.open` (none on a cleared repository, section 5.5), review and merge.
2. No ticket runs that the owner did not approve in its current form.
3. A crash of the service at any moment starts no second run for a ticket, and strands no ticket.
4. No pull request closes an issue other than its own ticket.

The loop gives the platform one new capability: a trigger that starts runs from an approved list of GitHub issues. A later agent can use it from its definition file.

## 2. Dependencies

| Part | What the loop needs from it | State on 2026-12-03 |
|---|---|---|
| V1 | The runner, the ledger, approvals, recovery, the budget, Web Push, the UI | Built, on `main` |
| The coding agent spec | The sandbox, the workspace, the file and shell tools | The sandbox is on `main` (`platform/sandbox/`). The file and shell tools were removed later: `claude` uses its built-in tools in the sandbox |
| The clone of a repository | The mirror and the bundle clone | On branch `build/m4-repo`, not merged |
| `pr.open` | The tool that opens the pull request | Not built. Pull request 39 changes its spec |
| Pull request 39 | The GitHub App with a token for one repository per call, and a branch made with "Create a reference" | Open, not merged |
| The event watcher spec | Nothing. The event watcher keeps its own job: it diagnoses failed checks on every pull request, also those of the agent | On branch `build/m2`, not merged |

The loop needs no webhook and no relay. It reads GitHub on a timer (section 5.2).

On 2026-12-07 every part of this table is on `main`: the clone, `pr.open`, the one GitHub App with a token for one repository per call, and the sandbox with the built-in tools of `claude`. Since coding agent spec 6.15, an agent with a workspace may have no fixed repository, and a ticket run then gets the repository of its ticket.

## 3. Evidence

Every decision in this spec names its evidence: a check, a doc, or a line of code. "No data" means that nothing was measured and no source was found.

### 3.1 Checks

| Check | Question | Result |
|---|---|---|
| The tool bench, round 1 | Does `claude` with its built-in tools inside Podman work as well as the platform's own tools with `claude` on the host? | Run outside this repository on 2026-12-03. 54 runs on 6 tasks, one model for all. Pass rate 61 % (own tools) against 67 % (built-in). Median cost 0.09 USD against 0.07 USD. Blind quality score 3.99 against 4.03 of 5. Each 95 % interval held zero, so no setup won. The tasks were too easy: most runs took 5 to 10 turns |
| The tool bench, round 2 | The same question, on 10 harder tasks with 5 runs per task | Running on 2026-12-03. No result yet |
| The pilot repository read | What does `jrnxf/kb` have today? | Read with the GitHub API on 2026-12-03, no change made. See below |

The pilot repository read:

- `jrnxf/kb` is public. Its default branch is `main`.
- It has one workflow, `.github/workflows/test.yml`. It runs on `pull_request` and on a push to `main`, with `permissions: contents: read` and no secret.
- That workflow installs Playwright's `chromium-headless-shell` and the Claude Code CLI (`bun add -g @anthropic-ai/claude-code@2.1.331`). Then it runs `bun test`, `bun run test:mod`, `bun run typecheck`, and a check that the committed `web/dist` matches its sources.
- `main` has classic branch protection: the check `test` is required, and force-push and delete are off. A pull request is not required. "Delete head branches" is off.
- A check named "Workers Builds: kb-site" runs on commits, so Cloudflare Workers Builds builds the repository.
- Labels: the GitHub defaults. Of the five triage labels, only `wontfix` exists.
- `CLAUDE.md` holds one line, `@AGENTS.md`. `AGENTS.md` names no check command.

### 3.2 Docs

| Name | Fact | Source |
|---|---|---|
| REST rate limit | An installation token gets "the installation's minimum rate limit of 5,000 requests per hour" | https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api |
| GraphQL rate limit | "5,000 points per hour per installation" | https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api |
| Issue fields | The GraphQL `Issue` has `blockedBy`, `blocking`, `parent`, `subIssues` and `stateReason` (`COMPLETED`, `NOT_PLANNED`, `DUPLICATE`, `REOPENED`) | https://docs.github.com/en/graphql/reference/issues |
| Closer | `ClosedEvent.closer` is a `Closer`: a `Commit`, a `ProjectV2` or a `PullRequest`. `LabeledEvent.actor` names who added the label | Same page |
| Blocked-by endpoint | `GET /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by` lists the blockers of an issue | https://docs.github.com/en/rest/issues/issue-dependencies |
| Closing keywords | "When you merge a linked pull request into the default branch of a repository, its linked issue is automatically closed." The keywords count only on a pull request that targets the default branch | https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue |
| Narrow token | An installation token request can name the repositories and the permissions of the token: "Optionally, use the permissions body parameter to specify the permissions that the installation access token should have." A token cannot get more than the App has | https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app |
| Label permission | Add and remove a label on an issue are listed under both "Issues" (write) and "Pull requests" (write) | https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps. Read from a model summary of the page, not the verbatim table. The pilot setup proves it (section 9) |
| The spec skill | `/to-spec` gives the spec issue the label `ready-for-agent` | `to-spec/SKILL.md:19` in `mattpocock-skills` 1.3.2 |
| The tickets skill | `/to-tickets` files the tickets blockers first, uses GitHub's native blocking links, and labels each `ready-for-agent`. It makes the tickets sub-issues only "if the source was an existing issue" | `to-tickets/SKILL.md:63`, same version |
| The tracker guide | It counts a ticket as unblocked "when every blocker is closed" | `setup-matt-pocock-skills/issue-tracker-github.md:11`, same version |
| The five labels | `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix` | `setup-matt-pocock-skills/triage-labels.md` |

### 3.3 Code

Read on `origin/main` at `6a423fd`, unless a branch is named.

| Name | Fact | Line |
|---|---|---|
| No settings | Every agent starts with `strictMcpConfig: true`, `settingSources: []` and `tools: []` | `platform/runtime/options.ts:167` to `169` |
| Run create | `createRun` opens its own transaction for the run counter and the run row. A caller cannot add a write to it | `platform/db/runs.ts:275` to `276` |
| Submit | `submit` calls `createRun`, then puts the run in the queue in memory | `platform/runs/executor.ts:1515` to `1542` |
| Queued recovery | At start, `recover` picks up the runs in state `queued` from the database | `platform/runs/executor.ts:1557` |
| Delivery claim | A webhook delivery is claimed in one write and gets its run in a later write. A claim with no run is taken over after 5 minutes | `platform/db/migrations/0005_webhook_deliveries.sql`, `platform/db/triggers.ts:337` to `371` |
| Approvals | An approval row belongs to one run and one tool call: `run_id` and `tool_name` are `NOT NULL` | `platform/db/migrations/0007_approvals.sql` |
| Budget queue | At its budget, a `queue` agent holds its new runs in `queued`, and they take no slot. At the ceiling or a pool cap, a live run still asks | `platform/budget/rules.ts:8` to `12`, `:250`, `:274` to `306` |
| Live limit | `LIVE_RUN_LIMIT` is 4 by default, 9 at most | `platform/config.ts:77` |
| Queue cron | The schedule triggers run on the graphile-worker crontab, whose smallest step is one minute | `platform/triggers/queue.ts:182` |
| Push | One channel interface sends a notification. Web Push is its first channel | `platform/notify/channel.ts`, `platform/notify/web-push.ts` |
| API border | The API checks `Host` and `Origin` and has no login. The webhook route is the only route for machines | `platform/http/guards.ts`, V1 5.13 |
| Sweeper | The sweeper removes what a run left, by the state of its run | `platform/sandbox/sweeper.ts:8` to `13` |
| Database host | The database of the service is on another machine than the service | `docs/host.md:194` |
| Mirror token | The mirror fetches with a token from a provider that is keyed by the agent id | `build/m4-repo`: `platform/repo/mirror.ts:78` |
| Mirror repository | The mirror fetches the repository of the run | `build/m4-repo`: `platform/repo/mirror.ts:46`, `:297` |
| App env names | The event watcher App and the coding agent App both use `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. Pull request 39 plans two Apps with these same names | `build/m2`: `platform/config.test.ts:42` to `43`. Pull request 39: section 6.7 and section 9 of the coding agent spec |
| Branch name | Pull request 39 makes the branch `agent/<agent id>/<run number>` with "Create a reference", and never updates a reference | Pull request 39, coding agent spec 6.7, step 4 |
| PR run link | The service adds a line with the run number and a link to the run to the body of the pull request | Coding agent spec 6.7, step 5 |
| This repo's CI | `bun run check` runs on every pull request with `contents: read` and no secret | `.github/workflows/ci.yml:25` to `48` |

## 4. The loop

| Step | Who | What | State on 2026-12-03 |
|---|---|---|---|
| 1 | Owner | `/to-spec` and `/to-tickets`: issues, labels, blocking links | Works today |
| 2 | Owner | Approves the ticket list on a card in the console, with a phone push. The record pins the issue ids, their revisions and the blocking links | Not built |
| 3 | Dispatcher | Every 60 seconds, reads the approved tickets of each repository. No model call | Not built |
| 4 | Dispatcher | Claims a ticket and makes its run, in one transaction | Not built |
| 5 | Coding agent | One run at a time. The service clones the repository | Clone on `build/m4-repo` |
| 6 | Coding agent | Code and tests in the sandbox | On `main` |
| 7 | Owner | Approves `pr.open`, except on a cleared repository (section 5.5) | Approvals and push on `main`. The clearing is built |
| 8 | Service | `pr.open` pushes the branch and opens the pull request. The service writes `Closes #n` | Not built |
| 9 | GitHub | The repository's checks run on the pull request | Works today |
| 10 | Owner | Reviews and merges | Works today |
| 11 | Dispatcher | The next tick sees the merge. The dependents become ready: back to step 3 | Not built |

A run that fails, or that ends with no pull request ("cannot do"), moves its ticket to "needs a human" (section 5.3).

The owner stays in the loop at four gates:

| Gate | Why it stays human |
|---|---|
| The spec and the tickets | Intent comes from the owner. `/to-tickets` asks about the breakdown before it files anything |
| The approved list | It sets what the loop may do. Without it, a later edit of a ticket would inherit the approval |
| `pr.open`, on a repository that is not cleared | Code of the pull request runs in the repository's workflows. The gate goes away for one repository after the owner checks those workflows (section 5.5) |
| The merge | A deploy runs from `main`, so a merge cannot be undone |

## 5. Design

### 5.1 The approved list

A list is one record on the agents host. It is the only approval record: the console and the external status app (section 8) both read and answer this one record.

Make a list:

1. The owner, or the session that ran `/to-tickets`, calls `tiller tickets propose <owner/repo> <spec issue> <issue>...`, or `POST /api/ticket-lists`.
2. The service reads each named issue from GitHub. It records for each: the number, the node id, the revision (a SHA-256 of the title and the body), and its `blockedBy` list.
3. The service refuses the list if a named issue has sub-issues, is the spec issue, is closed, or names a blocker that is open and not in the list. A blocker outside the list that is closed must meet the rule of 5.4.
4. The service stores the list as `pending`, and sends one push: "Approve 7 tickets for owner/repo?".

The spec issue is named on its own in step 1. `/to-spec` labels it `ready-for-agent` (the spec skill), and it has sub-issues only when `/to-tickets` started from an existing issue (the tickets skill). So the rule "an issue with sub-issues never runs" alone does not catch it.

Approve: the card shows the repository, the spec issue, and each ticket with its title and blockers. Approve or deny takes an optional note. An answer must name the version of the list that the owner saw. A list that changed since then gets 409, as the store routes do (V1 5.14).

Approve some: the owner can untick tickets before Approve. Unticking a ticket also leaves out each ticket that waits on it, directly or through others, and the button says "Approve 5 of 7". The answer names the kept tickets in `issues`. The service refuses it with 400 when a kept ticket waits on a ticket of the list that is left out, because that ticket would wait for good. In the same transaction as the approval, each left-out ticket gets `cancelled_at`, at the time of the answer. The console shows it as "Left out".

What a list fixes:

- A ticket runs only if its revision and its `blockedBy` list equal the pinned ones. A ticket that changed drops out, and the console marks it "changed since approval". It runs again only after the owner approves a new list.

When a list ends: a list is open until each of its tickets is `done` or cancelled. The owner can also close an open list in the console. Built: a ticket that the owner released (5.3) also counts as ended. The console has no close button yet, so a list with a stopped ticket stays open until the owner approves a new list for its spec. A spec has one open list at a time, and a repository has one for each spec (migration 0060, 2026-12-11). Before that, a repository had one open list, so a second labeled spec waited, with no word to the owner, until the first list ended. A new list for the same spec replaces the open one when the owner approves it. The open list closes. The lists of the other specs stay. Its claims stay, so a ticket with a claim in the new list keeps its state and gets no second run. A changed ticket therefore needs only a new list of its spec with its new text. A new pending list closes only the pending list of its own spec.
- The run's input is the pinned title and body, not the live text. A later edit cannot change what a run reads.
- Comments are not input. Labels are not pinned, and a ticket needs no label: the approval makes its tickets ready (5.2). The owner pauses one ticket in the console.

Evidence: the design's conflicts table (a label records nothing about the tickets, so a later ticket would inherit the approval). No data on how often a ticket changes after approval.

#### 5.1.1 The automatic propose

Picked by the owner on 2026-12-09: "Propose: auto when the spec gets sub-issues". The owner labels the spec, and approves the list on the console card. No ssh command is needed.

A spec is an issue that:

- is open,
- has a ready label of its agent (5.2.1) whose last add is from `GITHUB_OWNER_LOGIN`. A label from another login does not count. During the switch, the shared label `ready-for-agent` also counts,
- has 1 or more open sub-issues,
- has no list in any state.

The webhook path. The GitHub App sends a `sub_issues` event for each sub-issue change (the App must subscribe to the "Sub-issues" event, with Issues read). The event has no top-level `issue`. `sub_issue_added` and `sub_issue_removed` come on the parent, with `parent_issue`, and `repository` is the repository of the parent. `parent_issue_added` and `parent_issue_removed` come on the child, with `sub_issue`, `parent_issue` and `parent_issue_repo`. So one change sends two deliveries. When the parent is open and carries a ready label of the ticket agent of its repository, the service schedules a graphile-worker job `tickets:propose` for the spec, 15s from now. The job key is the spec, in the `replace` mode, so each delivery moves the job time: a burst of changes gives one propose, 15s after the last change. The two deliveries of one change land on the same job, so the change applies once. A delivery with no ready label on the parent does nothing. The owner label event of an `issueLabel` trigger on a spec schedules the same job (5.2.1).

The job reads the spec once (one GraphQL query: the labels, the last `LabeledEvent` of each label with its actor, the parent issue, and the first 50 sub-issues with their state). It checks the rules above and proposes the open sub-issues through the same code as `tiller tickets propose` (steps 2 to 4 of 5.1). Each ticket comes after its blockers in the list, and else keeps its place in the spec. The list records `proposed_by = service`, and the card says "proposed by the service". The push says "Approve 3 tickets for owner/repo?" and opens the console. The job runs beside the queue worker, as a dispatcher tick does, and never at the same time as a tick, so the two never propose one spec twice.

Why 15s: in round 1 (2026-12-09, `jrnxf/kb` spec 109), `/to-tickets` added the 3 sub-issues within 5s of each other. 15s is 3 times that spread, so a slower run still gives one list, and the list comes well inside a minute. A sub-issue that comes more than 15s after the one before it comes after the list. The 15s window alone does not cover it, as `/to-tickets` can write each ticket slowly. So the next rule covers it.

A change after the list. While the list that the service proposed for the spec is pending, a sub-issue change (added or removed) schedules the same job, with the same 15s debounce. Each tick also reads the spec of each pending service list again, because `/to-tickets` writes the tickets in blocker order with GitHub's own blocked-by links: a link can come seconds after the sub-issue, and a link sends no `sub_issues` event. A lost delivery is covered the same way. The job or the tick reads the open sub-issues and their blockers again and, when the tickets, their order, title, body or blockers differ from the list, puts them in that same list. It applies the refusal rules and the blocker order of a propose. The list keeps its id, and its version goes up by 1, so an answer to the tickets as first shown gets "changed" (5.1) and the console shows the new tickets. No second push goes out. A ticket with the same title and body keeps its model pick. When the new set fails a refusal rule, the list keeps its tickets, and the log says why. The update takes the loop lock and changes the list only while it is pending at the version that the job read, so it never crosses an answer. A list that the owner proposed keeps the tickets that the owner named. After an approval or a denial, a sub-issue change does nothing: an approved list runs the tickets that the owner approved, and a new sub-issue needs a new list (see the next paragraphs).

The tick path, the fallback for a delivery that never came. At each tick, before the lists (5.2), the dispatcher reads the open issues of each repository that a `tickets` trigger names, with the ready labels of its agent (5.2.1), and each spec in `ticket_spec_watches`. A webhook adds the spec of each delivery to that table. When a tick sees the same set of open sub-issues as the tick before, the spec gets 1 quiet tick. A new set starts the count again at 0. After 2 quiet ticks, the service proposes the spec as the job does. So a lost delivery gives the list 2m to 3m after the last sub-issue, and the webhook path never waits for a tick.

A list of another spec of the same repository does not hold a spec back: each spec gets its own list (5.1). A spec with a list in any state gets no second list from the service, as above. A sub-issue of the new spec that waits on an open ticket of another spec is a blocker outside the list, so the service refuses the spec with that reason (5.1 step 3) and proposes it at the tick after the blocker closes by a merge.

When propose refuses the set (5.1 step 3), the service keeps the reasons and sends one push "No list for spec #N" with them. Each refusal rule depends on GitHub state other than the set of sub-issues (a blocker outside the spec that is open, or closed with no merge, a nested sub-issue, a hidden blocker, a blocker ring), so each tick tries the spec again: one read of its sub-issues. A new reason sends a new push and a log line. The same reason as last time is quiet. When the state is fixed, for example the blocker outside the spec closes by a merge, the next tick proposes the list.

A list in any state ends the watch. So a list that the owner denied never comes back by itself, and a sub-issue added after an approval gets no list by itself. To propose it again, run `tiller tickets propose <owner/repo> <spec issue> <issue>...` or call `POST /api/ticket-lists`.

A `tickets` trigger that names no repository gives the tick no repository to scan. For such an agent, the service finds a spec only through a webhook: a `sub_issues` event, or the label event of an `issueLabel` trigger with the same label (5.2.1). `tiller reset` deletes the lists, so after a reset the service proposes each labeled spec with open sub-issues again.

### 5.2 The dispatcher

A graphile-worker cron job, `tickets:dispatch`, runs every minute. It makes no model call.

At each tick, for each repository with an approved list:

1. One GraphQL query reads the approved issues: state, `stateReason`, title, body, `blockedBy`, `subIssues`, and for each blocker its last `ClosedEvent` with its `closer` (the issue fields, the closer). The same query reads the state and `merged` flag of the pull request of each `pr_open` claim. The query asks for the last item of each timeline, so it needs no second page. If a connection still has more pages (more than 50 blockers or sub-issues), the job reads the next page, and the ticket is not ready until it has every page.
2. A ticket is ready when all of these hold:
   - It is open, in an approved list, with its pinned revision and blockers.
   - The owner did not pause it in the console.
   - It has no sub-issues.
   - Each blocker is done (5.4).
   - It has no claim.
3. If the loop has no live run (5.5), the job claims the first ready ticket in list order and makes its run (5.3). With two approved lists in one repository, the list that the owner approved first claims first. The job reads the tickets of all lists of the repository in its one query.

Two ticks never overlap. The job has a fixed graphile-worker job key, so a cron fire while a tick still runs adds no second job. The claim transaction also takes a Postgres advisory lock for the loop, and checks again for a live claim under that lock. So a slow tick and a fresh tick cannot each claim a different ticket.

Why a timer and not a webhook: GitHub sends no event that says "this ticket is now unblocked". A merge event names the pull request, not the tickets that wait on it, so the job must read GitHub anyway. A timer also recovers after a lost event, a crash or a restart, with no sweep.

Why 60 seconds: no data picks the interval. The queue's cron has a step of one minute (queue cron). One read per repository per minute is 60 requests an hour, against at least 5 000 for an installation (REST rate limit, GraphQL rate limit). A run and a review take far longer than a minute. A webhook "kick" can come later if the delay matters.

The approval makes the tickets ready. A ticket needs no label of its own. The ready label stays on the spec: it makes the service propose the list (5.1.1).

Pause one ticket with Pause on its row of the list card in the console. Resume undoes it. Only the owner can pause, and the pause is stored on the ticket of the list. A paused ticket is not claimed. The pause holds only before its claim: a ticket with a claim shows no Pause. Its dependents wait on it as on any open blocker.

The console shows the reason of the dispatcher. Each tick stores the waiting reason of each ticket it read (such as "It waits on #12." or "You paused it."), and the card shows it. The card says "Ready" only when the last tick found the ticket ready. A ticket that no tick read yet shows "Checking".

Picked by the owner on 2026-12-11: the approval makes the tickets ready, and the per-ticket label check is gone. Why: the approval is the stronger signal. Only the owner gives it, in the console, and it pins the node id, the revision and the blockers of each ticket (5.1). A label pins nothing (5.1). A retry already skipped the label, as the owner's click is the newer signal (5.3). The label was a second gate that failed with no word: on 2026-12-11 the owner approved two lists of labeled specs whose tickets carried no label, the card said "Ready", and nothing ran. Rejected: tickets inherit the label of their spec. It is still a hidden second gate, and a removed spec label would pause each ticket.

#### 5.2.1 The label convention

Picked by the owner on 2026-12-09: each agent has one label, `ready-for-<agent>`, such as `ready-for-builder` or `ready-for-ticket`. The label says which agent does the work. The shape of the issue says how:

| Shape | What the label does |
|---|---|
| A lone issue: no parent issue and no sub-issues | The `issueLabel` trigger starts one run now (M4 6.13) |
| A spec: it has sub-issues | Its sub-issues become a ticket list (5.1) |
| A ticket: a sub-issue of a labeled spec | Nothing. A ticket needs no label. It runs through the approved list, after its blockers (5.2) |

The `tickets` trigger names the label: `tickets({ label: "ready-for-builder" })`. Three guards keep one label from starting two runs:

1. When the same agent has a `tickets` trigger for the repository, its `issueLabel` trigger skips an issue that has a parent issue or sub-issues, from the `parent_issue_url` and `sub_issues_summary` fields of the event. An agent with no `tickets` trigger for the repository still runs such an issue, as nothing else would take it.
2. The `issueLabel` trigger skips an issue that is a ticket of a pending or approved list (not left out, not stopped, with no done or released claim), whatever its shape. A ticket made with no parent is a lone issue by its shape. The journal names the issue and the reason.
3. The dispatcher does not claim a ticket while an issue label run of its issue is queued, running or waiting. The ticket waits with that reason, and the next tick after that run ends claims it.

A shared label on a lone issue that becomes a spec: `/to-spec` labels the spec before `/to-tickets` adds its sub-issues (8m40s in round 1). So the label event sees a lone issue, and the `issueLabel` trigger starts its run at once. When a `sub_issue_added` (or `parent_issue_added`) event then comes for that issue, the agent of the run has a `tickets` trigger for the repository (rule 1), and the label of the trigger is also a ready label of the `tickets` trigger of the repository, the service cancels each live run (queued, running or waiting) that the label started on the issue, through the normal cancel path. The journal names the reason, "the issue became a spec". Then the spec goes to the propose of 5.1.1. The second delivery of the pair finds the run ended and cancels nothing.

A label event on a spec, with a ready label of the `tickets` trigger of the repository, schedules the propose of 5.1.1. Under rule 1, a label event on a spec or a ticket starts no run of an agent whose `tickets` trigger covers the repository. An `issueLabel` trigger whose label no `tickets` trigger reads works as before.

The switch: the service also reads the shared label `ready-for-agent` on a spec, so a spec that the owner labeled before the switch keeps working. Remove that read when no open spec carries the label.

The mattpocock skills write `ready-for-agent` unless the repository has `docs/agents/triage-labels.md`. A repository of the loop maps that role to the label of its ticket agent in that file.

A known gap: the run of a lone issue starts at once, so it can work for some minutes before the first sub-issue comes and cancels it. In round 1 that was 8m40s. A run that opened a pull request in that time keeps it, and the owner closes it.

### 5.3 Claim and run in one write

A new table, `ticket_claims`, has the key (repository, issue number). It is the fixed idempotency key of a ticket.

The job writes, in one transaction: the claim row, the run counter, the run row in state `queued`, and the claim's `run_id`. Both happen or neither does. `createRun` gets a form that takes the caller's transaction (run create). After the commit, the job hands the run to the executor. If the service dies between the commit and the hand-off, `recover` picks the run up at start (queued recovery).

This is the gap it closes: the delivery claim of V1 writes the claim first and the run later, and takes over a claim with no run after 5 minutes (delivery claim). For a ticket, a stranded claim would block the ticket forever, and a takeover after a slow start would pay for two runs.

Claim states:

| State | Meaning | Next |
|---|---|---|
| `running` | Its run is not ended | The run ends |
| `pr_open` | Its run succeeded with a pull request URL in `result.url` | The pull request merges: `done`. It closes with no merge: `needs_human` |
| `needs_human` | The run failed, was cancelled, or succeeded with no URL ("cannot do"). The reason is on the claim | The owner retries, releases or ends the ticket in the console |
| `done` | The pull request merged | None |

At `needs_human`, the owner gets one push. The service also moves the label from the ready label of the agent to `ready-for-human`, if the pilot setup proves that the App can (label permission). If it cannot, the console shows the state, and the owner moves the label.

Built: the service moves no label, in step 4 of the retry either. The App has Issues (read) only (section 9). The console shows the state, and the owner moves the label. The owner can also release a `needs_human` claim in the console: the state `released` ends the ticket for the loop, and its list counts it as ended. A release does not release the dependents of the ticket. They wait until its issue closes, which asks a blocker card (5.4).

Retry: the dispatcher never starts a second run for a claimed ticket by itself. A retry comes from the owner, on a `needs_human` claim, in the console. The steps:

1. The service checks the ticket as the dispatcher would: the pinned revision and blockers, each blocker done, no sub-issues. A ticket has no label check (5.2), and a retry does not check a pause, as the pause holds only before the claim. If a check fails, the retry is refused with the reason.
2. The service asks GitHub for an open pull request from a branch of this ticket. If one exists, the retry is refused with its link.
3. In one transaction, under the loop lock, the service adds 1 to the claim's attempt number, sets the claim to `running`, and makes the new run.
4. The service moves the ready label of the agent back, if it can (label permission).

A retry is fresh by default: a new clone and a new session. The owner can ask for a continue instead (`from: "continue"`, [retry from a workspace spec](retry-from-workspace/spec.md) 4). A continue checks the failed run too: state `failed`, a session and a saved stream state, and a workspace row of the repository of the claim that is not removed and not in a copy. Each failed check refuses the continue with its reason (`not_failed`, `no_session`, `workspace_gone`), and the owner can retry fresh. The new attempt forks the failed session on a copy of the failed workspace, from the failed step, or after the last stored step when the run failed with no step. It keeps the trigger `ticket` and pushes to the branch of its own attempt. If the workspace goes before its copy, the new run fails, and its claim goes back to `needs_human`.

The branch of a ticket run is `agent/<agent id>/issue-<n>-<attempt>`, not `agent/<agent id>/<run number>`. A manual run keeps the run number. A new attempt gets a new branch, so a branch left by an earlier attempt (a pull request closed with no merge, or a `pr.open` that made the branch and then failed) never blocks a retry. The service never deletes a branch (pull request 39 only creates references). The console shows the old branches of a ticket, and the owner deletes them. "Create a reference" for a branch that exists fails, which is a second guard against two runs of one attempt (branch name).

Evidence: the run create, submit and queued recovery lines. The design's risk table asks for a test of a crash between each pair of writes: criteria 74 and 75.

### 5.4 When a blocker is done

A blocker is done when it is closed with `stateReason: COMPLETED` and its last `ClosedEvent` has a `closer` that is a merged pull request (the closer).

- A blocker closed by hand, by a commit, or with a merged pull request that does not target the default branch, is not done.
- A blocker closed as `NOT_PLANNED` or `DUPLICATE`, or closed with no merged pull request, does not release its dependents. The owner gets one card for that blocker: "Release its 3 dependents, or cancel them?". Release marks the blocker done for this list. Cancel drops from the list each open ticket that waits on the blocker, directly or through other tickets of the list, because a ticket that waits on a dropped ticket could never run. An open ticket has no claim and is not stopped. The walk stops at a ticket with a claim that can still merge, and goes on past a released, stopped or cancelled ticket. The card, its push and its Cancel button count the same tickets.
- A blocker that opens again is not done, also after a release.

This is stricter than the tracker guide, which counts any closed blocker (the tracker guide). Evidence: anyone with write access can close an issue, and that would release work whose prerequisite never shipped (the design's conflicts table). No data on how often a blocker closes by hand.

The loop waits for the owner's merges. Only the first wave of tickets runs while the owner is away. Stacked branches come later (section 15).

### 5.5 The pilot limits

- One repository: `jrnxf/kb`.
- One live run for the loop. A claim in state `running` blocks the next claim, also while its run is `queued` for budget or `waiting` for an approval.
- `pr.open` is `ask`. It opens with no card for one repository only after the owner checks that repository's workflows and its Workers Builds previews on `agent/*` branches (section 9). The approval card already shows the files that the service computed (coding agent spec 6.7).
- Built (2026-12-09): `tickets({ label, repositories, openPullRequestsWithoutCard: ["owner/name"] })` clears a repository. The first one to clear is `jrnxf/kb`, in a separate change to the ticket agent. Evidence: in round 1, the owner approved 3 of 3 `pr.open` cards with no note. The cards cost 10m11s and held the one run slot, and ticket #112 waited 11m40s with no blocker. On a cleared repository, the service approves the card of a ticket run itself: the handler still gets the imported commit and the target of the card, and opens the pull request from that commit only (coding agent spec 6.7). The agent `policy` stays `ask`, and `defineAgent` still rejects `"auto"` for `pr.open`. These still ask: a run that is not a ticket run, a ticket run on a repository that is not cleared, and the rerun card of a call that a crash cut, whose result is not known. The merge stays the owner's gate.
- The coding agent's budget uses `atBudget: "queue"` (the owner's pick). New runs wait for the next budget window. A live run can still stop and ask at the global ceiling or a pool cap (budget queue).
- One GitHub App serves the whole platform, installed on all repositories of the owner (the owner's pick of 2026-12-02 in pull request 39, confirmed on 2026-12-03). The agent's trigger names the repositories of the loop, and the service refuses a list for a repository that the trigger does not name. Each token the service asks for names one repository and only the permissions of its use (narrow token).
- Built (after coding agent spec 6.15): the ticket agent may have no fixed `workspace.repository`. A ticket run then clones the repository of its list, which the trigger names. An agent with a fixed repository may name only that repository in its trigger, and one repository has one ticket agent. A queued ticket run keeps its repository in `runs.repository`.
- Built (coding agent spec 6.15): a ticket run gets the network level of its repository, at most the `workspace.maxNetwork` of the agent, as a start from the form does. The default is `limited`: the package registries and GitHub downloads.

Evidence for one run at a time: no one has measured disk use per run. A waiting workspace stays on disk, and the mirror keeps refs for each run (sweeper, mirror repository). One run also makes the crash tests simpler. `LIVE_RUN_LIMIT` (live limit) stays as it is for other agents.

One App with a key that can write to every repository is the risk that the design's risk table names. The owner accepted it. The narrow tokens keep each call to one repository and its permissions, but the key itself can mint a write token for any repository.

### 5.6 The repository's rules, skills and subagents

The agent must work with the repository's `CLAUDE.md`, skills and subagents. On 2026-12-03 it loaded none: every agent started with `settingSources: []` (no settings).

Decided on 2026-12-04: the sandbox path. The owner changed decision D1 of the coding agent spec to design B, and it is built (coding agent spec 6.3, 6.10). `claude` runs in the sandbox with `settingSources: ["project"]`, so a ticket run reads the `CLAUDE.md` of the clone and its imports, its skills and its subagents. The table below is the record of the pick.

| | The sandbox path: `claude` in the sandbox | The host path: `claude` on the host, own tools in the sandbox |
|---|---|---|
| What changes | `claude` runs inside the Podman container with its built-in tools and `settingSources: ["project"]`. It reads `CLAUDE.md` and its imports, the skills and the subagents of the clone itself. The plan token reaches the model through a proxy on the host. `pr.open` stays a tool of the service | No change to the runner. `settingSources: []` stays. The service reads `CLAUDE.md`, the files it imports, and the names and descriptions of `.claude/skills/*/SKILL.md` from the mirror at the base commit, and puts them in the system prompt. Subagents are not available |
| What it costs | Code in the sandbox can switch off the policy hooks and the approvals of the in-sandbox tools, because those hooks run in the same process. The ledger cannot hold the in-sandbox calls. A crash restarts the run from the start: 0.07 to 0.38 USD per run on the round 1 tasks | The platform keeps its five tools. A skill's full text costs context. A subagent of the repository never runs |
| What stays safe | GitHub writes: `pr.open` runs in the service with the App token | Everything in the coding agent spec |
| Changes to `SPEC.md` | V1 3 ("no shell and no sandbox in V1" is already gone with the coding agent spec), V1 5.11 and V1 14 "Always" (`settingSources: []` on every call) get an exception for agents with a workspace | None |
| Evidence | Tool bench round 1. Vendor guide: in a container setup "Claude Code (or your Agent SDK application) runs inside the isolation boundary" (the secure deployment guide, cited in coding agent spec section 3) | Tool bench round 1. No settings |

On `jrnxf/kb`, `CLAUDE.md` is one import line, `@AGENTS.md` (the pilot repository read). `claude` follows `@` imports itself, so the sandbox path needs no stopgap.

The agent can end with no pull request and a reason: "cannot do". Its run succeeds with no `result.url`, and the claim goes to `needs_human` (5.3). Known causes: an edit of a workflow file (the App has no Workflows permission), a host that the network level of the repository does not allow (5.5), and tests that need Postgres or a browser.

### 5.7 The pull request text

- The service writes the line `Closes #<n>` from the claim, as the first line of the body. The model does not.
- `pr.open` refuses a model body or title with a closing keyword (`close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves`, `resolved`) before `#` or an issue URL. The model gets the error, and can reword and try again. A wrong keyword would close an unrelated issue when the pull request merges (closing keywords). The commit messages of the workspace never reach GitHub: the service makes one commit with the title as its message (coding agent spec 6.7), so the title check covers it.
- The pull request holds no run number and no link to the run. The repository can be public, and the run URL is a private address. This removes step 5 of coding agent spec 6.7 (PR run link) for every run, not only ticket runs.
- The run page links to the pull request through `result.url`.

### 5.8 Measure before adding more

The pilot measures, for each ticket: first-pass success (merged with no change by the owner), the cost of each retry, the run time, the disk of the workspace at its peak and at the end of the run, and the time from claim to merge. The peak shows what a live run needs. The end size shows what a kept workspace holds until the sweeper removes it. A decision on parallel runs needs both. The Runs table and the claim table hold all of these. No new metric store.

Built: the disk is in the workspace row of each run: the peak in `workspaces.peak_disk_bytes` (migration 0054), and the end size in `workspaces.end_disk_bytes` (migration 0055). The disk watch of coding agent spec 6.9 measures the volume each minute while the run streams. The row keeps the highest measure and the last measure. So the end size is the size at most one minute before the run ended. The service makes no extra measure at the end. Before the review of 2026-12-07 the service measured it and kept nothing. "Merged with no change by the owner" is not in a table: the pilot reads the commits of each pull request on GitHub.

The deferred items wait for these numbers (section 15).

## 6. Threat model

What the loop changes:

- Issue text becomes the task of a run with a shell. The coding agent spec already treats task text as not trusted (its section 4). The loop adds one guard: the text is the pinned text that the owner approved.
- A second host can answer an approval through the API (section 8). Before, only a browser on the private network could.
- The service writes to GitHub on its own: a label move, and the branch and pull request after an approval.

| What must stay safe | Guarantee | How |
|---|---|---|
| The approval | A ticket runs only in the form that the owner approved | Pinned revision and blockers (5.1). The input is the pinned text |
| The ready label | A label from another account proposes no list | The actor check (5.1.1). A ticket runs only after the owner approves its list in the console (5.2) |
| Issues | A pull request of the loop closes its own ticket only | The service writes the line, and `pr.open` refuses a keyword from the model (5.7) |
| The API token | It can read lists and answer cards. So it can start runs: an approve or a release makes the dispatcher claim tickets. It can do this only for a list or a card that the service already made, never for issues of its own choice. It cannot propose a list, approve a tool call, or read a run | Its routes are only those of section 8. `pr.open` still asks the owner on a repository that is not cleared, so a run started with a stolen token writes nothing to GitHub there without the owner. On a cleared repository it cannot approve a list or release a blocker (owner decision of 2026-12-09), so it starts no run there. The token approval risk (section 14) |
| Other repositories | A run writes to its ticket's repository only | Each token names one repository (narrow token), and the trigger names the repositories of the loop (5.5) |

## 7. Platform surface

| Part | Change |
|---|---|
| Modules | New: `platform/tickets/` (the list, the dispatcher job, the claim, the GitHub reads). It uses the GitHub App client of pull request 39 |
| `defineAgent` | A new trigger, `tickets({ label: "ready-for-<agent>", repositories: ["owner/repo"] })`. An agent with it must have a workspace |
| Run trigger | A new trigger kind, `ticket`, with the repository and the issue number in the detail. The `runs.trigger_kind` check gets the value |
| `pr.open` | The closing line from the claim, the keyword refusal, no run link, the ticket branch name |
| Database | Three tables: `ticket_lists` (the record and its state), `ticket_list_items` (the pinned issue, revision and blockers), `ticket_claims` (5.3, with its state, run, attempt number and reason). One table for owner cards: `ticket_cards`, for the list approval and the blocker card. One migration, numbered after the last one on `main` when it lands. Migration 0058 adds `ticket_spec_watches` (5.1.1) and `ticket_lists.proposed_by` |
| Config | `GITHUB_OWNER_LOGIN`. `TICKETS_API_TOKEN` (section 8). One `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` for all agents (section 9) |
| HTTP | The routes of section 8 |
| CLI | `tiller tickets propose`, `tiller tickets list`. The dispatcher also proposes a list by itself (5.1.1) |
| UI | A Tickets card on the home screen, which updates from a `tickets` event on `/api/events` (no ticket text in the event): the pending list with its approve, approve some, and deny, each list with the state of each ticket, and the blocker cards. A push opens the card. The owner picks the card from a mock before the build |
| Notifications | A push for a pending list, a blocker card, and a ticket at `needs_human` |

The approval card of a list is not a row of `approvals`. That table belongs to one run and one tool call (approvals), and a list has neither.

## 8. The API for an external status app

The agents host keeps the only record. An external status app on another host reads it on its own poll and shows the card. Its approve button calls these routes. Nothing syncs two records.

| Route | Purpose |
|---|---|
| `GET /api/ticket-lists?state=pending` | Lists with their version, repository, spec issue, and tickets (number, title, blockers) |
| `GET /api/ticket-cards?state=pending` | Blocker cards: the blocker, its close reason, and the dependents |
| `POST /api/ticket-lists/:id/answer` | `{ answer: "approve" \| "deny", version, note?, issues? }`. `issues`, on an approval only, names the kept tickets (5.1). 400 when a kept ticket waits on a left-out ticket of the list. 409 when the version changed. 409 when the list was answered |
| `POST /api/ticket-cards/:id/answer` | `{ answer: "release" \| "cancel", version, note? }`. The same 409 rules |

Access:

- The console uses these routes with the guards of today (API border).
- The external app sends `Authorization: Bearer <TICKETS_API_TOKEN>`. These four routes accept it and skip the `Origin` check for it, as the webhook route skips it for its signature. Every other route refuses the token.
- No route answers the token with run text, tool output, or a store value.
- The token is a secret in the env of the service and of the external app. A change of the token is a change in both.

The external app's view is not part of this repository. The console card comes first. The external view follows.

## 9. Setup of the pilot repository

The owner does these steps. `docs/host.md` gets them.

| Step | Today on `jrnxf/kb` (section 3.1) | Needed |
|---|---|---|
| Labels | Only `wontfix` | The five triage labels (the five labels) |
| Issue settings | Not read | Sub-issues and issue dependencies on |
| The App | One App on all repositories of the owner | Contents (write), Pull requests (write), Issues (read), Checks (read). No install step for `jrnxf/kb` |
| The label proof | Not done | With an App token, add and remove a label on a test issue. If it fails, the App needs Issues (write), or the owner moves the labels |
| The spec close | The spec stays open at 3/3 | When a list ends and every sub-issue of its spec closed as completed, the service adds one comment that lists the merged pull requests and closes the spec as completed. The label stays. A spec with a sub-issue that is open, not planned or a duplicate stays open, and the console says why. See "The spec close" below |
| App env names | Clash (App env names) | One App, one set: `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. The event watcher asks for read-only tokens (narrow token) |
| `main` | Required check `test`, no force-push, no delete. No required pull request | Add: a pull request is required. Turn on "Delete head branches" |
| CI | `test.yml`, `contents: read`, no secret | No change. Check the Workers Builds preview for an `agent/*` branch: what it deploys, and where |
| Sandbox | The coding agent image | The network level of the repository (coding agent spec 6.15). `limited`, the default, reaches the npm registry, where the Claude Code CLI comes from. Playwright's browser download is from another host, which only `full` reaches, and only when the `maxNetwork` of the agent allows it. No data says which level the pilot needs |
| `CLAUDE.md` | `@AGENTS.md`, no check command | Name the check commands: `bun test`, `bun run test:mod`, `bun run typecheck`, `bun run build` |

### The spec close

- The dispatcher calls `settleSpecs` (`platform/tickets/spec-close.ts`) at the start of each tick. It takes up to 20 closed lists whose spec is not settled, reads the sub-issues of the spec, and decides. Fresh lists come first (no failed write, no failed read, not `kept`), so lists that fail at each tick never starve a list that just closed.
- The state is on the list (`spec_close_state`, migration 0057): null (not tried), `commented` (the comment is posted, the close is not), `closed`, `kept`, `blocked` (GitHub refused the write with a 403). A write that fails for another reason keeps the state as it was (null, or `commented` once the comment is posted). `closed` ends the work. `kept` ends it one hour after the list closed, because GitHub closes a sub-issue a moment after its merge. The others try again at the next tick. So a restart or a second tick adds no second comment and no second close.
- The writes use the token of `pr.open` (Contents and Pull requests: write). GitHub lists "update an issue" and "create an issue comment" under Issues: write or Pull requests: write. No data says which one suffices for an App token. The first live close is the proof.
- On a 403 the service logs the permission message once (a tick does not repeat the note of the last tick), keeps the message in `spec_close_note` with `spec_close_failure` = `denied`, and tries again at each tick. The owner adds Issues: write to the App, and the next tick closes the spec. Another write failure keeps a note built from its status (`failed`), so a retry that fails the same way writes nothing new. A read of the spec that fails sets `spec_read_failed_at`, apart from the note and the failure, so a stored refusal stays on the card with its call to close the spec by hand. The first failed read logs. The next ones write and log nothing. A read that goes through clears the mark. With no refusal, the card says that the service could not read the spec. The log line names the repository and the full error. Only a GitHub call is stored as a failure. A database error stops that list before its next GitHub write, goes to the log, and the next tick reads the list and the spec again. It never stops the other lists or the dispatch of the tick.
- The list keeps a fact of each GitHub write when it happens (migration 0061): `spec_comment_posted_at` after the comment went through, `spec_close_sent_at` before the first close request goes out, and `spec_closed_at` after the close went through. No store clears a fact. A retry keeps the note and the failure of the last answer, so a close that fails the same way at each tick writes nothing and logs nothing new. The comment ends with the fixed marker `<!-- agents:spec-close:<list id> -->`. Before a post, the service reads the last 50 comments of the spec. When one has the marker of this list, it stores the comment fact and posts nothing, so a comment whose answer or whose store was lost is not posted twice. The comment of an earlier list of the spec does not count.
- A list that finds its spec closed decides who closed it from the facts alone. A close request went out and no failure is stored: the answer or its store was lost, so the service closed it, at the time of the first request. When another list of the spec has a `spec_closed_at` after this list closed, the note says the service closed it for an earlier list. An older stamp was undone by a reopen, so it does not count. A stored answer with a status other than 403 may still have closed the spec, so the note says only that the spec was already closed. Otherwise (no close request, or a 403) the note says "closed on GitHub, not by the service".
- GitHub answers 200 to a close of a closed issue, with the issue and its `closed_by`. When `closed_by` is not a bot, a person closed the spec between the read and the close, and the note says "closed on GitHub, not by the service", whatever other lists of the spec say. Two gaps stay. A close by another bot counts as the service's. A retry after a stored failure whose answer and store are both lost counts by that stored failure.
- Migration 0061 fills the facts of the rows from before it: a `commented` row gets the comment fact, and a `blocked` row or a `commented` row with the old permission note gets the `denied` failure. No old row gets a close request, so none is counted as a close by the service. An old `closed` row keeps a null `spec_closed_at`: before 0061 a spec closed by hand also stored `closed` with no note, so the row does not show who closed it. The card says "Spec #N is closed."
- The Tickets card shows each closed list whose spec close is not settled, first, and each list that closed within the last day (`GET /api/ticket-lists?state=closed&recent=true`). With no spec client (no GitHub App write client), nothing settles a spec, so the card leaves out the unsettled lists instead of saying that the spec closes next. A closed list shows its progress and its spec close, and no open ticket: since migration 0060 the approval of a new list of a spec closes the old one, and the open tickets show under the new list. The card says why the spec stays open, or that it closed and when ("Spec #N is closed." when no time is known), with a link to the spec issue. Only a `denied` close asks the owner to act.
- A spec with no sub-issue, or with more than 100, stays open.

## 10. Test strategy

| Level | Tool | What it covers |
|---|---|---|
| Unit | `bun test` | The ready rule of 5.2 on fixture GraphQL answers: a changed revision, a ticket with no label, a blocker closed by hand, closed as not planned, released, opened again. The keyword refusal of 5.7 |
| Integration | `bun test` with Postgres and a fake GitHub | A list from propose to approve to claim to `done`. A crash between each pair of writes of 5.3. A retry with a branch on GitHub. The 409 of a stale answer. The token refused on another route |
| Live | `bun run test:live` | One list of two tickets, one blocking the other, on a scratch repository. A real run, a real pull request, a merge by the test, and the second ticket claimed on the next tick |

Each test meets `docs/testing.md`. The bugs that the new tests catch: "a ticket runs two times", "a ticket is stuck after a crash", "a ticket runs in a form the owner did not approve", "a pull request closes the wrong issue".

## 11. Success criteria

The numbers go on from the event watcher spec, which ends at 68. Targets with a number are proposals with no measurement.

The list:

69. A proposed list is `pending` until the owner answers. No ticket of a pending or denied list runs. No ticket that the owner left out of an approval runs, and an approval that keeps a ticket but leaves out its blocker in the list gets 400.
70. A change to the title, the body or the blockers of an approved ticket stops it before its claim. The console shows "changed since approval".
71. A list that names an issue with sub-issues, the spec issue, or an open blocker outside the list is refused, with the reason.
72. An answer with an old version gets 409, from the console and from the external app.

The dispatcher:

73. A ticket of an approved list with all blockers done is claimed on the next tick, with no label of its own. A ticket that the owner paused in the console is not claimed.
74. A kill of the service between any two writes of 5.3 leaves either no claim and no run, or one claim with one run. After a start, the run goes on with no user action.
75. Two ticks at the same time claim one ticket in total, also when two different tickets are ready.
76. With one live run of the loop, no second ticket is claimed, also while that run is `queued` for budget or `waiting`.
77. A tick makes one GraphQL request per repository when no connection has a second page, and no model call. The request also reads the pull request of each `pr_open` claim.

Blockers:

78. A blocker closed by hand, closed as not planned, or closed with no merged pull request releases no dependent. The owner gets one card for it.
79. Release on that card makes its dependents ready on the next tick. Cancel drops them from the list.

The run and the pull request:

80. A ticket run's input is the pinned text. Its branch is `agent/<agent id>/issue-<n>-<attempt>`.
81. The pull request body starts with `Closes #<n>` of its ticket. A model title or body with a closing keyword is refused before any write. The pull request holds no run link.
82. A run that fails or ends with no URL puts its ticket at `needs_human`, and the owner gets one push.
83. A retry of a ticket with an open pull request on GitHub does not start, and names the link. A retry after a pull request closed with no merge starts on a new branch, `issue-<n>-<attempt + 1>`. A retry of a ticket that changed since approval, or whose blocker is not done, does not start.
84. A merged pull request moves its claim to `done`. One closed with no merge moves it to `needs_human`.

Access:

85. The API token answers only the four routes of section 8. Every other route refuses it.
86. A run of the loop cannot write to a repository that the trigger does not name.

Pilot:

87. On the host, a list of 3 tickets on `jrnxf/kb`, one blocked by another, ends with 3 merged pull requests. The owner only approved and merged.
88. The pilot records first-pass success, retry cost, run time, the workspace disk at its peak and at the end of the run, and claim-to-merge time for each ticket.

Engineering:

89. `bun run check` passes with no warning.

## 12. Decisions

### 12.1 Picked by the owner

| Name | Pick | Date |
|---|---|---|
| The design pick | The merged design of the two reviews, as accepted after six rounds | 2026-12-03 |
| The approval place pick | Both places, one record. The agents host keeps it. The console card comes first, the external app's view second | 2026-12-03 |
| The budget pick | `queue` at the coding agent's budget | 2026-12-03 |
| The pilot pick | `jrnxf/kb`. Its CI downloads are a known risk, with "cannot do" as the answer | 2026-12-03 |
| The tracker pick | GitHub Issues, not the local markdown tracker | 2026-12-03 |
| The install pick | One App on all repositories of the owner, as picked in pull request 39 | 2026-12-03 |
| The one App pick | The event watcher and the coding agent share one App and one set of env names | 2026-12-03 |
| The token pick | The external status app can approve and deny, with the risk of section 14 | 2026-12-03 |
| The token on a cleared repository | "No token": `TICKETS_API_TOKEN` cannot approve a list or release a blocker card on a cleared repository, because the runs there open pull requests with no card. It may still deny and cancel. The refusal is 403 `forbidden` | 2026-12-09 |
| The record of a service approval | "Store it": when the service approves `pr.open` for a ticket run on a cleared repository, it stores an approved row with the approved commit and input (no card, no event). A rerun after a crash takes that commit, not the workspace commit of that time | 2026-12-09 |
| The label pick | One `ready-for-<agent>` label per agent. The shape of the issue picks a run now, a list, or a ticket (5.2.1) | 2026-12-09 |
| The propose pick | The service proposes the list when the labeled spec gets its sub-issues (5.1.1) | 2026-12-09 |
| The approval pick | The approval of a list makes its tickets ready. A ticket needs no label of its own, and the owner pauses one ticket in the console (5.2) | 2026-12-11 |

### 12.2 Made by this spec

Each is open to the owner's correction.

| Name | Decision | Evidence |
|---|---|---|
| The pinned text decision | The run reads the pinned text, not the live issue | 5.1. A later edit cannot reach a run |
| The revision decision | A revision is a hash of the title and the body. Labels and comments are not in it | 5.1. Labels change as the loop works. Comments are not input |
| The label switch decision | Replaced on 2026-12-11 by the approval pick (12.1): a ticket needs no label, and Pause in the console pauses it (5.2) | The ticket label was a second gate that failed with no word (5.2) |
| The claim table decision | One claim per ticket, written with its run in one transaction | Run create, delivery claim, queued recovery |
| The branch decision | A ticket run's branch is `agent/<agent id>/issue-<n>-<attempt>` | The retry check needs a key per ticket. The attempt number lets a retry start after a closed pull request, because the service never deletes a branch. "Create a reference" fails on a branch that exists (branch name) |
| The no auto retry decision | The dispatcher never starts a second run for a ticket by itself | No data on how often a retry passes. A retry costs a run |
| The blocker card decision | A blocker closed without a merged pull request gets one card, not a silent release | The design's conflicts table, the closer |
| The card table decision | List and blocker cards live in their own table, not in `approvals` | Approvals |
| The token decision | One bearer token for the four routes of section 8 | API border. The external app runs on another host |
| The read token decision | The event watcher asks for tokens with read permissions only, from the one App | Narrow token. The owner picked one App on 2026-12-03, and the event watcher must stay read-only |

### 12.3 Open for the owner

| Name | Question | Options | State |
|---|---|---|---|
| The where-claude-runs pick | Where does `claude` run for the coding agent? | The sandbox path. The host path (5.6) | Closed on 2026-12-04: the sandbox path (coding agent spec D1, design B). Built |

## 13. Assumptions

Each one is a guess of the author, not a decision.

| Name | Assumption |
|---|---|
| The one list assumption | One spec has one open list at a time. A newly approved list of the spec replaces it (5.1). Two specs of one repository each have a list, and the older approval runs first. Until 2026-12-11 the limit was one list per repository. The owner asked for more after two labeled specs showed one list |
| The order assumption | Ready tickets run in the order of the list, which is the order `/to-tickets` filed them |
| The owner login assumption | One GitHub login is the owner. No second person can approve |
| The default branch assumption | Every pull request of the loop targets the default branch |
| The draft assumption | The pull request opens ready for review, as in the coding agent spec |

## 14. Risks and unverified points

| Name | Risk | Plan |
|---|---|---|
| The approval growth risk | An approval could grow to cover work the owner never saw | The pinned list (5.1), criterion 70 |
| The duplicate run risk | A crash or two ticks start two runs, or strand a ticket | One transaction (5.3), the retry check, criteria 74 and 75 |
| The wrong close risk | A wrong `Closes #n` closes an unrelated issue, or a private run link lands in a public pull request | 5.7, criterion 81 |
| The workflow risk | Code of the pull request runs in the repository's workflows before review | `ask` in the pilot, and the workflow and preview check before `auto` (5.5) |
| The wrong evidence risk | A pull request can change a check script or a test, and pass on the wrong evidence | The required check on the current head. The approval card lists changed files, so a change under `test/` or in `package.json` scripts is visible. No automatic flag in the pilot. No data on how often it happens |
| The disk risk | The host disk fills while slots look healthy | One run at a time (5.5). The pilot measures the disk of each workspace at its peak and at the end of the run (criterion 88). The end size is what a kept workspace holds until the sweeper removes it |
| The budget stop risk | A live run stops at the ceiling or a pool cap | `queue` holds only new runs (budget queue). A stop at a cap asks the owner as today |
| The rules risk | The agent misses the repository's rules and skills | 5.6. The stopgap prompt until the pick |
| The sandbox limit risk | Some tickets cannot run in the sandbox: a workflow file edit, a download outside the egress list, a test that needs Postgres or a browser | "Cannot do" moves the ticket to `needs_human` (5.3). On `jrnxf/kb`, the browser tests and the Claude Code CLI download are not measured in the sandbox |
| The App key risk | The one App key can write to every repository of the owner | Accepted by the owner. Each token is narrow, the trigger names the repositories of the loop (5.5), and the key never enters the container |
| The label permission risk | The label move may need Issues (write). The fact comes from a model summary of the docs | The label proof in section 9. The fallback: the owner moves labels |
| The token approval risk | A stolen `TICKETS_API_TOKEN` approves a pending list or releases a blocker, and runs start that the owner did not approve | The token reaches only pending records that the service made. The owner gets a push for each answer, also one from the token. `pr.open` stays `ask` in the pilot. The owner decided on 2026-12-09: on a cleared repository the token cannot approve a list or release a blocker (it still denies and cancels). The service refuses it with 403 |
| The rate risk | A large list makes one GraphQL query cost more points | No data. The pilot logs the cost of each query. One query per repository per minute is far below 5 000 points an hour for small lists |
| The merge wait risk | Only the first wave runs while the owner is away | Accepted in the pilot. Stacked branches are deferred |

## 15. Out of scope

Deferred until the pilot gives numbers:

| Item | What unlocks it | Its shape when it comes |
|---|---|---|
| A pull request reviewer agent | The rate of pull requests the owner sends back | A different model from the coder, with a new `pr.comment` tool and the review criteria in the prompt |
| CI fix runs | How often agent pull requests fail CI. The dry run below counts it | A mode of the coding agent, tied to the pull request's current head, at most 2 tries. (Stale since the interactive session spec: "The service cannot update a reference today". A run of a chat moves its branch forward with `updateRefs` and `beforeOid`, interactive session spec 4.2, and the update mode of `pr.open`, 5.8.) It still needs a spec change |
| Parallel runs | Disk and memory per run | A cap below `LIVE_RUN_LIMIT`, after limits on mirror storage and waiting workspaces |
| Stacked branches | How long tickets wait for merges | A branch from the blocker's agent branch. Create-only |
| A spec completion check | Specs that finish with gaps | The full suite on `main` when the last ticket merges, with gaps filed as `needs-triage` |
| A writer in the external status app | More than one loop at a time | Out of this repository |

The CI fix dry run (2026-12-17) collects the rate data for CI fix runs. It starts no run, writes no row and makes no GitHub call:

- Trigger: a `check_suite` delivery of the GitHub App with action `completed` and a conclusion of `failure` or `timed_out`. Other conclusions and actions log nothing.
- Match: a workspace row with a `pull_request`, whose `branch_head` is the `head_sha` of the suite, on the repository of the delivery. One line for each chat: the tip of the chat when its row has the head, else the newest run that has it.
- The line: `CI fix dry run: run <id>, chat <id>, <owner/name>#<n>, head <sha>, conclusion <c>, follow-up allowed yes|no (<code>), delivery <id>.` The answer comes from the checks of the follow-up route (`followUpRefusalNow` in `platform/controls/follow-up.ts`): an ended chat run with a session, the tip of its chat, a workspace that is not removed. A ticket run gets `no (ticket_run)`.
- Count: `journalctl -u tiller --since "14 days ago" | grep "CI fix dry run:"`. One red commit can send several suites (one for each app), so count distinct heads.
- It needs the GitHub App to deliver `check_suite` events, and an agent with a `github` source webhook trigger, because the receive steps check the signature against that source.

Not planned: a ticket groomer, a flake fixer, a dependency fixer, a spec checker before filing, a retro agent, and the local markdown tracker.

## 16. Changes to other specs when this spec is approved

Status on 2026-12-07 (module review):

- Applied: `SPEC.md` 5.13 (the machine routes), `SPEC.md` 5.11 (the sandbox exception for an agent with a workspace), and every item of the coding agent spec below (6.7 steps 4 and 5, the App permissions, one App).
- Not applied: `SPEC.md` 5.9, 5.12, 5.14, 15 and 19. `SPEC.md` names the trigger kind `ticket` only. This spec and `docs/agents.md` hold the rest until then.

`SPEC.md`:

- 5.9: add the `tickets` trigger and the trigger kind `ticket`.
- 5.12: add the three pushes of section 7.
- 5.13: "The webhook route is the only route for machines" becomes "The webhook route and the four ticket routes with the ticket API token are the only routes for machines."
- 5.14: add the routes of section 8.
- 15: add criteria 69 to 89.
- 19: add the risks of section 14.
- If the sandbox path of 5.6 is picked: 5.11 and 14 "Always" get the exception for agents with a workspace.

The coding agent spec (after pull request 39):

- 6.7 step 4: a ticket run's branch is `agent/<agent id>/issue-<n>-<attempt>`.
- 6.7 step 5: no run line and no run link. The service writes `Closes #n` for a ticket run, and refuses a closing keyword from the model.
- The App permissions: add Issues (read) and Checks (read). Install on the repositories of the trigger only.
- One App for all agents, not a second App for the event watcher. One set of env names, `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. The event watcher asks for read-only tokens.

## 17. Build order

Sizes come from the V1 build log, as in the coding agent spec: a mean of 23 agent minutes for an Opus task and 9 for a Sonnet task, and 22 for a module review with its fixes. No task of this list was measured. Waits for the owner are not counted.

| Order | Task | Model | Minutes |
|---|---|---|---|
| 1 | Amend pull request 39: Issues (read), Checks (read), the closing line, no run link, the ticket branch, one App for all agents | Sonnet | 9 |
| 2 | Merge `build/m4-repo`. Key its token provider by repository, not by agent (mirror token) | Opus | 23 |
| 3 | Build `pr.open` with 5.7 | Opus | 23 |
| 4 | The tables, and `createRun` in a caller's transaction | Opus | 23 |
| 5 | The list: propose, the GitHub read, the pin, the CLI | Opus | 23 |
| 6 | The dispatcher job and the ready rule | Opus | 23 |
| 7 | The claim states, the retry check, the blocker card | Opus | 23 |
| 8 | The crash tests between each pair of writes | Opus | 23 |
| 9 | The routes of section 8 and the token | Sonnet | 9 |
| 10 | The console card, after the owner picks a mock | Opus | 23 |
| 11 | Module review and fixes | Opus | 22 |
| 12 | The setup of section 9 | Owner | wait |
| 13 | The pilot run, criterion 87 | Owner and agent | wait |

CI: the last eight green runs of `bun run check` on this repository took 4.2 to 8.0 minutes, with a median of 4.7 (GitHub run timing, 2026-12-03). Tasks 1 to 10 are one pull request each: 10 runs of about 5 minutes is about 50 minutes. Deploy: the host gets a new commit of `main`, for example on a timer (`docs/host.md:221`). No data on its delay. It is not counted.

Total: about 224 agent minutes for the tasks, plus 50 for CI, so about 274 minutes before the pilot. Section 5.6 comes after the pick.
