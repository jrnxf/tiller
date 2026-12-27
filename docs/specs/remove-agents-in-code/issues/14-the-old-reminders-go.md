# The old reminders go

Status: built in PR NNNN. Changed from the plan: see "Changed from the plan" at the end.

The owner picked "remove reminders" on 2026-12-27, so the push form and the wake form both go. The live service held 0 old reminders on that day (a read-only list), so no reminder had to be made again.

Wave 4. Spec: [remove the agents in code](../spec.md), section 3, coupling 6.

## What

1. The old reminders are the reminders of the reminders spec: a row in `reminders`, made by `tiller reminders add`, by `POST /api/reminders` or by the `remind` tool of an agent in code. One kind sends a push, the other wakes an agent in code. Their only list in the app was the Schedule screen, which issue 11 removed.
2. These go: the routes `/api/reminders…` (`platform/http/routes/reminders.ts`), the command `tiller reminders` (`platform/reminders/cli.ts`, its entry in `platform/cli.ts`), the task `REMINDER_TASK` in `platform/triggers/queue.ts`, `platform/triggers/reminder.ts`, `platform/reminders/`, `platform/db/reminders.ts`, `platform/service-client.ts` if nothing else uses it, and `web/src/api/reminder-view.ts` with its queries.
3. `lateWords` stays (issue 05 moved it). The reminders of automations do not change: they are rows of `automations` with the kind `reminder`, and the runner tool `remind` makes them.
4. The runs token and the ticket token leave `platform/http/guards.ts` and `platform/config.ts` when no route takes them. Issue 16 removed the ticket token (`TICKETS_API_TOKEN`), because no route took it. The runs token stays there, so this issue removes the rest of it: see item 6.
5. The table `reminders` stays, with its rows, until issue 17. A pending row no longer fires.
6. Moved here from issue 16, item 4: the key `RUNS_API_TOKEN` leaves `platform/config.ts`, `.env.example`, `scripts/fake-service.ts` and `docs/host.md` when no route takes it. Today `GET /api/machine` and `GET /api/push/devices` take it too, for a tool of an agent in code (PR 1136). Those agents are gone, so take the mark off both routes, unless the owner reads them from a script. Then these go too: `acceptsRunsToken` and `byRunsToken`, the runs token rule of `TRUSTED_PEERS` in `guards.ts`, `TILLER_RUNS_TOKEN_FILE`, `platform/service-address.ts`, the text "may call only the run routes", and in the docs: "Reminders from the command line" of `README.md`, "The runs token and trusted peers" of `docs/host.md` and its row in "Settings". Add the key to the list of old keys in `docs/host.md`, "From a version with the agents in code". The reminders spec (`docs/specs/reminders/spec.md`) gets the status line "Removed with the agents in code (decision 0022)."

## Why

The wake starts a run of an agent in code, so it goes. The push does what a reminder of automations does (automations spec 5.6), with no screen and with a second command. Spec section 3, coupling 6, says that automations replace it.

## The open choice

Closed on 2026-12-27: the owner picked the removal. The text below is the choice as the plan put it.

The owner did not say that the push of the old reminders goes. Decision 0022 names the engine and its screens. So this issue waits for one word. The pick of this plan: remove it. The data: after issue 11 no screen lists an old reminder, the runner tool `remind` and the Automations page make the same push, and a pending old reminder has no way to show. No count of the pending rows on the host is in this plan: the plan did not read the host.

If the owner keeps the push: this issue removes only the wake (the `--agent` form of the command, the wake fields of the route, `platform/reminders/note.ts` and `run-reminders.ts`), `reminders` stays out of the drop of issue 17 with its three run columns removed there, and a list of the old reminders needs a place in the app.

## Files

The files of items 2 and 4, `platform/http/server.ts`, their tests, `web/src/api/queries.ts`, `web/src/api/keys.ts`, `web/src/api/fake-source/fixtures/reminders.ts`, `docs/` where a page names `tiller reminders`.

## Acceptance check

- `rg -n "REMINDER_TASK|/api/reminders" platform web/src` finds nothing.
- A reminder of an automation still sends its push and its line: the tests of the reminder act (`rg -l actReminder --glob '*.test.ts'`) pass with no change.
- `tiller reminders` prints the usage text of the CLI and exits with a code that is not 0.
- `rg -n "RUNS_API_TOKEN" --glob '!docs/specs/**' --glob '!docs/decisions/**'` finds only the list of old keys in `docs/host.md`.
- `bun preflight` passes.

