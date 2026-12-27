# The routes of the engine come as one list

Status: built in PR NNNN.

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 3, the half of `platform/http/server.ts`.

## What

1. `ServerDeps` of `platform/http/server.ts` splits in two. The base holds what the hub, the automations and the push need: `db`, `line`, `hubFiles`, `channel`, `version`, `relay`, `log`, `markLookup`, `copyStreams`. A new optional field, `engine`, holds the rest: a list of routes, the reads of a page of the agents in code, and what the mixed routes below need.
2. A new file of the agents in code, `platform/http/engine-routes.ts`, builds that field. It holds the code that leaves `defaultRoutes`: the routes of agents, the model pick, runs, the thread feed (`/api/threads…`), controls, the uploads of `/api/attachments`, skills, hooks, the schedule, findings, outcomes, repositories, tickets, credentials and usage, with `createRunExtras`, `createPullStates`, the two `remember` reads of Podman and `createLiveBuffer`.
3. The mixed route files lose their engine half:
   - `platform/http/routes/threads.ts` holds only the `/v1/threads…` routes of the copy since issue 01, and takes the host threads as `host` (`hostThreads` of `routes/run-threads.ts`, the types in `platform/hub/host-threads.ts`). `host` becomes optional. With none, `GET /v1/threads?host=include` and its stream give the copies only, and no `profiles` field.
   - `platform/http/routes/events.ts` keeps `/api/events` with the frames of what stays: the changes of automations and of repository marks, and the keepalive. The run frames, the ticket frames, the thread and profile frames, the credentials frame and `/api/runs/:id/events` move to a file of the agents in code, which adds its sources to the stream through an option.
   - `platform/http/page-reads.ts` keeps the reads of the pages that stay. The reads of the agent, run and ticket pages come from the engine field.
   - `platform/http/routes/reminders.ts` takes the registry through an option.
   - `platform/http/routes/repository-marks.ts` takes the run profile states through an option.
   - `platform/http/routes/push.ts` and `platform/notify/web-push.ts` take the "run pages in view" set through a type that lives in a file that stays.
   - `platform/machine/health.ts` takes the type of the storage read from a file that stays. `/api/machine` gives the counts of runs and the sandbox part only when the engine passes them. With none it gives 0 for each count of runs and no sandbox part.
4. `startServer` works with no `engine` field: it serves the hub, the automations, the push routes, the old reminders, `/api/machine`, `/api/events`, `/api/repository-marks` and the web build.
5. `platform/main.ts` builds the field and passes it. `scripts/fake-service.ts` does the same.

## Why

The service cannot start without the registry and the executor, because the server builds each route of the agents in code from them. After this issue, the server needs neither. The files that stay then hold no line of the engine, so the delete of issue 13 changes one field and one file.

## Files

`platform/http/server.ts`, `platform/http/engine-routes.ts` (new), `platform/http/routes/threads.ts`, `platform/http/routes/events.ts` and a new file for its engine half, `platform/http/page-reads.ts`, `platform/http/routes/reminders.ts`, `repository-marks.ts`, `push.ts`, `platform/notify/web-push.ts`, `platform/machine/health.ts`, `platform/main.ts`, `scripts/fake-service.ts`, the tests that call `startServer` or `defaultRoutes`, `scripts/cut-list/products.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `couplings.txt` has no line for `platform/http/` and none for `platform/machine/health.ts` and `platform/notify/web-push.ts`. Run `bun scripts/cut-list.ts --couplings` for the pairs of the day: after issue 01 the list holds 181 pairs in 29 files.
- Each route of today answers as today with the engine field: no test changes an assert.
- `startServer` with no engine field answers `GET /v1/info`, `GET /v1/threads`, `GET /v1/automations` and `GET /api/machine` with 200, and `GET /api/runs` with 404.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. New: "the hub does not start without the agents", an integration test that calls `startServer` with no engine field and reads the four routes of the acceptance check.
2. New: "the thread list of the phone fails when the host has no agents", on `GET /v1/threads?host=include` with no host feed: it gives the copies and status 200.

None is deleted. Each test of a moved route moves with its route.

## Size

About 1,000 lines, most of them moved.

## Dependencies

- Issue 01.
- The "hidden names" and "config folder" builds are merged: this issue moves lines that hold their strings.
- It can run at the same time as issues 04 and 05, which change other files. Each of the three changes a call site in `platform/main.ts`.

## What changed from the plan

1. With no engine, `/api/events` opens with a snapshot of no runs. The app waits for the first snapshot before it shows its lists, and it reads the automations again at each later one.
2. `couplings.txt` keeps one line for `platform/http/`: `api-types.ts` takes `DiagramModel` for the answer of an agent. It is a type only, and issue 15 removes it with that answer. The type of the image state of a run profile moved into `api-types.ts`, because its route stays.
3. The reads of the pages of the agents in code have their own file, `platform/http/engine-page-reads.ts`. The engine half of the event streams is `platform/http/routes/run-events.ts`.
4. The engine passes the read of the run counts (`readRunCounts` of `platform/db/machine.ts`) to `/api/machine`. The sampler of the machine screen takes the same option, and `platform/main.ts` passes it there too. Without it, each sample would store 0 runs.
5. The stream of one run is a route of the engine, so its keepalive time is an option of `engineRoutes`. Only a test sets it.
6. A mark change that comes before the first snapshot of a live stream now goes out after a run profile change, not before it. Each of the two only makes the app read again.
