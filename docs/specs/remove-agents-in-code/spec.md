# Spec: remove the agents in code

Status: a draft. It holds the decision, the survey and the order of the work. It has no issue files yet: the survey read imports and ran nothing, so the first task of this build is to prove the cut list.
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

From a survey of imports on 2026-12-26, on `main` at `d2afbb5ec`. Each number counts TypeScript without test files. Check each line again before a delete.

### 2.1 The service (`platform/`, 90,812 lines)

| Group | Lines | Parts |
|---|---|---|
| Only the agents in code | About 66,600 | `runs`, `runtime`, `sandbox`, `tickets`, `tools`, `define`, `budget`, `controls`, `blocked`, `diagram`, `findings`, `mail`, `testing`, `model-pick`, `model-proxy`, `profile`, `threads` (the titles of run threads), `registry.ts`, `remember.ts`, `duration.ts`, most of `db` and of `http/routes` |
| Only threads and the hub | About 6,100 | `access`, `hub`, and in `db`: `copy`, `copy-reads`, `hub-files`, `hub-line`, `mailbox` |
| Shared, and in need of a trim | About 18,100 | `main.ts`, `config.ts`, `cli.ts`, `db` (pool, migrate, schema, listen, push, reminders, triggers), `http` (server, router, guards, page reads), `notify`, `triggers`, `reminders`, `github`, `repo`, `machine`, `attachments` |

### 2.2 The tables

| Group | Tables |
|---|---|
| Stay | `access_credentials`, `access_pairings`, `hub_identity`, `hub_runners`, `thread_copies`, `thread_copy_purged`, `thread_entries`, `mailbox_commands`, `thread_seen`, `thread_files`, `hub_files`, `thread_push_claims`, `push_subscriptions`, `service_heartbeat`, `webhook_deliveries`, `repository_marks`, `machine_samples` |
| Stay, with a trim | `reminders` (it has run id columns, and its queries join `runs`) |
| Go | `runs`, `run_events`, `run_steps`, `session_entries`, `agent_run_counters`, `approvals`, `approval_changes`, `missed_slots`, `schedule_controls`, `schedule_skips`, `schedule_slots`, `workspaces`, `repository_networks`, `profiles`, `repository_profiles`, `profile_heads`, `thread_views`, `threads`, `title_calls`, `pull_request_states`, each ticket table, `model_picks`, `model_requests`, `budget_overrides`, `agent_store`, `tool_calls`, `github_writes`, `attachments`, `credential_pauses`, each finding table, `blocked_attempts` |

A drop of a table deletes the owner's data on the host: runs, tickets and stores. It is a production database write, so it needs the owner's word, in its own task, after a backup.

### 2.3 The web app

- Only the agents in code, about 17,600 lines: the routes `agents`, `agent`, `run`, `runs`, `tickets`, `known-issues`, `schedule`, `approval`, `new-thread` and `repository-profile`, and the parts under `components/run`, the agent parts, the store editor, the start dialog, the handoff dialog, the credential banner and the phone approval.
- About 8,000 more lines are parts of the agents in code that shared files still import: the runs feed, the ticket graph, the tickets card, the known issues part and others.
- Shared files that lose a branch: `router.tsx` (each of `/` and `/threads/$id` has a run branch), `shell.tsx`, `nav.ts`, the palette, `phone-home.tsx`, `settings.tsx`, `repositories.tsx`.

### 2.4 Outside the service

| Folder | Group |
|---|---|
| `examples`, `sandbox`, `schemas`, `skills` | Only the agents in code |
| `relay` | Stays, parked |
| `e2e`, `tests`, `scripts` | Mixed. Each file needs a look |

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

## 3. The couplings to solve first

A plain delete breaks each of these. They are in the order of their risk.

1. **The phone has no thread page of its own.** A production build in the browser has no source for the thread protocol (`web/src/api/protocol-source.ts`), so each thread opens on the run page. The list of the browser also reads `/api/threads`. The run page cannot go before the browser and the phone can open a runner thread through the hub.
2. **Hub code imports helpers from files of the agents in code.** `platform/db/access.ts`, `copy.ts` and `mailbox.ts` take `inTransaction` and `ormOf` from `platform/db/runs.ts`. The access, push and mailbox routes take body parsers from `platform/http/routes/runs.ts`. The mailbox route takes helpers from `platform/http/routes/threads.ts`, which holds both products in 1,462 lines.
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

1. **Prove the cut list.** A script that lists, for each file, which product imports it. It replaces the survey of section 2 with a result that a test can check.
2. **Move the shared helpers out** of the files of the agents in code (coupling 2, 9 and 10), with no change in behavior.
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
