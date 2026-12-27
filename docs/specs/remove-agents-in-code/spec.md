# Spec: remove the agents in code

<<<<<<< HEAD
Status: planned, and the build runs. Task 1 of section 5 is built: `bun scripts/cut-list.ts` proves the cut list from the import graph, and section 2 holds its result. Each later pull request has an issue file in [issues/](issues/), and section 5 holds the waves. The drop of the tables (issue 17) waits for the owner's word.
Date: 2026-12-26. The plan: 2026-12-27, on `main` at `607ed723c`.
=======
Status: a draft. It holds the decision, the survey and the order of the work. Task 1 of section 5 is built: `bun scripts/cut-list.ts` proves the cut list from the import graph, and section 2 holds its result. Task 2 is built too ([issue 01](issues/01-shared-helpers.md)), so the files and the counts of section 2 are those from before it.
Date: 2026-12-26.
>>>>>>> origin/main

The decision is in decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md), item 2. The layout of a build is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

The repository holds two products in one service. The owner decided on 2026-12-26 to remove the older one: the agents that are defined in code, their engine and their screens. Threads, the runner, the hub and the desktop app stay, and so does each part that automations use.

The change is a success when all of these are true:

1. The service starts and serves the hub with no registry of agents and no executor.
2. No screen, route, command or table of the agents in code is left, apart from the parked receive path of section 4.
3. Each test of the threads, the runner, the hub and the desktop app passes.
4. The phone can open a runner thread.

## 2. Facts

From the import graph on 2026-12-27, on `main` at `e46e8ec55`. Each number counts TypeScript without tests and test helpers. The first survey (2026-12-26, `d2afbb5ec`) read imports by hand. Section 2.6 lists what it had wrong.

`bun scripts/cut-list.ts` prints these numbers again. `--files` lists each file with its product and its importers, `--couplings` lists each import from what stays to what goes, and a file name shows who imports that file. The top of the script says what it cannot see: URLs of routes, SQL, and the two halves of one file. `scripts/cut-list/products.ts` names the files that the agents in code own. That list is a judgement, made by reading. The script finds the rest from it.

On 2026-12-27, at `607ed723c`, the script counts: `platform` 18,366 lines that stay, 11,474 for both and 66,150 that go. `web` 58,228, 27,717 and 31,190. 128 test files go. 224 couplings in 49 files. The automations and the event triggers merged between the two counts, so the numbers of what stays grew. The tables below keep the count of `e46e8ec55`.

### 2.1 The service (`platform/`, 94,175 lines)

| Group | Lines | Parts |
|---|---|---|
| Only the agents in code | 66,150 | `runs`, `runtime`, `sandbox`, `tickets`, `tools`, `define`, `budget`, `controls`, `blocked`, `diagram`, `findings`, `mail`, `model-pick`, `model-proxy`, `profile`, `threads` (the titles of run threads), `github`, `registry.ts`, `remember.ts`, `duration.ts`, 36 files of `db` (12,158 lines) and 16 files of `http` (4,123 lines). Also parts of mixed folders: `attachments` without `limits.ts`, `repo` without `marks.ts`, the notifier, the budget push, the credential push and the watchers of `notify`, `ci-red`, `controls`, `finding`, `manual` and `schedule` of `triggers`, and `note` and `run-reminders` of `reminders` |
| Only what stays | 16,564 | `access`, `automations`, `hub` and `machine`, for the most part, `main.ts`, `cli.ts`, `http/server.ts`, the routes of the hub and of automations, `repo/marks.ts`, `triggers/automation.ts`, `queue.ts`, `relay.ts` and `reminder.ts` |
| Both | 11,275 | `config.ts`, `http/api-types.ts`, `http/router.ts`, in `db`: `pool`, `schema`, `listen`, `triggers`, `reminders` and the files of the hub, `triggers/slots.ts` and `webhook.ts`, `notify/channel.ts`, `reminders/at.ts` and `check.ts` |
| No product | 186 | A fake of the hub tests and a type file |

