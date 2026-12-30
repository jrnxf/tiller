# The hub goes

Status: the first half is built in PR 1178. The second half is built in PR 1181.

Changed from the plan of the second half:

- `shared/` leaves the package too. No chat door can import it (the chat wall of the lint rules), so no reader of the package had it.
- More of `chat/` and `shared/` went than the list below names. See "What the second half removed".
- The names of three pairs of test fixtures changed: `hub-copy` is `device`, and `commands-pr` is part of `commands`.
- `mailbox.ts` goes too. `copy.ts` stays in part, because the saved copy of a device reads it.

Changed from the plan of the first half:

- `web/vite.config.ts` never started the fake service. It sent `/api` and `/v1` to one that `tiller dev` started in another terminal. Now `bun run dev` is one command.
- `bun run dev` shows the threads of a real runner with a scripted agent, not the 34 threads of the fake source in the page. See "The fake source of threads" below.
- The helpers of the hub tests moved from `tests/support/` to `platform/testing/`, and the fake service from `scripts/` to the same folder. So a delete of `platform/` takes them too.

Wave 5. Spec: [tiller with no server](../spec.md), section 7.

## What

1. Remove `platform/`, `relay/`, the database code, the host page, the hub parts of `chat/` and each dependency, script, check and environment key that only they use.
2. The package, `bun preflight`, the CI jobs and AGENTS.md match what is left. The CI needs no PostgreSQL.
3. The README and `docs/` describe one route, with the four steps of spec section 1.

## Why

The parts have no reader.

## Acceptance check

- The checks pass. The README names no server.
- A search for the hub, PostgreSQL and graphile-worker finds only history: the decisions, the old specs and the changelog.
- `bun run no-server` passes again.

## Tests

- None new.

## Dependencies

19.

## What the first half built

- `scripts/dev.ts` and `scripts/dev-samples.ts`: `bun run dev` starts the throwaway runner of the browser tests (`e2e/support/door.ts`), gives it six threads and three automations, pairs itself, and serves the source with Vite. It needs no PostgreSQL and no sign-in. A stop leaves no process and no folder.
- Vite holds the credential, so the browser needs no pairing. For that reason the dev server listens only on this machine, and has no `--host`.
- No file of `runner/`, `chat/`, `shared/`, `scripts/`, `tests/` or `desktop/` imports `platform/`. Two readers are left: `relay/` and nine files of `web/src/`.

## The package and `tiller dev`

`tiller dev` is only the hub on a throwaway database. It goes with `platform/`, and `bun run dev` takes its place for work on the app. No command named `tiller` stays: `tiller-runner` is the binary of the runner, and it is not in the package.

The package has two kinds of readers. The host of the hub installs it for `bin.tiller`, and that reader goes. The other reader is an app that takes the chat parts from the registry: three items of `registry.json` name the `.tgz` file of a release as a dependency, for the chat doors.

| Part of `package.json` | Reader that was checked | Last PR |
|---|---|---|
| `bin.tiller` | `docs/host.md`, README, `docs/release.md`, `scripts/pack-check.ts` | goes |
| `files`: `platform/` and its two exclusions, `.env.example` | `bin.tiller`, `docs/host.md` | goes |
| `files`: `web/dist/` | only the hub serves it from the package. `scripts/build-runner.ts` makes its own web build for the runner binary | goes |
| `files`: `schemas/` | `scripts/worktree-schema.ts` and `runner/worktrees/setup.ts` name it in the repository, not in the package | not sure: no reader in the package was found |
| `files`: `chat/`, `shared/`, `dist/types/` | the chat doors, for `registry.json` | stays |
| `exports`: the four chat doors | `web/`, `runner/`, `desktop/`, `scripts/`, `e2e/` by the name of the package, and `registry.json` | stays |
| `sideEffects`: `./platform/**` | none after the removal | goes |
| `scripts`: `db:migrate`, `db:reset` | none outside the hub | goes |
| `prepack`: `bun run build` | it fills `web/dist/` | goes. `types:build` stays |
| `private: true` | it stops a publish to npm by mistake | stays |

