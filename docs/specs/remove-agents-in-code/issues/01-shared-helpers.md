# 01: Move the shared helpers out

Status: built in PR 1122. Changed from the plan: see "What changed from the plan".
Task 2 of [the spec](../spec.md), section 5. It solves couplings 2 and 10 of section 3, and a part of coupling 9.

## Goal

The code that stays takes no helper from a file of the agents in code, so those files can go later without a break. No behavior changes.

## What moved

| From | To | What |
|---|---|---|
| `platform/db/runs.ts` | `platform/db/transaction.ts` | `inTransaction`, `inSnapshot`, `inSavepoint`, `ormOf` |
| `platform/http/routes/runs.ts`, `routes/repositories.ts` | `platform/http/request.ts` | The body readers, `parseBody`, `positiveInteger`, `uuidPattern`, `repositoryParam` |
| `platform/http/routes/threads.ts` | `platform/http/routes/run-threads.ts` | The `/api/threads` routes. `threads.ts` keeps the `/v1/threads` routes of the hub |
| `platform/http/routes/attachments.ts` | `platform/http/routes/run-attachments.ts` | The `/api/attachments` routes. `attachments.ts` keeps the `/v1/attachments` routes |
| `platform/threads/host-summaries.ts` | `platform/hub/host-threads.ts` | The types of the host threads in the list of the hub |
| `platform/runs/service-client.ts` | `platform/service-client.ts` | The HTTP client of the CLI. The rest is now `platform/runs/run-client.ts` |
| `platform/define/triggers.ts`, `define/run-model.ts` | `platform/repo/name.ts`, `platform/effort.ts` | `repositoryPattern`, `efforts` and `Effort`. The package export `./define` still has each name |

Each caller imports from the new place. No old place exports the name again, apart from the package export.

## The host threads in the list of the hub

`threadRoutes` takes them as `host`. `defaultRoutes` of `platform/http/server.ts` makes them with `hostThreads` of `routes/run-threads.ts`. To drop them, remove that argument, `platform/hub/host-threads.ts` and the parts of `threads.ts` that read `host`.

## What stays coupled, and why

Each of these types belongs to the agents in code. It goes with the part that uses it, so a move would only hide the coupling.

1. `RunWatchers` of `notify/watchers.ts`, in the push route and `notify/web-push.ts`: the run pages in view.
2. `SandboxStorage` of `sandbox/types.ts`, in `machine/health.ts`: the disk space of the run containers.
3. `Agent` and `reminderTriggerOf` of `define`, in `reminders/check.ts`: the check of a wake, which starts a run.
4. `DiagramModel` and `ProfileImageState` in `http/api-types.ts`: answers of routes that go.

## What changed from the plan

1. `platform/http/server.ts` changed by more than import paths. The split gives it two route calls in place of one, and it passes the host threads in.
2. Two pairs are new in the coupling list: `http/server.ts` to `routes/run-threads.ts` and to `routes/run-attachments.ts`. Each one was there before, inside a file that held both products.
3. `repositoryParam` moved too. The repository marks route took it from `routes/repositories.ts`.

## Check

- `bun scripts/cut-list.ts`: 224 couplings in 49 files before, 181 in 29 files after.
- `bun preflight` passes. No test is new, because no behavior changes. `service-client.test.ts` moved with its code.