"Only what stays" says who imports a file, not that the file is clean. 47 files that stay import 222 times from files that go: `scripts/cut-list/couplings.txt` holds each pair. `main.ts` (33), `http/server.ts` (32), `http/routes/threads.ts` (16), `http/routes/events.ts` (15), `cli.ts` (12), `triggers/webhook.ts` (10) and `triggers/queue.ts` (8) hold most of those of the service.

`platform/testing/` is a test helper, so no number above counts it. `postgres.ts` and `reset-db.ts` in it stay: the tests of the hub and of automations use them. `index.ts` and `profile.ts` go.

### 2.2 The tables

| Group | Tables |
|---|---|
| Stay | `automations`, `automation_runs`, `automation_settings`, `automation_events`, `runner_github`, `runner_github_repositories`, `push_settings`, `access_credentials`, `access_pairings`, `hub_identity`, `hub_runners`, `thread_copies`, `thread_copy_purged`, `thread_entries`, `mailbox_commands`, `thread_seen`, `thread_files`, `hub_files`, `thread_push_claims`, `push_subscriptions`, `service_heartbeat`, `webhook_deliveries`, `repository_marks`, `machine_samples` |
| Open | `reminders`, the table of the old reminders (it has run id columns, and its queries join `runs`). It goes if the owner removes the push of the old reminders, and it stays with a trim if not ([issue 14](issues/14-the-old-reminders-go.md)) |
| Go | `runs`, `run_events`, `run_steps`, `session_entries`, `agent_run_counters`, `approvals`, `approval_changes`, `missed_slots`, `schedule_controls`, `schedule_skips`, `schedule_slots`, `workspaces`, `repository_networks`, `profiles`, `repository_profiles`, `profile_heads`, `thread_views`, `threads`, `title_calls`, `pull_request_states`, each ticket table (`ticket_lists`, `ticket_list_items`, `ticket_cards`, `ticket_claims`, `ticket_spec_watches`), `model_picks`, `model_requests`, `budget_overrides`, `agent_store`, `tool_calls`, `github_writes`, `attachments`, `credential_pauses`, each finding table (`findings`, `finding_sightings`, `finding_trigger_runs`), `blocked_attempts`. 37 tables of the 62 of `platform/db/schema.ts` |

Four files that stay read a table that goes: `db/reminders.ts`, `db/machine.ts` and `db/repository-marks.ts` read `runs` (the last one reads `workspaces` too), and `db/triggers.ts` reads `runs`, `missed_slots` and `schedule_slots`. Raw SQL is outside this check.

A drop of a table deletes the owner's data on the host: runs, tickets and stores. It is a production database write, so it needs the owner's word, in its own task, after a backup.

### 2.3 The web app

- Only the agents in code, 31,190 lines: the routes `agents`, `agent`, `run`, `runs`, `tickets`, `known-issues`, `schedule`, `approval`, `new-thread` and `repository-profile`, the parts under `components/run`, the agent parts without `agent-mark.tsx` and `agent-html.tsx`, the store editor, the start dialog, the handoff dialog, the credential banner, the phone approval, the runs feed, the ticket graph, the tickets card, the known issues part, the repository field, `components/review` without `parts.tsx`, and the views of `api/` that only these screens read.
- Only what stays, 43,447 lines. Both, 27,369 lines: the chat parts, the `ui` parts and the queries, for the most part.
- No product, 2,098 lines: build tools, `ui` parts with no user, and parts that a build has not wired yet (`automation-preview.tsx`, `agent-html.tsx` with the page notes). Do not delete the last group with the agents in code.
- 11 files that stay lose a branch: `app/skeletons.tsx` (16 imports), `router.tsx` (15; each of `/` and `/threads/$id` has a run branch), `shell.tsx` (6), `api/queries.ts` (6), `new-thread/pickers.tsx` (2), and one import in each of `api/keys.ts`, `api/workspace-view.ts`, `lib/thread-defaults.ts`, `thin-sidebar.tsx`, `routes/machines.tsx` and `routes/protocol-thread.tsx`. `nav.ts`, the palette, `phone-home.tsx`, `settings.tsx` and `repositories.tsx` import nothing that goes. Their links and their API reads still need a look.

### 2.4 Outside the service

