# The engine no longer starts

Status: built in PR PRNUM. Changed from the plan: see "Changed from the plan" at the end. The measure of the queue is in "What the queue does with a removed task".

Wave 4. Spec: [remove the agents in code](../spec.md), section 5, task 7, the service part, and task 8, the first part. After this pull request the service runs no agent in code.

## What

1. `platform/main.ts` loses the one call that builds the engine (issue 07), and `ServiceOptions.agentsDir` goes. The service starts as the service with no folder of issue 07 does.
2. `platform/http/server.ts` loses the `engine` field (issue 06). Each route of the agents in code then answers 404: `/api/agents…`, `/api/runs…`, `/api/threads…`, `/api/approvals…`, `/api/attachments…`, `/api/credentials…`, `/api/findings…`, `/api/handoffs`, `/api/outcomes`, `/api/repositories…` without the mark routes, `/api/schedule…`, `/api/ticket-…`, `/api/usage` and `/hooks/:agent`.
3. The hub side of the host threads goes: the `host` argument of `threadRoutes`, `platform/hub/host-threads.ts` and the parts of `platform/http/routes/threads.ts` that read `host` (issue 01 names them), and `HOST_THREADS_QUERY` and `wantsHostThreads` leave `chat/protocol/thread.ts`. A reader that still sends `host=include` gets the copies.
4. `GET /api/repository-marks` loses the field of the run profile state. `GET /api/machine` gives no count of runs and no sandbox part, and the web app shows neither (`web/src/routes/machines.tsx`, `machine.tsx`, `web/src/api/machine-view.ts`). The route `/api/push/watching` goes, with the "run pages in view" set.
5. `platform/triggers/queue.ts` takes no engine option (issue 04). The old reminder task takes no wake (issue 05).
6. The relay puller does not start: no receiver exists (issue 05). When the relay keys are set, the service logs one line at its start: "The relay settings are set, and no part reads the relay yet." `relayOff` is the state of the Relay card.
7. `platform/cli.ts` loses the commands `check`, `store`, `runs`, `tickets`, `model-picks`, `blocked` and `sandbox`. `start`, `migrate`, `reset`, `pair`, `devices` and `reminders` stay. Read the file on main first: the "config folder" build changed it.
8. `package.json` loses the exports `./define`, `./tools`, `./mail`, `./testing` and `./diagram`, and the scripts that only they need. `scripts/pack-check.ts` checks the package that is left.
9. `scripts/fake-service.ts` starts no engine and no fake runner of runs. It keeps what the tests of the hub and the browser tests need.
10. `platform/http/guards.ts` loses the runs token and the ticket token only if no route that stays takes them. The route of the old reminders takes the runs token, so they stay until issue 14.
11. `scripts/cut-list/couplings.txt` is empty after this issue.

It deletes no file of the engine: that is issue 15. So the diff shows only the cut.

## Why

One small pull request stops the agents in code. Each later pull request then deletes files that nothing imports, and a mistake there fails the typecheck and never the service.

## Files

`platform/main.ts`, `platform/http/server.ts`, `platform/http/routes/threads.ts`, `events.ts`, `repository-marks.ts`, `push.ts`, `platform/http/page-reads.ts`, `platform/machine/health.ts`, `platform/db/machine.ts`, `platform/triggers/queue.ts`, `reminder.ts`, `platform/cli.ts`, `package.json`, `scripts/pack-check.ts`, `scripts/fake-service.ts`, `e2e/support/service.ts`, `chat/protocol/thread.ts`, the three web files of item 4, the tests of these files, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `scripts/cut-list/couplings.txt` holds no pair, and `bun scripts/cut-list.ts --check` passes.
- A real run of a throwaway service in a temp folder, with no agents folder and a database that holds runs, tickets and one run in `running`: it starts, logs no error, recovers no run, and serves a thread of a fake runner on the line. `GET /api/runs` answers 404.
- A job of a removed task (a schedule slot, a finding, a propose, a dispatcher tick) that waits in the queue does not stop the queue: an automation that is due still fires. Prove it with the test below, because the behavior of graphile-worker with a task that it does not know is not measured yet.
- `tiller runs` prints the usage text and exits with a code that is not 0.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a job of an agent in code that still waits in the queue stops every automation": a queue with one job of the task name of a schedule slot and one automation that is due. The automation fires.
2. "a run that was live at the update starts again on a service with no agents": a database with a run in `running`. The start writes nothing to `runs`.

To delete: the tests of the routes and commands that go, only where the test file tests the cut itself (`platform/main.test.ts` cases of the recovery, the tests of `scripts/fake-service.test.ts` that start a run). The tests of the engine files go with their files in issue 15. The rule of spec section 5.3 applies.

