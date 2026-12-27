# The old reminders go

Status: open. It waits for a pick of the owner (see "The open choice").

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

Read the pending reminders, on the host: `tiller reminders list`. Make each one that still matters again as a reminder on the Automations page.

## Rollback

It changes no table. A service that goes back one version fires each pending reminder whose time passed, late.