| Folder | Group |
|---|---|
| `examples`, `sandbox`, `skills` | Only the agents in code |
| `schemas` | `run-profile.v1.schema.json` goes. `worktree.v1.schema.json` stays: `runner/worktrees/setup.ts` names it |
| `relay` | Stays, parked. It imports `agentIdPattern` from `platform/define/ids.ts`, which goes |
| `chat`, `runner`, `desktop` | Stay. None of their files import a file that goes, and no file of them serves only the agents in code |
| `tests`, `scripts` | Mixed. `--files` gives the product that each one needs |
| `e2e` | Mixed. Each file needs a look: a browser test opens a page by its URL, which an import graph does not show |

The package exports `./define`, `./tools`, `./mail`, `./testing` and `./diagram` exist for agent files and go. The commands `check`, `store`, `runs`, `tickets`, `model-picks`, `blocked` and `sandbox` of the CLI go. `pair`, `devices`, `start`, `migrate` and `reset` stay.

### 2.5 The GitHub App

Read on 2026-12-26, on `main` at `265230484`. The owner picked on the same day: the service drops the GitHub App with the agents in code.

| Use of the App | Caller | Group |
|---|---|---|
| The event source: `check_suite`, `issues` and `sub_issues` through the relay | `platform/triggers/webhook.ts`, `platform/triggers/ci-red.ts`, `platform/define/triggers.ts` | Only the agents in code. The receive path stays, parked (section 4) |
| Read tokens for the tools of an agent | `platform/tools/github/` | Only the agents in code |
| `pr.open` and the commit author | `platform/tools/pr.ts`, `platform/main.ts` | Only the agents in code |
| The fetch into the mirror, and the install check before a run with a workspace | `platform/main.ts`, `platform/runs/executor.ts` | Only the agents in code |
| The repository list of the start form, and the workflow scan | `platform/http/routes/repositories.ts` | Only the agents in code |
| The ticket loop | `platform/tickets/` | Only the agents in code |
| The pull request states of the runs | `platform/runs/pull-states.ts` | Only the agents in code |
| The icon lookup of a repository | `platform/repo/marks.ts` | Stays. It is the one caller that the removal keeps |

A thread never uses the App. The runner runs `gh` with the owner's sign-in ([the tools for threads spec](../thread-tools/spec.md), section 4, rule 7).

On the host of the first owner, the 200 newest runs (2026-12-17 to 2026-12-26) hold 176 runs from a `check_suite` event, 19 from a schedule and 5 by hand, the last of them on 2026-12-18. 76 of the runs offered a handoff, and the owner took none. The owner said on 2026-12-26 that no agent in code does work that the owner needs, so each one can stop before the removal.

### 2.6 What the first survey had wrong

It named these as parts of the agents in code, and a part that stays needs them:

1. `schemas/worktree.v1.schema.json`: the runner.
2. `web/src/components/agent-mark.tsx`: the sidebar, the board and the archive. It is the mark of a provider, not of an agent in code. `agent-html.tsx` serves threads too, and nothing imports it yet.
3. `platform/testing/postgres.ts` and `reset-db.ts`: the tests of what stays.
4. `platform/http/routes/events.ts`: the live stream of the hub page carries the changes of automations and of repository marks.

It named these as shared or did not name them, and only the agents in code use them, apart from the start of the service, its routes and its queue:

1. `platform/attachments/`: `service`, `store`, `sweep`, `name`.
2. `platform/github/`, and in `platform/repo/`: `mirror`, `pull-request`, `intake`, `skills`.
3. `platform/notify/`: `notifier`, `budget-push`, `credential-push`, `watchers`.
4. `platform/triggers/`: `schedule`, `controls`, `finding`, `ci-red`, `manual`. `platform/reminders/`: `run-reminders`, `note`. `platform/http/`: `run-session`, `tool-output`.
5. In `web/src/`: about 5,600 lines more than the survey counted (a few of them are newer than it), among them `components/review/changes-review.tsx`, `components/model-pick.tsx`, `components/ui/empty.tsx`, `lib/highlighter.tsx`, `hooks/use-uploads.ts` and `hooks/use-hash-target.ts`.

The plan of 2026-12-27 read the code again and found these:

