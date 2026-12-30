# The door

Status: built in PR 1089. Changed from the plan:

- The settle runs once for the claims of one report, not after each claim. With one settle for each claim, the first event of a night starts a run and the others wait for the next one.
- The settle is `settleEventsIn` in `platform/automations/settle.ts`. It gets the transaction, the id of the automation and the time, and gives back the work for after the commit (a push, a wake of the hub). Today it does nothing, so each event stays `waits`.
- An event that is older than the automation starts nothing. The first read of the runner does not cover an automation that joins a repository that the runner reads already. A resume has no such guard: the service does not store its time.
- With `mine`, what the owner opened counts also where the owner has no write access.
- `writer` is now a required field of a `label.added` event, and the door drops one with `writer` false (an issue form adds its labels in the name of a stranger).
- The states are in two tables, `runner_github` and `runner_github_repositories`. A report that comes late changes no newer state. No route shows the states yet.
- A push-only reminder has no runner, so no runner reads GitHub for it, and its event trigger starts nothing. This is open.

Wave 2. Spec: [event triggers](../spec.md), sections 5.4, 5.7 and 5.10.

## What

1. A new table, `automation_events`, written with Drizzle in `platform/db/`: the automation, the event key, the event as json, its time, the time of the report, the source, the run that got it, and a state (`waits`, `sent`, `missed`, `skipped`). The pair of the automation and the key is unique.
2. One function, the door, in `platform/automations/`. It takes a source, a runner and a list of events. For each active automation of that runner whose trigger names the event and the repository, it applies the filter of spec section 5.1 and claims the pair. A pair that exists changes nothing.
3. The filter: `from` (the default is `writers`), `mine` (the default is false), `label` in lower case, `branch` and `pullRequests`. A `check.failed` of a pull request from a fork counts only with `from: "anyone"`.
4. `POST /v1/automations/events` in `platform/http/routes/automations.ts`. Only a runner credential opens it. A device credential gets 403. It checks the body against the schema of the report in the protocol folder, and takes at most 100 events.
5. The answer names each key that the door read, also one that no automation wanted.
6. The door calls the settle of the next task after each claim. Until that task is built, the settle is one function that a test replaces.
7. The states of spec section 5.11 that a report carries are stored for each runner and repository, with the time of the last read.

## Why

The claim is the one guard that holds when the runner loses its store, and when a second source reports the same event later. The filter in one place keeps the rule of who can start a run out of each runner.

## Acceptance check

- The bug tests below pass.
- A report of a runner for an automation of another runner changes nothing and answers 200 with the key.
- `bun preflight` passes.

## Tests

1. "the same pull request starts two runs"
2. "a runner that lost its store starts each old pull request again"
3. "a stranger's pull request on a public repository starts a run"
4. "an automation that opens a pull request starts itself"

## Dependencies

The trigger shape.