My pick: keep the package and its `.tgz` file in the release, with the chat doors only. The registry items name it, so a removal breaks an app that installs them. Not sure: whether an app outside this repository still installs them. If none does, `registry.json`, `registry:build`, the pack check, `exports` types and the `.tgz` steps can go in one later PR.

The other readers of the release:

- **The release workflow** packs the `.tgz` file, checks its version, and builds the three runner binaries with `scripts/build-runner.ts`. It needs no edit when the package stays. It has no PostgreSQL and no `platform/`.
- **The Mac app** downloads only the runner binaries and `SHA256SUMS` (`desktop/main/remote/install.ts`), never the `.tgz` file.
- **`scripts/build-runner.ts`** imports nothing of `platform/`. It stays as it is.
- **`scripts/pack-check.ts`** keeps the pack, the install, the chat doors, the check for test files and the zod check. It loses `runtimeFiles` except the type declarations, the two inventories, the `tiller dev` step, `freePort`, `waitFor` and the need for PostgreSQL. The check that the built page has no fake source of threads (`FAKE_SOURCE_MARK`) reads the installed `web/dist`. Keep it, on the build of the repository.

## What goes in the last PR

A search on this branch found the readers. "Not sure" marks what the search did not settle.

### Folders and files

| Path | Reader that was checked |
|---|---|
| `platform/` | `relay/`, the nine files of `web/src/` below, `package.json`, `scripts/pack-check.ts` |
| `relay/` | `docs/release.md`, `docs/host.md`, `platform/tsconfig.json`. It imports `platform/config-values`. The Worker at Cloudflare is an owner step, and no PR touches it |
| `.env.example` | `platform/config.ts`, `scripts/pack-check.ts`, AGENTS.md, `docs/host.md` |
| `docs/host.md` | README, `docs/release.md`, `scripts/pack-check.ts` |
| `web/vite.config.ts`: the `TILLER_API` proxy and the `@platform` alias, and `web/tsconfig.json`: the `@platform/*` path | `web/src/`, `scripts/dev.ts` |
| `scripts/dev.ts`: the `TILLER_API` branch | the README does not name it. It serves work on the hub screens until they go |

The hub files of `desktop/` (`main/hub.ts`, `test/fake-hub.ts`, `e2e/hub.spec.ts`, `e2e/hub-list.spec.ts`) and of `web/src/` and `chat/client/` go in issue 19.

### Dependencies

| Package | Reader |
|---|---|
| `dataloader`, `graphile-worker`, `node-pg-migrate`, `pg`, `@types/pg` | only `platform/`: go |
| `drizzle-orm`, `web-push`, `croner`, `cronstrue`, `uqr`, `zod`, `@hpke/core` | `runner/`, `shared/` or `web/` too: stay |
| `@anthropic-ai/sdk` | no file imports it. Not sure: it can be there for the types of the Agent SDK. Remove it only when the typecheck and the runner build pass with no copy at the top level |

### Environment keys

- Each key of `.env.example` is only for the hub: `DATABASE_URL`, `DATA_DIR`, `PUBLIC_ORIGIN`, `LISTEN_HOST`, `LISTEN_PORT`, `TRUSTED_PEERS`, `SANDBOX_MIN_FREE_DISK_GB`, the three `VAPID_*`, `CLOUDFLARE_ACCOUNT_ID`, the two `CLOUDFLARE_RELAY_*` and `RELAY_POLL_SECONDS`. The runner makes its own push keys.
- `PG_BIN` (CI and `platform/testing/postgres.ts`) and `TILLER_API` go too.

### CI, preflight and lint

