# The API

Status: built in PR 1047. Changed from the plan:

- A runner credential reaches only the automations of its own runner, and it cannot change the settings (spec section 5.14).
- The default mode of the owner is a setting of the service, by provider, because the service had no copy of it. The ranks of the modes moved from the runner to `chat/protocol/modes.ts`.
- The settings also hold the result place and the quiet runs of a new automation. Migration 0091 adds their table, `automation_settings`.
- A PATCH of an automation checks its mode also when the mode stays. A resume and a restore do not check it. The start of a run must call `checkAutomationMode` of `platform/automations/modes.ts`.
- The routes and the fire task send the frame of the event stream, not the store. Each later writer, such as the run tracker, calls `publishAutomationChange` of `platform/automations/changes.ts` after its commit.
- `POST /v1/automations/:id/run` answers with the automation as soon as the job is in the queue. The history row comes with the fire, and its own frame follows.
- The preload list names the reads of the page and of the detail view. The settings section adds its own read when it is built.

Wave 1. Spec: [automations](../spec.md), sections 5.9, 5.10 and 5.14.

## What

1. The routes of spec section 5.14 in `platform/http/routes/automations.ts`. A device credential or a runner credential opens each.
2. `POST` and `PATCH` check the trigger, the limits, the twin rule of spec section 5.12 and the mode rule of spec section 5.9. A refusal answers 400 with a code and a sentence for the owner.
3. The settings of spec section 5.10 (`GET` and `PATCH /v1/automations/settings`), stored in the service.
4. A change of the list reaches open apps through the event stream of today, so the page updates with no reload.
5. Add the cold-load reads of the page to the preload list (`platform/http/page-reads.ts`).

## Why

The page, the form and the thread tools all write through one checked door.

## Acceptance check

- The bug tests below pass.
- `bun preflight` passes.

## Tests

1. "an automation runs in a wider mode than the owner's default"
2. "a deleted automation still fires"
3. "a restore brings back an automation with no job"
4. "a device without a credential reads the automations"

## Dependencies

The automation store.
