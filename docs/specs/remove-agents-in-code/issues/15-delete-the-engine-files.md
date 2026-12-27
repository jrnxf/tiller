# Delete the files of the engine

Status: built in PR PRNUM. Changed from the plan: see "Changed from the plan" at the end.

Wave 5. Spec: [remove the agents in code](../spec.md), section 5, task 8.

## What

1. Each file that `bun scripts/cut-list.ts --files` marks "goes" under `platform/`, `web/`, `tests/` and `scripts/` goes, with its tests. At `607ed723c` that is 226 files and 66,426 lines of `platform/` without tests: `runs`, `runtime`, `sandbox`, `tickets`, `tools`, `define`, `budget`, `controls`, `blocked`, `diagram`, `findings`, `mail`, `model-pick`, `model-proxy`, `profile`, `threads`, `github`, `registry.ts`, `remember.ts`, `duration.ts`, the parts of `attachments`, `notify`, `repo`, `triggers` and `reminders` that spec section 2.1 names, the query files of the tables that go, the route files of the agents in code, and the files that issues 04 to 07 made for the engine (`platform/engine.ts`, `platform/http/engine-routes.ts`, `platform/triggers/engine-tasks.ts`, `webhook-agents.ts`, `reminder-wake.ts` and the engine halves of `threads.ts` and `events.ts`).
2. `platform/testing/index.ts` and `profile.ts` go. `postgres.ts` and `reset-db.ts` stay.
3. `tests/`: the fixtures of agents, `definition.test.ts`, `protocol-schemas.test.ts` when it tests the run profile schema only, `coding-run.test.ts`, `pr-update.test.ts`, the live tests of `tests/live/` that start an agent in code, and the files of `tests/support/` that only they use. Read each file that the cut list marks "both" or "neither" there: `tests/support/fake-claude.ts`, `fake-github*.ts`, `fake-cloudflare.ts` and `service-process.ts` stay only with a user that stays.
4. `scripts/`: `tape.ts`, `profile-schema.ts`, `record-sdk.ts` and `record-sandbox.ts` go, with `e2e/replay.ts`, `e2e/shape.ts` and `docs/replay.md`, when nothing that stays uses them. The line "Live run page: … replay a tape" leaves `AGENTS.md`.
5. `platform/db/schema.ts` keeps each table for now: the drop is issue 17, and a test database must still match the host. The query files of the tables that go are deleted, so no code reads them.
6. `platform/db/reset.ts` resets the tables that stay, and still empties the tables that go while they exist.
7. `platform/http/api-types.ts` loses each type that only the routes of the agents in code used.
8. Dependencies of `package.json` that only the engine used go. Find them: remove one, then run the typecheck and `bun scripts/pack-check.ts`. `@anthropic-ai/claude-agent-sdk` stays if the runner uses it.
9. The cap of `--max-warnings` in the `lint` script goes down by the warnings that leave.
10. The pull request deletes and changes import lists. It moves no code and changes no behavior. A change that is not a delete goes in its own commit, with its reason.

## Why

After issue 13 nothing starts these files. They are 66,000 lines that each change of the service must still typecheck and that each reader must skip.

## Files

The list of `bun scripts/cut-list.ts --files`, filtered to "goes", on the day of the build. Put that list in the pull request as a collapsed block.

## Acceptance check

- `bun scripts/cut-list.ts` shows 0 lines under "goes" for `platform` and `web`, and 0 test files under "goes".
- `rg -n "registry|executor" platform --glob '!*.test.ts' -i` finds no import of a deleted file. The typecheck proves it.
- A real run of a throwaway service in a temp folder with a throwaway runner: a thread starts, streams and ends, and an automation fires.
- `bun test --coverage` before and after: no file that stays has fewer covered lines. Put both numbers in the pull request.
- `bun preflight` and `bun run test:desktop` pass. The time of `bun run test` before and after is in the pull request.

## Tests

None is new.

To delete: 128 test files that the cut list marks "goes" at `607ed723c` (63 of them in `platform/`), and those of the files of items 3 and 4. The rule of spec section 5.3 applies, with the coverage numbers above as its proof.

## Size

About 67,000 lines of code and the 128 test files deleted, and under 300 changed. A reviewer reads the changed lines and the file list, not each deleted line.

Split it only if a part needs a change that is not a delete: then that part is its own pull request, first.

## Dependencies

- Issue 13. Issue 14, or its files stay out.
- The "config folder" and "hidden names" builds are merged.
- Nothing else of this build runs at the same time: each open pull request conflicts with a delete of this size.

## Rollback

It changes no table and no row. A service that goes back one version, to issue 13 or 14, has no engine either. A service that goes back to before issue 13 starts the engine with the data as it was.

## Changed from the plan

- Issue 14 waits for the owner, so the old reminders stay: `platform/reminders/` without `note.ts`, `check-wake.ts` and `run-reminders.ts`, `platform/triggers/reminder.ts`, `platform/db/reminders.ts`, their route, their command and their tests. The tests of a wake pass a function of their own.
- The parked receive path has a receiver for its tests that is no agent: `tests/support/hook-receiver.ts`. `webhook.test.ts` took over the cases of `startOnce`: a repeat, a failed start and a failed write of the run id.
- `platform/db/triggers.ts` still reads `runs` for a claimed delivery, and `webhook_deliveries.run_id` has a foreign key to `runs`. So each receiver must store its run in `runs` today. Issue 17 must drop both, and give the claim another way to find a run whose id was not stored. `platform/db/reminders.ts` and `platform/db/reset.ts` read `runs` too.
- `scripts/record-sdk.ts` and `tests/fixtures/sdk/` stay: they record for the Claude driver of the runner, and its test plays each recording. `scripts/protocol-measures.ts` goes, because it needs the mapper of the service. Its numbers are in the thread protocol spec.
- `tests/protocol-schemas.test.ts` stays without the case of the recordings. `runner/drivers/claude/driver.test.ts` holds that case for the runner.
- More that only the engine used goes: `platform/effort.ts`, the queries of the schedule slots and the missed slots, the UTC line and the period of a schedule in `slots.ts`, the lint rule `tiller/podman-boundary`, and the styles of the agent diagram.
- Four packages that only the removed screens used go too: `@dnd-kit/sortable`, `@keyline-icons/react`, `jsonc-parser` and `react-zoom-pan-pinch`. `@anthropic-ai/sdk` stays, because the Agent SDK of the runner names it as a peer.
- `chat/server/stream.ts` and `createEventMapper` of `chat/server/mapper.ts` stay with no caller in this repository: they are part of the door `@jrnxf/tiller/chat/server`. The tests of the engine were the only tests of the stream, so `stream.test.ts` is new.
- "None is new" did not hold. The coverage numbers showed lines that stay and that only a test of the engine reached: the stream of a session, the names of tools, the limits of a request body, the checks of a cron rule and the refusals of an old reminder. Each has a short test now.
- The parts of the engine import each other, so one commit deletes them, not one for each folder.

## The lines that lost their last test

From `bun test --coverage` before and after, for the files that stay: 79 lines of the old reminders, in `platform/db/reminders.ts` and `platform/reminders/check.ts`. Only a run of an agent in code reaches them: the cap and the dedupe key of a reminder that a run sets, and the check of a wake. Issue 14 deletes them.