## Size

About 1,200 lines deleted and 150 added.

## Dependencies

- Issues 03 to 12: the service starts with no engine (07), nothing that stays reads engine data (08, 09, 10), and no screen reads an engine route (11, 12).
- The "config folder" and "hidden names" builds are merged.
- Nothing runs at the same time: it changes the entry files of the service.

## Steps for the owner, before the deploy of 0.1.0-pre.39

A merge deploys nothing. Each step is due before the deploy of the first release that holds this change.

1. Remove the subscriber of tiller from the webhook Worker that fans GitHub deliveries out (spec section 6). It lives outside this repository, so this repository has no command for it. From this version on no route takes a delivery, and a subscriber that fails marks each delivery as failed there. The owner allowed this step on 2026-12-26, so it can happen today. The GitHub App stays.
2. Look for a live run, on the host, with the installed version: `tiller runs list --state running`. Wait for it or cancel it: `tiller runs cancel <id>`. A run that is live at the update stays in `running` in the database, and nothing resumes it. `tiller reset` then refuses to delete the run history.
3. Take `tiller check` and `tiller sandbox ensure` out of the deploy tooling, and a probe of `GET /api/agents` with them. Both commands print the usage text and exit with 1 from this version on, so a deploy that runs them stops. A probe can read `GET /v1/info`, which needs no credential. `docs/host.md` still names both commands until issue 16.

## Rollback

It changes no table and no row. A service that goes back one version starts the engine again: it recovers each run that is in `running`, backfills the schedule slots of the gap as missed or late, and runs each job that waited in the queue. So pause the schedules first (issue 11), or expect runs after a rollback.

Measured: the waiting jobs ran at once when the tasks came back, and the cron line backfilled each slot inside its window. The service of this version goes on with the heartbeat, so a rollback stores no missed entry for the slots of the time between (read in the code, not measured).

## What the queue does with a removed task

Measured on 2026-12-27 with graphile-worker 0.18.0 and Postgres 17, on a real queue of `startTriggers`. The database held one waiting job of each task of the agents in code (`schedule`, `finding`, `tickets:propose`, `tickets:dispatch`, `outcomes:pull-states`), one of them locked by a dead worker, two rows in the table of the cron lines, and one automation that was due.

| Question | Result |
|---|---|
| Does the queue start? | Yes. It logs no warning and no error |
| Does an automation still fire? | Yes, 32ms after the start |
| What happens to the waiting jobs? | Nothing in 130s: 0 attempts, no error, no lock. The worker asks only for the jobs of the tasks that it has. The start still frees the lock of the dead worker |
| What happens to the cron rows? | Nothing. A row of a line that is not in the crontab adds no job, over 2 minute marks |
| What happens after a rollback? | Each of the 5 jobs ran in the first 5s, and the schedule line backfilled its 2 slots |

So no job and no cron row needs a delete. Issue 17 can delete them with the tables.

## Changed from the plan

- The queue also loses the hook before the first slot, the missed entries and the wait for its cron, because only the engine used them. It keeps the heartbeat: `tiller reset --all` reads it.
- The `wake` of the old reminders stays as an option in `platform/triggers/reminder.ts` and in the reminder route, and no caller passes it. Issue 14 deletes both files.
- `tiller test` and `tiller types`, which the "config folder" build added after this plan, go too, with `platform/agent-imports.ts`. `tiller dev` stays: it serves the app on a throwaway database.
- `tiller start` ignores an agents folder and `TILLER_AGENTS`. When one is there, it logs one line that says that this version runs no agents in code.
- Two files of the engine go here and not in issue 15: `platform/hub/host-threads.ts`, whose types moved to `platform/threads/host-summaries.ts`, and `platform/notify/watchers.ts`, the "run pages in view" set of item 4.
- The answer of an agent loses its `diagram`, which nothing read. So `couplings.txt` holds no pair, and issue 15 has no import to solve.
- `scripts/cut-list/products.ts` names the parked receive path as a part that stays. Without it, the cut list marked `relay.ts` and `webhook.ts` as "goes", and issue 15 would have deleted them.
- `machine_samples` keeps its columns `live_runs` and `queued_runs`, and each new sample stores 0. Issue 17 can drop the two columns.
- The routes of the engine files still have tests until issue 15: `engineRoutes` gives a list of routes, and each test passes it as extra routes of the server.
- The imports of the fixture agents go to `@/platform/define`, because the package has no door for them. The two projects of `examples/` work only with an older version until issue 16 deletes them.
- The size: about 6,500 lines deleted and 900 added. More tests than planned went, because they tested the link between the engine and the queue.