1. Coupling 1 of section 3 was half out of date. The hub copy build shipped the read: `threadSourceOf` in `web/src/api/protocol-source.ts` opens a thread of the copy of the hub in the thread view, in a production browser too (hub copy issues 06 and 15). What was left is the start of a thread (issue 02) and the run page for a host thread and for an id that nothing holds (issue 12).
2. Host threads. `GET /v1/threads?host=include` lists each run chain of the agents in code as a thread with `runner: "host"` (hub copy spec 5.14, `platform/threads/host-summaries.ts`). `chat/client/threads/host.ts` writes their snooze, seen mark, title and settle to `/api/threads…`. They go with the run page (issues 12 and 13).
3. The event triggers of automations read GitHub through the runner (`platform/automations/door.ts`, decision 0023). They do not use the relay. So the parked receive path has no user in sight (section 4, item 5).
4. The old reminders are more than a wake: a table, three routes, a CLI command and a queue task, and the Schedule screen is their only list. The cut list marks their route and their command as "stays", because `platform/http/server.ts` and `platform/cli.ts` import them. Section 3, coupling 6, says that automations replace them. The owner has not said so ([issue 14](issues/14-the-old-reminders-go.md)).
5. The hub carries no plan limits of a runner. After `/api/usage` goes, a browser or a phone with no runner has no usage to show ([issue 08](issues/08-usage-from-the-runner.md)).
6. The file store of the hub reads `config.sandbox.minFreeDiskGb`, so one sandbox key stays ([issue 16](issues/16-folders-keys-and-docs.md)).
7. 13 of the 23 browser test files of `e2e/` open the run page, and one more starts a run to test the scroller. The browser tests of the thread view live in `desktop/e2e/` ([issue 12](issues/12-the-run-page-and-host-threads-go.md)).

These couplings are not in section 3, and task 2 or the task of their part must solve them:

1. `inTransaction` and `ormOf` of `platform/db/runs.ts` also go to `db/reminders.ts`, `db/reset.ts`, `hub/mailbox.ts` and the files of automations.
2. `platform/reminders/cli.ts` takes its HTTP client from `platform/runs/service-client.ts`, and `reminders/check.ts` takes patterns from `define`.
3. The push route and `notify/web-push.ts` take a type of `notify/watchers.ts`. `machine/health.ts` takes one of `sandbox/types.ts`.
4. `platform/http/page-reads.ts` reads runs and chains to name the reads of a page.
5. In the web app, `app/skeletons.tsx` holds the skeletons of both products, and `routes/protocol-thread.tsx` takes `threadFaceKey` from `components/run/kept-face.ts`.

## 3. The couplings to solve first

A plain delete breaks each of these. They are in the order of their risk.

1. **The phone cannot start a thread, and host threads need the run page.** A production build in the browser opens a thread of the copy of the hub in the thread view (hub copy issues 06 and 15). It cannot start one: `newThreadLoader` in `web/src/router.tsx` falls back to the agent form. A host thread, and an id that nothing holds, open on the run page. The run page cannot go before the browser and the phone can start a runner thread through the hub.
2. **Hub code imports helpers from files of the agents in code.** `platform/db/access.ts`, `copy.ts` and `mailbox.ts` take `inTransaction` and `ormOf` from `platform/db/runs.ts`. The access, push and mailbox routes take body parsers from `platform/http/routes/runs.ts`. The mailbox route takes helpers from `platform/http/routes/threads.ts`, which holds both products in 1,695 lines.
3. **The service needs the registry and the executor to start.** `platform/main.ts` and `platform/http/server.ts` build both, and `tests/hub-line.test.ts` does too.
4. **The queue file imports the engine.** `platform/triggers/queue.ts` imports the tickets, the findings, the pull request states, the schedules and the executor. Automations need the queue with none of them.
5. **The receive path submits runs.** `signBody` and `verifySignature` in `platform/triggers/webhook.ts` stand alone. `deliver` and `receiveDelivery` submit runs and tickets. To park the path, the receive steps must end in one function that the caller passes ([issue 05](issues/05-receive-path-ends-in-one-function.md)).
6. **Reminders mix push and wake.** `platform/triggers/reminder.ts` holds both. The wake goes with the agents. The push path is the model for the reminders of automations, and automations replace it (automations spec 5.6).
7. **Usage counts runs.** The Usage screen and the quota bar read `/api/usage`. After the removal, the numbers come from the runner (`/v1/limits` and `/v1/providers`).
8. **Repository marks find names in runs.** `platform/db/repository-marks.ts` reads repository names from `runs` and `workspaces`. It needs the places of the thread copies in their stead.
9. **Types cross over.** `platform/http/api-types.ts` imports types of `define`, `diagram` and `profile`. `platform/config.ts` imports `define/ids` and the sandbox defaults.
10. **Attachments share one route file.** The table, the service and the `/api` routes go. The limits and the `/v1` routes of the hub stay.

