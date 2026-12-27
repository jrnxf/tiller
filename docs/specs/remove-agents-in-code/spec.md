# Spec: remove the agents in code

Status: a draft. It holds the decision, the survey and the order of the work. Task 1 of section 5 is built: `bun scripts/cut-list.ts` proves the cut list from the import graph, and section 2 holds its result. Task 2 is built too ([issue 01](issues/01-shared-helpers.md)), so the files and the counts of section 2 are those from before it.
Date: 2026-12-26.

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
| Stay | `automations`, `automation_runs`, `automation_settings`, `access_credentials`, `access_pairings`, `hub_identity`, `hub_runners`, `thread_copies`, `thread_copy_purged`, `thread_entries`, `mailbox_commands`, `thread_seen`, `thread_files`, `hub_files`, `thread_push_claims`, `push_subscriptions`, `service_heartbeat`, `webhook_deliveries`, `repository_marks`, `machine_samples` |
| Stay, with a trim | `reminders` (it has run id columns, and its queries join `runs`) |
| Go | `runs`, `run_events`, `run_steps`, `session_entries`, `agent_run_counters`, `approvals`, `approval_changes`, `missed_slots`, `schedule_controls`, `schedule_skips`, `schedule_slots`, `workspaces`, `repository_networks`, `profiles`, `repository_profiles`, `profile_heads`, `thread_views`, `threads`, `title_calls`, `pull_request_states`, each ticket table, `model_picks`, `model_requests`, `budget_overrides`, `agent_store`, `tool_calls`, `github_writes`, `attachments`, `credential_pauses`, each finding table, `blocked_attempts` |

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

These couplings are not in section 3, and task 2 or the task of their part must solve them:

1. `inTransaction` and `ormOf` of `platform/db/runs.ts` also go to `db/reminders.ts`, `db/reset.ts`, `hub/mailbox.ts` and the files of automations.
2. `platform/reminders/cli.ts` takes its HTTP client from `platform/runs/service-client.ts`, and `reminders/check.ts` takes patterns from `define`.
3. The push route and `notify/web-push.ts` take a type of `notify/watchers.ts`. `machine/health.ts` takes one of `sandbox/types.ts`.
4. `platform/http/page-reads.ts` reads runs and chains to name the reads of a page.
5. In the web app, `app/skeletons.tsx` holds the skeletons of both products, and `routes/protocol-thread.tsx` takes `threadFaceKey` from `components/run/kept-face.ts`.

## 3. The couplings to solve first

A plain delete breaks each of these. They are in the order of their risk.

1. **The phone has no thread page of its own.** A production build in the browser has no source for the thread protocol (`web/src/api/protocol-source.ts`), so each thread opens on the run page. The list of the browser also reads `/api/threads`. The run page cannot go before the browser and the phone can open a runner thread through the hub.
2. **Hub code imports helpers from files of the agents in code.** `platform/db/access.ts`, `copy.ts` and `mailbox.ts` take `inTransaction` and `ormOf` from `platform/db/runs.ts`. The access, push and mailbox routes take body parsers from `platform/http/routes/runs.ts`. The mailbox route takes helpers from `platform/http/routes/threads.ts`, which holds both products in 1,695 lines.
3. **The service needs the registry and the executor to start.** `platform/main.ts` and `platform/http/server.ts` build both, and `tests/hub-line.test.ts` does too.
4. **The queue file imports the engine.** `platform/triggers/queue.ts` imports the tickets, the findings, the pull request states, the schedules and the executor. Automations need the queue with none of them.
5. **The receive path submits runs.** `signBody` and `verifySignature` in `platform/triggers/webhook.ts` stand alone. `deliver` and `receiveDelivery` submit runs and tickets. To park the path, the receive steps must end in one function that does nothing yet.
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
5. The receive path for webhooks, parked: the `relay` Worker, the queue reader (`platform/triggers/relay.ts`) and the signature check. The event triggers of automations use it later (decision 0022, item 3).

## 5. The order of the work

Each line is one or more pull requests. Each one ships alone, and the service works after each.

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

## 6. Steps for the owner

1. Before task 9: a backup of the host database, and the word to drop the tables.
2. After task 5: remove the subscriber for the agents from the webhook Worker that fans GitHub deliveries out, which lives outside this repository. A subscriber that fails marks each delivery as failed there. The owner allowed this step at once on 2026-12-26 (section 2.5), so it does not wait for task 5.
3. After task 10: remove the unused keys from the deploy vault, and deploy.
4. After task 10: keep the GitHub App at GitHub while the webhook Worker has another subscriber. Set its Contents and Pull requests permissions to read-only, and give it a name that does not say "agents".
5. At any time: pause each schedule on the Schedule screen. The service takes a pause only from a signed-in device.
6. At any time: point the parked receive path at the queue `tiller-relay`, which the relay writes to since its rename (PR 1054). Set `CLOUDFLARE_RELAY_QUEUE_ID` in the deploy vault to its ID, from `bunx wrangler queues list`, and deploy. Then delete the queue with the old relay name, which the same list shows, with `bunx wrangler queues delete <name>`. Keep the `tiller-relay` Worker and its queue: section 4 parks them for the event triggers of automations.

## 7. Out of scope

- The settings dialog (decision 0022, item 1). It is a build of its own.
- Automations ([the automations spec](../automations/spec.md)). That build does not wait for this one.
- A host runner that speaks the thread protocol (decision 0014, item 4).
