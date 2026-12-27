# Drop the tables of the agents in code

Status: built in PR PRNUM, a draft that waits for the gate. Gate: the owner's explicit word, after a backup. The word "start now" of 2026-12-27 does not cover this issue. Do not merge the migration into `main` before the word. Changed from the plan: see the end of this file.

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

The plan had this order. On 2026-12-27 the owner allowed the preparation and not the drop, so step 2 came first: the draft is built, and step 1 is still open. The worker stops after step 2 and reports. The draft merges only when three things are true: a release after `v0.1.0-pre.38` ran on the host with no error, a backup is tested, and the owner said the word.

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

- Its migration runner finds a migration in `pgmigrations` that it has no file for. `node-pg-migrate` compares only the names that both sides have, so it applies nothing and goes on.
- `v0.1.0-pre.38`, the last release with the engine, stops at the start with exit code 1 and `relation "credential_pauses" does not exist`.
- `main` before this issue starts, answers, shows the threads and fires an automation. It logs `Machine sample failed: column "live_runs" of relation "machine_samples" does not exist` every 5m, so the Machines page gets no new samples. Its `tiller reset` fails.

Measured on 2026-12-27, with each version on a database that holds the migration.

So the way back past this issue is: stop the service, restore the dump of the gate into a new database, start the older version on it. Each thread copy, automation and device that changed after the dump is lost in that case. The runner still holds its threads and sends the copy again, the devices pair again, and the automations of the gap are gone.

## Size

About 600 lines: the migration, `schema.ts`, `reset.ts` and the tests.

## Dependencies

- Issues 15 and 16, and one release that ran on the host with no error, so no rollback past issue 15 is still likely.
- The owner's word and the tested backup.

## Changed from the plan

- `reminders` is table 38: the owner picked the removal (issue 14).
- The view `usage_samples` reads `run_events`, and no list named it. The migration drops it by name. Without that line the drop fails, because no statement says `CASCADE`.
- `claimDelivery` read `runs` to find a run whose id was not stored with the delivery. Now `startOnce` asks the receiver for the run of the delivery id before it starts one, so the receive path names no table of the agents. `webhook_deliveries.run_id` stays, with no foreign key: it marks a delivery that had its start. Before the drop, the migration writes the id into each old delivery that lacks it, so an old delivery never counts as new. An old delivery that comes again gets the answer "busy", and starts nothing.
- `machine_samples` loses `live_runs` and `queued_runs` in the same migration. No query, API type or screen read them.
- The jobs of the six removed tasks go also when a killed service holds them. Every row of the cron table of the queue goes, because automations have no cron line. The names of the tasks and of the named queues stay in the tables of the queue: they are a few words each.
- The service runs the migrations before the queue makes its tables, so the migration looks for them first. On a new install they are not there.
- `tiller reset` with no flag shows what the database holds. Only `--all --yes` deletes. After the drop, a reset of "the history" would hold only the machine samples, and the service deletes those by itself after 24h. `--yes` alone is refused and does not get a new meaning, because an old habit would then delete the threads.
- The `rg` line of the acceptance check finds ordinary words, such as `runs` and `threads`. The check that holds is the test of the table list, plus `platform/db/schema.ts`: it describes the 24 tables that stay, and the lint rule `tiller/no-raw-sql` refuses other queries.

## Measured

On 2026-12-27, PostgreSQL 17.10, on throwaway databases.

| Question | Result |
|---|---|
| How long does the migration take? | About 0.1s (89ms, 92ms and 104ms), with 794,000 rows in the 38 tables (2,000 runs, 400,000 run events, 200,000 session entries), 200,000 thread entries and 10,000 webhook deliveries. The numbers of rows are a guess: nobody counted the host |
| What does it free? | 787 MB before, 138 MB after |
| Do the tables that stay keep their rows? | Yes, the same count in each of the 24 |
| Do the backup and restore commands of `docs/host.md` work? | Yes, with the same flags, a role `tiller` that owns the database, and TCP in place of `sudo -u postgres` on the socket |
| Does an older version start on the restored dump? | Yes: `v0.1.0-pre.38` and `main` before this issue |
| Does a new install work? | Yes: 96 migrations from zero, then the service starts and makes the queue |
