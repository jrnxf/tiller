# The engine no longer starts

Status: open.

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

## Steps for the owner, before the merge

1. Remove the subscriber of tiller from the webhook Worker that fans GitHub deliveries out (spec section 6, step 2). It lives outside this repository, so this repository has no command for it. After this pull request no route takes a delivery, and a subscriber that fails marks each delivery as failed there. The owner allowed this step on 2026-12-26, so it can happen today.
2. Look for a live run, on the host: `tiller runs list --state running`. Wait for it or cancel it: `tiller runs cancel <id>`. A run that is live at the update stays in `running` in the database, and nothing resumes it.

## Rollback

It changes no table and no row. A service that goes back one version starts the engine again: it recovers each run that is in `running`, backfills the schedule slots of the gap as missed or late, and runs each job that waited in the queue. So pause the schedules first (issue 11), or expect runs after a rollback.
