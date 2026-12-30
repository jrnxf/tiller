# Drop the tables of the agents in code

Status: closed as replaced. The whole database leaves the repository with the hub (decision [0024](../../../decisions/0024-tiller-needs-no-server.md)), so no migration drops the tables.

Wave 6. Spec: [remove the agents in code](../spec.md), section 2.2 and section 5, task 9. This is the one pull request of the build that deletes data, and the only one-way door.

## What

1. One migration, with the next free number in `platform/db/migrations/`, drops these 37 tables: `runs`, `run_events`, `run_steps`, `session_entries`, `agent_run_counters`, `approvals`, `approval_changes`, `missed_slots`, `schedule_controls`, `schedule_skips`, `schedule_slots`, `workspaces`, `repository_networks`, `profiles`, `repository_profiles`, `profile_heads`, `thread_views`, `threads`, `title_calls`, `pull_request_states`, `ticket_lists`, `ticket_list_items`, `ticket_cards`, `ticket_claims`, `ticket_spec_watches`, `model_picks`, `model_requests`, `budget_overrides`, `agent_store`, `tool_calls`, `github_writes`, `attachments`, `credential_pauses`, `findings`, `finding_sightings`, `finding_trigger_runs`, `blocked_attempts`.
2. `reminders` is the 38th, if the owner picked the removal of the old reminders (issue 14). If the owner kept the push, the migration drops only its run columns (`created_by_run_id`, `fired_run_id`, and the wake fields).
3. Before you write the list, prove it on the day: each table of `platform/db/schema.ts` is in the list of item 1 or in the list of spec section 2.2 "Stay", and `rg` finds no reader of a dropped table in code that stays. A foreign key from a table that stays to one that goes is dropped by name, not with `CASCADE`: a `CASCADE` that removes a thing nobody named must fail the migration.
4. The migration also deletes the jobs of the removed tasks from the queue tables of graphile-worker, and their cron entries: the schedule slot, the finding job, the propose job, the dispatcher tick, the pull request sweep and, with item 2, the old reminder task. It deletes no job of automations.
5. `platform/db/schema.ts` loses the tables, and `platform/db/reset.ts` its lines for them. `tiller reset` with no flag deletes "the run history": it goes, or it gets a meaning that fits what is left. `tiller reset --all` stays.
6. The files of the removed runs on disk are not rows: the upload files of `attachments`, the mirrors, the egress folder, the skill folder and the work folders under `DATA_DIR`. The service does not delete them. The pull request lists each folder name, so the owner can remove them by hand. The files of the hub (`hub_files`) stay.
7. Podman on the host still holds the images, volumes and containers of the runs. The pull request gives the commands to list them. The owner removes them.

## Why

The tables hold the runs, the tickets and the stores of the agents in code: the data of a product that is gone. They cost backup size and migration time, and `schema.ts` describes tables that no code reads. Until this issue each of them stays, with each row, so each earlier pull request of the build is a two-way door.

## The gate

In this order. The worker stops after step 2 and reports.

1. The owner says the word for this issue.
2. The worker writes the migration and the restore test on a branch, and opens the pull request as a draft with "Risk: one-way door - the runs, tickets and stores of the agents in code on the host".
3. The owner takes a backup on the host, and tests its restore, with the commands of `docs/host.md`, section "Backups":

   ```sh
   sudo install -d -o postgres -g postgres -m 0700 /var/backups/tiller
   sudo -u postgres pg_dump --format=custom --dbname=tiller \
     --file=/var/backups/tiller/tiller-$(date +%F).dump
   sudo -u postgres createdb tiller_restore --owner tiller
   sudo -u postgres pg_restore --no-owner --role=tiller --dbname=tiller_restore \
     /var/backups/tiller/tiller-$(date +%F).dump
   sudo -u postgres psql --dbname=tiller_restore -c 'select count(*) from runs'
   sudo -u postgres dropdb tiller_restore
   ```

   Read the names of the database, the role and the folder in `docs/host.md` on the day: a host that has not moved to the new names still uses `agents`. The count of `runs` must be over 0. Keep the dump on another machine too.
4. The owner says that the backup is tested. Then the pull request leaves the draft state and merges.

## Acceptance check

- The restore test below passes.
- On a copy of a database that holds rows in each dropped table: the migration runs in one transaction, each table of spec section 2.2 "Stay" has the same row count before and after, and the service starts and fires an automation.
- A database that never held an agent in code (a new install) migrates from zero to the end.
- `rg -n "<each dropped table name>" platform --glob '!db/migrations/**'` finds nothing.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "the drop takes a table of the hub with it": a database with rows in each table, the migration, then the row counts of each table that stays.
2. "a backup from before the drop cannot come back": the restore test. It dumps a test database of the release before this one with `pg_dump --format=custom`, restores it into a new database, starts the service of this pull request on it, and asserts that the migration runs and that the threads and the automations of the dump are there. It runs where `pg_dump` exists and says so when it skips.
3. "a schedule job of an agent in code stays in the queue for ever": after the migration the queue tables hold no job of a removed task.

To delete: the tests of `platform/db/reset.ts` for the tables that go.

## Rollback

There is none without the backup. A service that goes back one version after this migration:

- The migration runner of the older version finds a migration in `pgmigrations` that it has no file for. Measure what `node-pg-migrate` does then, with a test database, and write the result in the pull request. It is not measured in this plan.
- If the older version is from before issue 15, its code reads `runs` at the start and fails.
- If it is the version of issue 16, it has no reader of a dropped table. Its `schema.ts` names them, and no query uses them, so it runs.

So the way back past this issue is: stop the service, restore the dump of the gate into a new database, start the older version on it. Each thread copy, automation and device that changed after the dump is lost in that case. The runner still holds its threads and sends the copy again, the devices pair again, and the automations of the gap are gone.

## Size

About 600 lines: the migration, `schema.ts`, `reset.ts` and the tests.

## Dependencies

- Issues 15 and 16, and one release that ran on the host with no error, so no rollback past issue 15 is still likely.
- The owner's word and the tested backup.