## 4. What stays

1. The job queue on graphile-worker, with no task of the agents in code.
2. The time zone and slot math (`platform/triggers/slots.ts`).
3. The push channel and web push (`platform/notify/channel.ts`, `web-push.ts`).
4. The hub: the thread copy, the mailbox, sign-in and device access, the push of runner threads, the files of threads.
5. The receive path for webhooks, parked: the `relay` Worker, the queue reader (`platform/triggers/relay.ts`), the signature check and the table `webhook_deliveries`. The owner said that it stays (decision 0022, item 3). Parked means: the code and its tests stay, and the queue reader does not start while no part receives a delivery. A reader that takes each message and gives it to a function that does nothing deletes the deliveries with no trace. The event triggers of automations do not use the path: they read GitHub through the runner (decision 0023), and that decision names a second source as an open question.

## 5. The order of the work

Each line of section 5.1 is the plan of 2026-12-26, and each issue of section 5.2 is one pull request. Each one ships alone, and the service works after each.

<<<<<<< HEAD
### 5.1 The tasks

1. **Prove the cut list.** Built: `scripts/cut-list.ts`. `bun preflight` runs it with `--check`, which fails on an import from what stays to what goes that `scripts/cut-list/couplings.txt` does not list. Each later task shortens that file with `--write`.
2. **Move the shared helpers out** of the files of the agents in code (couplings 2, 9 and 10), with no change in behavior. Issues 01 and 03.
3. **Let the service start with no registry and no executor** (coupling 3). Issues 06 and 07.
4. **Give the browser and the phone a way to start a thread through the hub** (coupling 1). Issue 02.
5. **Trim the queue** to the tasks that stay (coupling 4), and park the receive path (couplings 5 and 6). Issues 04 and 05.
6. **Move usage and repository marks to runner data** (couplings 7 and 8), and the icon lookup. Issues 08, 09 and 10. After them, no code that stays reads the GitHub App (section 2.5).
7. **Remove the screens and the routes** of the agents in code, then the CLI commands and the package exports. Issues 11, 12, 13 and 14.
8. **Remove the engine.** Issues 13 and 15.
9. **Drop the tables**, after a backup and the owner's word. Issue 17.
10. **Remove the folders** of section 2.4, the environment keys that only the agents used, and the docs of the agents in code. Issue 16.

### 5.2 The waves

| Wave | Issue | What | Size | Needs | Waits for another build |
|---|---|---|---|---|---|
| 1 | 01 | The shared helpers move out | its own file | | |
| 1 | 02 | The browser and the phone start a thread through the hub | its own file | | |
| 2 | [03](issues/03-config-without-agent-types.md) | The config without the types of the agents | 60 lines | 01 | config folder |
| 2 | [04](issues/04-queue-takes-the-engine-tasks.md) | The queue takes the tasks of the engine as data | 350 | 01 | |
| 2 | [05](issues/05-receive-path-ends-in-one-function.md) | The receive path ends in one function | 500 | 01 | |
| 2 | [06](issues/06-engine-routes-in-one-list.md) | The routes of the engine come as one list | 1,500 | 01 | config folder, hidden names |
| 2 | [07](issues/07-service-starts-with-no-engine.md) | The service starts with no registry and no executor | 700 | 04, 05, 06 | config folder, hidden names |
| 2 | [08](issues/08-usage-from-the-runner.md) | Usage and the quota bar read the runner | 400 | | |
| 2 | [09](issues/09-repository-names-from-thread-copies.md) | Repository marks find their names in the thread copies | 250 | 01 | |
| 2 | [10](issues/10-icon-lookup-through-the-runner.md) | The runner reads the icon of a repository | 700 | 09 | |
| 3 | [11](issues/11-the-list-screens-go.md) | The list screens go, and old links get a page | 9,000 deleted | 02, 08 | hidden names |
| 3 | [12](issues/12-the-run-page-and-host-threads-go.md) | The run page goes, and host threads leave the list | 22,000 deleted | 02, 11 | hidden names |
| 4 | [13](issues/13-the-engine-no-longer-starts.md) | The engine no longer starts | 1,200 deleted | 03 to 12 | config folder, hidden names |
| 4 | [14](issues/14-the-old-reminders-go.md) | The old reminders go | 2,500 deleted | 13, the owner's pick | |
| 5 | [15](issues/15-delete-the-engine-files.md) | Delete the files of the engine | 67,000 deleted | 13, and 14 or its files stay out | config folder, hidden names |
| 5 | [16](issues/16-folders-keys-and-docs.md) | The folders, the keys and the docs | 3,000 deleted | 14, 15 | config folder, hidden names |
| 6 | [17](issues/17-drop-the-tables.md) | Drop the tables | 600 | 15, 16, one release on the host, the owner's word, a tested backup | |