| Where | What |
|---|---|
| `.github/workflows/ci.yml` | `PG_BIN` and "Install Postgres 17" in the jobs `checks` and `tests`, with their comments. No job goes |
| `scripts/preflight.ts` | no group and no check goes. The comment on `tree` names Postgres |
| `package.json`, `typecheck` | the `platform/tsconfig.json` part. That file also covers `tests/` and `scripts/`, so they need a new `tsconfig.json` in the same change, or nothing checks their types |
| `.oxlintrc.json` | `platform/**` in the override of `tiller/no-raw-sql`, `platform/testing/**` in the override for tests, and the patterns `@platform/**`, `**/platform/**` and `**/relay/**` of the shared code. Lower the `--max-warnings` cap to the new count |
| `scripts/lint/tiller-plugin.ts` and its test | the `@platform/` specifiers, and the two messages of `no-raw-sql` that name `platform/db`. Not sure: after the removal the chat wall can read simpler, because one side of it is gone |
| `scripts/old-names.ts` and its test | the patterns for `./platform/cli.ts` and the Postgres names. They guard a rename that is done. Not sure: they do no harm when they stay |
| `e2e/support/build.ts` | `"platform"` in the list of folders that do not change the build. Its `stat` fails when the folder is gone |
| `.github/dependabot.yml`, `audit.yml`, `bunfig.toml` | nothing |
| `playwright.config.ts` | only the comment at line 15, which says that no Postgres starts |

`e2e/no-server.ts` looks for a process of `platform/` or Postgres. It can stay: it proves that none runs.

### Hub parts of `chat/` and `shared/`

Only `platform/` reads these now. The compiler does not name them, because the doors export them.

- `chat/protocol/`: `line.ts` (check `HUB_WAITING_THREADS_MAX`, `lineMachineSchema` and the frames), `pickVersion` in `version.ts`, `MailboxChange` in `mailbox.ts`, `COPY_REFUSAL` in `copy.ts`, `NO_SUMMARY_FACTS` in `summary-facts.ts`, `pairingCreateSchema` and `redeemSchema` in `access.ts`, `GitHubReport` and `GitHubReportAnswer` in `automation-events.ts`, with their tests.
- `shared/access/session.ts`: `clearedSessionCookie`.
- `tests/protocol-fixtures.test.ts`: the fixtures `frames-hub` and those of the line.
- Not sure: `mailbox.ts` and `copy.ts`. The outbox of the page and the store of the runner can use types of them. Read their users again after issue 19.

Old comments that name a `platform/` file: `chat/protocol/events.ts:3`, `desktop/main/scheme.ts:20` and `:160`, `desktop/main/bridge.ts:736`, `web/src/api/automation-settings.ts:130`. The first half did not change them, because other branches edit these parts.

Comments that name Postgres: `chat/protocol/automation-api.ts:32` (the reason for the refusal of a NUL: check what SQLite does before you change the rule), `runner/launchd/shell-path.ts:8` (a tool that a measurement found, so it can stay) and `playwright.config.ts:15`.

### Docs

| Page | What |
|---|---|
| README | the hub in the first lines, "The parts", "The hub", the prompt for an agent, "Try the hub with no setup", "Commands of the hub", the PostgreSQL badge and the last paragraph of the development part |
| `docs/release.md` | the PostgreSQL need, the relay lines, `tiller dev` and "Update the host" |
| `docs/criteria.md` | the rows whose only test is in `platform/`: 5 and 54. Row 22 names the push tests of the hub, and needs those of `runner/push/` |
| `docs/testing.md` | "Test workers" measures Postgres clusters. Measure it again with none |
| SPEC.md | sections 9 to 13 describe the hub. Not sure: a new text, or a line at the top that says that this spec is history |
| AGENTS.md | the `platform/` half of the database rule, `platform/` in the shared code rule, and "Add an environment variable" |
| Decisions and old specs | history: stay |

### The `@platform` imports of `web/src/`

All are types of `platform/http/api-types`. The first half moved the one other import, `formatBytes`, to the chat door.

