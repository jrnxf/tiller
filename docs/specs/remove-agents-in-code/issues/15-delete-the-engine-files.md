# Delete the files of the engine

Status: open.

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