What runs at the same time, with no conflict beyond a call site in `platform/main.ts`:

- Wave 2: 04, 05, 08 and 09 start at once. 03 starts when the "config folder" build is merged, and 06 when both other builds are. 07 follows 04, 05 and 06. 10 follows 09.
- Wave 3 can start while wave 2 runs: 11 and 12 change `web/` and `chat/client`, and wave 2 changes `platform/`, apart from 08. 12 follows 11.
- Waves 4 to 6 run one issue at a time.

The "config folder" build changes `platform/cli.ts`, `platform/registry.ts`, `platform/config.ts` and `examples/`. The "hidden names" build renames strings in `platform/`, `web/`, `relay/` and the docs. An issue that moves or deletes many lines of those places waits for the build, so no rename is lost in a move. Issues 04, 05, 09 and 10 move few lines there: they merge `origin/main` before their last preflight.

### 5.3 The rules of each issue

1. **A move changes no behavior.** Waves 1 and 2 keep each route, each task and each string. The agents in code work until issue 13.
2. **The delete rule.** A deleted test must not be the only test of a line that stays (`docs/testing.md`). The pull request gives `bun test --coverage` before and after for the files that stay, and for a deleted browser test it names the test that guards the same flow on a thread.
3. **No data changes before issue 17.** No issue before it adds a migration that drops or changes a table, a column or a row of the agents in code, and none deletes a job from the queue. A table with no reader stays.
4. **A rollback of one version works until issue 17.** The tables are as the older version left them. After issue 13, a rollback starts the engine again: it recovers each run in `running`, counts the schedule slots of the gap, and runs each job that waited. After issue 17, the way back is the backup.
5. **The cut list falls.** Each issue runs `bun scripts/cut-list.ts --write` and updates `scripts/cut-list/products.ts` for a file that it moved or made. After issue 13, `couplings.txt` is empty. Issue 16 removes the script.
6. **The GitHub App at GitHub is never deleted.** Its webhook feeds a subscriber outside tiller.
=======
1. **Prove the cut list.** A script that lists, for each file, which product imports it. It replaces the survey of section 2 with a result that a test can check. Built: `scripts/cut-list.ts`. `bun preflight` runs it with `--check`, which fails on an import from what stays to what goes that `scripts/cut-list/couplings.txt` does not list. Each later task shortens that file with `--write`.
2. **Move the shared helpers out** of the files of the agents in code (coupling 2, 9 and 10), with no change in behavior. Built: [issue 01](issues/01-shared-helpers.md), which also says which types stay coupled until their part goes. Coupling 9 is open for `platform/config.ts`.
3. **Let the service start with no registry and no executor** (coupling 3), behind the same entry point.
4. **Give the browser and the phone a source for the thread protocol through the hub** (coupling 1). This may belong to the thread screens build: check its plan first.
5. **Trim the queue** to the tasks that stay (coupling 4), and park the receive path (coupling 5).
6. **Move usage and repository marks to runner data** (couplings 7 and 8). The icon lookup moves too: the runner reads the icon file from the folder of a thread and sends it to the hub. After this task, no code that stays reads the GitHub App (section 2.5).
7. **Remove the screens and the routes** of the agents in code, then the CLI commands and the package exports.
8. **Remove the engine**: `runs`, `runtime`, `sandbox`, `tickets`, `tools`, `define`, and the rest of section 2.1.
9. **Drop the tables**, after a backup and the owner's word.
10. **Remove the folders** of section 2.4, the environment keys that only the agents used (`.env.example`, `platform/config.ts`, `docs/host.md`), and the docs of the agents in code. The keys include the five of the GitHub App: `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_OWNER_LOGIN`, `GITHUB_OWNER_NAME` and `GITHUB_OWNER_EMAIL`. `platform/github/` goes with them.
>>>>>>> origin/main