| File | Types | Proposed home |
|---|---|---|
| `api/client.ts` | `ApiError`, `ApiErrorCode` | `web/src/api/client.ts` itself, for the codes that a runner sends |
| `api/queries.ts` | `MachineResponse`, `RepositoryMarksResponse` | go with their two reads |
| `api/machine-view.ts` and its test | `MachineResponse`, `ApiMachineSample` | go, or `web/src/api/machine-view.ts` when the numbers of a machine stay |
| `routes/machine.tsx`, `routes/machines.tsx` | the machine and relay types | go with the numbers of the hub host |
| `components/repo-mark.tsx`, `components/repository-marks-setting.tsx` | `RepositoryMarksResponse`, `ApiRepositoryMark` | go: the runner gives an icon at `GET /v1/repository-icon` |
| `components/notifications-setting.tsx` | the push types of the hub | go: `chat/protocol/push.ts` has those of the runner |

None of these is a change of one import line, so issue 19 takes them with the screens.

### The fake source of threads

`web/src/api/fake-source/` has 34 threads for each state of the screen. The page shows them only when it reads a hub, so `bun run dev` no longer shows them. Until the hub goes, `bun platform/cli.ts dev` with `TILLER_API=<its address> bun run dev` still does. My pick for issue 19: `bun run dev --fixtures`, which starts no runner and shows that source. If nobody wants to see them, they serve only the unit tests.

## What the second half removed

### The "not sure" points, each with its check

| Point | Result |
|---|---|
| `files`: `schemas/` | It left the package. No file of the package reads it. It stays in the repository: `scripts/worktree-schema.ts` writes it, and `runner/worktrees/setup.ts` names it |
| An app outside this repository that installs the registry items | Not settled: no search of this repository can show it. So the package stays, with the chat doors only |
| `@anthropic-ai/sdk` | It stays. With no copy at the top level, the typecheck fails (TS7006 in `chat/server/mapper.ts` and `scripts/record-sdk.ts`): the types of the Agent SDK come from it |
| The chat wall in `scripts/lint/tiller-plugin.ts` | Only its `@platform` parts went. The rest guards the chat doors and the registry items |
| `scripts/old-names.ts` | The patterns for `platform/`, Postgres and the relay went. The others guard files that are still here |
| `mailbox.ts` | It went. The runner answers a command with a receipt only. `waiting` is an answer of the device itself, so its type is now in `web/src/api/protocol-client.ts` |
| `copy.ts` | It stays, with the parts that the saved copy of a device reads (`chat/client/saved/`) |
| SPEC.md | Sections 9 to 13 went. The top of the file says where the design of today is |

### Beyond the list

- `chat/protocol/`: the whole of `line.ts`, 26 schemas of `schema.ts` that only the service used, the sign-in of a runner at a hub, the reports of GitHub events, `prCommandSchema` and the fields of a summary that only the hub set (`owner`, the mark of the copy and the waiting messages).
- `chat/server/`: `sse.ts` and `stream.ts`. The runner has its own streams.
- `shared/`: the credential of a runner (`agr_`), `clearedSessionCookie`, and the two troubles of an event that only a hub could see: `runner_too_old` and `runner_offline`. From the runs of an automation, the state `held` and the reasons `hub_away` and `waits_for_runner` went: the runner never makes one.
- `tests/fixtures/protocol/`: the frames of the line.

A search with the TypeScript checker found each export with no reader outside its own test. A search by word then checked each one in `desktop/` and `e2e/`, which the first search does not read.

### Left for later

- Cloudflare still builds `relay/` on each push to `main`, so that check fails after the merge until the owner disconnects the build. The deployed Worker does not change. The GitHub App stays: software outside tiller reads it.
- `dependencies` of `package.json` holds the packages of the app too, not only those of the chat doors. An app that installs the `.tgz` file gets them all. A move to `devDependencies` is possible, but CI and the release workflow read the version of the Agent SDK there.
- The run events of the agents in code are gone, built in PR 1201: `model.spend`, `sandbox`, `sandbox.network`, `sandbox.profile` and `check`, the check of the run profile. `platform/` held their only writers. An old log that holds them still loads: a reader keeps an entry of a type that it does not know and skips it.
- Changed from the plan: `model.refusal` has no writer now either, and it stays. The thread still shows its line, so a removal changes `chat/client/thread-turns.ts` and the thread view. It is a task of its own.