## Tests

None is new.

To delete: the tests of the files of item 2. The rule of spec section 5.3 applies: `platform/reminders/at.ts` and `check.ts` have no user that stays.

## Size

About 2,500 lines deleted.

## Dependencies

- Issue 13.
- The pick of the owner.
- It can run at the same time as issue 15 when that one leaves the files of item 2 alone.

## Step for the owner, before the merge

Done on 2026-12-27: the list was empty.

Read the pending reminders, on the host: `tiller reminders list`. Make each one that still matters again as a reminder on the Automations page.

## Rollback

It changes no table. A service that goes back one version fires each pending reminder whose time passed, late.

This change removes the only reader of `RUNS_API_TOKEN`. The older version needs the key for `tiller reminders`, so remove it from the vault only when no rollback past this pull request is planned.

## Changed from the plan

- An address that is not in `TRUSTED_PEERS` gets 403 from every route now. Before, it reached the routes of the runs token with that token. The key `TRUSTED_PEERS` stays, and its docs are "Trusted peers" in `docs/host.md`.
- The check of the npm packages in `platform/cli.ts` goes too. It told a machine with a copy of the source and no packages that only `tiller reminders` works there. No command works there now.
- `platform/service-client.ts` had no other user, so it goes with its test.
- `web/src/api/reminder-view.ts` and its queries were gone since issue 11. `web/src/api/fake-source/fixtures/reminders.ts` stays: it holds the lines of the reminders of automations.
- The test of the queue that holds one waiting job of each removed task holds a job of the old reminders too. No test is new.
- `pgTable("reminders")` stays in `platform/db/schema.ts` until issue 17, with no reader. `platform/db/reset.ts` never named the table, so it did not change.

## What the service does with the old key and an old reminder

Measured on 2026-12-27 with `tiller start` on a throwaway database, with one overdue old reminder and its job.

| Question | Result |
|---|---|
| Does the service start with `RUNS_API_TOKEN` in its environment? | Yes, with a valid value, with a value that the older version refused, and with an empty one. It logs nothing about it |
| What does a request with the old token get? | 401 on `GET /api/machine` and `GET /api/push/devices` |
| Does the web app still read both? | Yes: 200 with the cookie of a paired browser. The two screens that read them send no other credential |
| What happens to the pending reminder? | Nothing: the row stays `pending`, and its job has 0 attempts, no error and no lock |

## Who called the two reads

A search of the repository for `/api/machine` and `/api/push/devices` finds the web app (`web/src/api/queries.ts`, `web/src/components/notifications-setting.tsx`), the preload list of `platform/http/page-reads.ts`, and `scripts/pack-check.ts`, which sends the cookie. No caller sends the runs token.

## Tables and columns with no reader (for issue 17)

From the imports of `platform/db/schema.ts` and the raw SQL, without tests.

- No code names these 26 tables: `agent_store`, `approval_changes`, `attachments`, `budget_overrides`, `credential_pauses`, `finding_sightings`, `finding_trigger_runs`, `findings`, `github_writes`, `model_picks`, `model_requests`, `profile_heads`, `profiles`, `pull_request_states`, `reminders`, `repository_networks`, `repository_profiles`, `schedule_controls`, `schedule_skips`, `thread_views`, `threads`, `ticket_cards`, `ticket_list_items`, `ticket_spec_watches`, `title_calls`, `workspaces`.
- Only `tiller reset` names these 11, to count or to empty them: `agent_run_counters`, `approvals`, `blocked_attempts`, `missed_slots`, `run_events`, `run_steps`, `schedule_slots`, `session_entries`, `ticket_claims`, `ticket_lists`, `tool_calls`.
- `runs` still has a reader that stays: `claimDelivery` in `platform/db/triggers.ts`, the parked receive path. It reads `id`, `agent_id`, `trigger_kind`, `trigger_detail` and `created_at`. `webhook_deliveries.run_id` also has a foreign key to `runs`. Issue 17 must change both before the drop. `tiller reset` reads `runs.state`.
- Columns of tables that stay, from the agents in code: `machine_samples.live_runs` and `machine_samples.queued_runs`. Each new sample writes 0 to them.
- Columns of tables that stay, with no link to the agents in code: `repository_marks.failed_at` (only written, as null), `access_credentials.created_by`, `hub_identity.created_at` and `hub_files.created_at`. They are records, and this build has no reason to drop them.
- The queue can hold jobs of the task `reminder`, with the key `reminder:<id>`.