## 6. Steps for the owner

Each step is in the issue after which, or before which, it is due.

| Step | Due | Issue | Command |
|---|---|---|---|
| Pause each schedule on the Schedule screen. The service takes a pause only from a signed-in device | Before issue 11 merges: it removes that screen | [11](issues/11-the-list-screens-go.md) | None: the screen |
| Remove the subscriber for the agents from the webhook Worker that fans GitHub deliveries out, which lives outside this repository. A subscriber that fails marks each delivery as failed there. The owner allowed this step at once on 2026-12-26 | Before issue 13 merges, or today | [13](issues/13-the-engine-no-longer-starts.md) | None in this repository |
| Look for a live run, and wait for it or cancel it | Before issue 13 merges | [13](issues/13-the-engine-no-longer-starts.md) | `tiller runs list --state running`, `tiller runs cancel <id>` |
| Make each pending old reminder again on the Automations page | Before issue 14 merges | [14](issues/14-the-old-reminders-go.md) | `tiller reminders list` |
| Point the parked receive path at the queue `tiller-relay`, which the relay writes to since its rename (PR 1054), and delete the queue with the old name. Keep the `tiller-relay` Worker and its queue | At any time. It matters only when a later build reads the relay again | [05](issues/05-receive-path-ends-in-one-function.md) | `bunx wrangler queues list`, set `CLOUDFLARE_RELAY_QUEUE_ID` in the deploy vault, deploy, `bunx wrangler queues delete <name>` |
| Remove the unused keys from the deploy vault, and deploy | After issue 16 | [16](issues/16-folders-keys-and-docs.md) | The deploy command lives outside this repository |
| Keep the GitHub App at GitHub while the webhook Worker has another subscriber. Set its Contents and Pull requests permissions to read-only, and give it a name that does not say "agents" | After issue 16 | [16](issues/16-folders-keys-and-docs.md) | None: the settings of the App at GitHub |
| The word to drop the tables, then a backup of the host database and a test of its restore | Before issue 17 merges | [17](issues/17-drop-the-tables.md) | The `pg_dump` and `pg_restore` lines of `docs/host.md`, in the issue |

## 7. Out of scope

- The settings dialog (decision 0022, item 1). It is a build of its own.
- Automations ([the automations spec](../automations/spec.md)). That build does not wait for this one.
- A host runner that speaks the thread protocol (decision 0014, item 4).
- Plan limits of each runner through the hub, so the phone shows usage ([issue 08](issues/08-usage-from-the-runner.md)).
- A second source of GitHub events through the relay (decision 0023, "What is open").

## 8. Open choices for the owner

1. **The push of the old reminders.** Remove it with the wake, or keep it. The pick of the plan: remove it. After issue 11 no screen lists an old reminder, and a reminder of an automation sends the same push. No count of the pending rows on the host exists in this plan ([issue 14](issues/14-the-old-reminders-go.md)).
2. **The text of the page for an old link.** The plan shows one "This page was removed" page for each old path. No data exists on what comparable products do ([issue 11](issues/11-the-list-screens-go.md)).
3. **Usage on the phone.** After issue 08 a phone with no runner shows no usage. The pick of the plan: accept it for this build, and carry limits through the hub in a build of its own.
4. **The files and the Podman data of the old runs on the host.** The plan leaves them, and issue 17 lists them for a delete by hand.
