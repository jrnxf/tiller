# The automation store

Status: built in PR 1023. Changed from the plan: the queue call carries no disable comment, because `tiller/no-raw-sql` looks only at `.query()` and an unused comment fails lint. `cronstrue` writes the time window by itself. The limit check reads the due times of the 7 days before and after the next one, and it covers the count of active automations too.

Wave 1. Spec: [automations](../spec.md), sections 5.1, 5.2, 5.3 and 5.10.

## What

1. A migration with the `automations` table and the `automation_runs` table of spec sections 5.1 and 5.11, with their CHECK constraints. Take a number above every migration on `main`.
2. The Drizzle tables in `platform/db/schema.ts`, and query functions in `platform/db/automations.ts`: make, change, pause, resume, delete, restore, get, list.
3. The trigger type of spec section 5.2 as a zod schema in `chat/protocol/automation.ts`, so the service, the runner and the web app share it. Check the zone with the check of `schedule()` of today.
4. The next due time of a trigger, from `slotsInRange` and `matchSlot` of `platform/triggers/slots.ts`. A "once" rule gives its one instant.
5. The words of a rule (`cronstrue`, then the time window and the zone name) and its next three times, as one shared function.
6. Arm: each write that changes the trigger or the state calls `graphile_worker.add_job` or `remove_job` with the job key `automation:<id>`, in the same transaction as the row. The raw SQL call carries a `tiller/no-raw-sql` disable comment with its reason.
7. The limit check of spec section 5.10, from the due times of the next 7 days.

## Why

Each later task needs the row, its job and the trigger math. The transaction makes the row and its job agree after any crash.

## Acceptance check

- The bug tests below pass against a real Postgres with the graphile-worker schema.
- `bun preflight` passes.

## Tests

1. "an automation made at 9 in New York fires at 9 UTC"
2. "an automation fires one hour off after a daylight saving change"
3. "an automation is lost when the service stops between the row and its job"
4. "a paused automation still fires"
5. "a changed schedule fires at its old time"
6. "a rule of every 15 minutes passes the limit of one run an hour"

## Dependencies

None.
