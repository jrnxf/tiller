# The service starts with no registry and no executor

Status: built in PR 0000.

Changed from the plan:

- The engine has no single `stop()`. The parts that stay stop between the parts of the engine (the server stops after the live runs and before the sweepers), so one call changes the order. `EngineStops` in `platform/engine.ts` has one function for each part, and `serviceOf` calls each at its old place. For the same reason the engine has `queueStarted()` and `serverStarted()`, and `server` is a function.
- `queueStarted()` returns the ids of the recovered runs.
- The engine gets a function that opens the push channel, because the channel skips the run pages in view, and that set is a part of the engine.
- The engine gives its GitHub client to the mark lookup. A service with no engine has no lookup until issue 10 is merged.
- The one change of the order: the database pool object exists before the agent files load. It opens no connection until the first query, and a start that fails there closes it.
- With no engine, the relay puller does not start, and the log says so when the relay keys are set (spec section 4, item 5). Issue 13 has this as its item 6.
- `scripts/fake-service.ts` takes `agents: false`. The tests of the hub, the automations and the sign-in do not use that file: they start the server of `platform/http/server.ts`, so they lost the `engine` field.
- `platform/repo/marks.ts -> platform/github/app.ts` stays in `couplings.txt` until issue 10, and `platform/http/api-types.ts -> platform/diagram/types.ts` (the type `DiagramModel`) until issue 15.

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 3, the half of `platform/main.ts`, and section 5, task 3.

## What

1. A new file of the agents in code, `platform/engine.ts`, holds each part of `startService` that only the agents in code use: the registry, the sandbox, the egress, the model proxy, the GitHub client, the mirrors, the run profiles, the attachments, the skills, the model picker, the titler, the credential health, the executor, the notifier, the ticket parts, the recovery, the two sweepers, the listener of ticket changes and the receiver of issue 05. It returns one value, the engine:
   - the queue option of issue 04 and `beforeSlots`,
   - the server field of issue 06,
   - the receiver of the receive path,
   - the ids of the recovered runs,
   - `stop()`, which does what `serviceOf` does today for these parts, in the same order.
2. `startService` keeps the config, the migrations, the database, the queue, the line of the runners, the server, the push channel, the thread push, the run tracker of automations, the machine sampler, the mark lookup, the files of the hub with their sweep, the watch of removed credentials and the relay puller. It builds the engine through one call, and it works with none.
3. `ServiceOptions.agentsDir` becomes optional. With a folder, the service starts the engine as today. With none, it starts no engine. `platform/cli.ts` still passes the folder, so `tiller start` does not change.
4. `scripts/fake-service.ts` takes the same switch. The tests of what stays start it with no engine: `tests/hub-line.test.ts`, `tests/automation-tools.test.ts`, and each test of `platform/hub/`, `platform/automations/` and `platform/access/` that starts a service.
5. The order of the start and of the stop does not change for a service with the engine. Write both orders as comments at the top of `platform/main.ts`.

## Why

After this issue, a delete of the engine is the delete of one call. The tests of the hub, the automations and the sign-in then prove at each commit that these parts need no agent.

## Files

`platform/main.ts`, `platform/engine.ts` (new), `scripts/fake-service.ts`, `platform/main.test.ts` and the tests of the stop (`tests/support/stop-service.ts`), `tests/hub-line.test.ts`, `tests/automation-tools.test.ts`, `scripts/cut-list/products.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `couplings.txt` holds one pair for `platform/main.ts` (the engine file), the 12 pairs of `platform/cli.ts`, and the pairs of the web app. It holds two other pairs of `platform/`: `repo/marks.ts` with the GitHub App until issue 10, and `http/api-types.ts` with the type `DiagramModel` until issue 15.
- A real run on a throwaway service with a temp folder: with the folder of `tests/fixtures/agents`, a manual run of `echo` ends as `done`, and a stop and a start recover a live run. With no folder, the service starts, a fake runner connects on the line, and a thread of the copy shows in `GET /v1/threads`.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. New: "tiller does not start on a machine with no agents folder". It calls `startService` with no folder and reads `GET /v1/info`.
2. New: "a stop of a service with no agents hangs". It stops that service and asserts that the stop resolves and the database pool is closed.

3. New, in the same test as 1: "a service with no agents takes the messages of the relay from the queue, and they are lost".

None is deleted. The test of the daily limit of automations now runs with no agents folder.

## Size

About 700 lines, most of them moved out of `platform/main.ts` (756 lines today).

## Dependencies

- Issues 04, 05 and 06.
- The "hidden names" and "config folder" builds are merged.
