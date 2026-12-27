# The folders, the environment keys and the docs

Status: built in PR 1143. Changed from the plan: see "Changed from the plan" at the end.

Wave 5. Spec: [remove the agents in code](../spec.md), section 5, task 10.

## What

The folders:

1. `examples/`, `sandbox/` and `skills/` go, with `schemas/run-profile.v1.schema.json`. `schemas/worktree.v1.schema.json` stays: `runner/worktrees/setup.ts` names it. Read `examples/` on main first: the "config folder" build changed it, and a file there may serve what stays.
2. The lines of `package.json`, `scripts/pack-check.ts`, `scripts/preflight.ts`, `.github/workflows/` and `.gitignore` that name these folders go.
3. The rule about `sandbox/Containerfile` leaves `AGENTS.md`, and decision 0006 gets a status line: "The sandbox image left with the agents in code (decision 0022)."

The keys:

4. A key leaves `platform/config.ts`, `.env.example` and `docs/host.md` when no file that stays reads its value. The candidates, from `platform/config.ts` at `607ed723c`: `RUNS_API_TOKEN`, `TICKETS_API_TOKEN`, `LIVE_RUN_LIMIT`, `PLAN_CEILING`, `AGENT_PLAN_USD_PER_WEEK`, `API_CREDIT_MONTHLY_USD`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, the six mail keys (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `MAIL_TO`), each `WEBHOOK_SECRET_<AGENT>`, the five keys of the GitHub App (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_OWNER_LOGIN`, `GITHUB_OWNER_NAME`, `GITHUB_OWNER_EMAIL`), `CLOUDFLARE_BUILDS_READ_TOKEN`, and the sandbox keys for memory and keep days. Prove each one with `rg` on the name of its config field before you remove it.
5. These stay: `DATABASE_URL`, `DATA_DIR`, `PUBLIC_ORIGIN`, `LISTEN_HOST`, `LISTEN_PORT`, `TRUSTED_PEERS`, the three VAPID keys, and the four keys of the parked receive path (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_RELAY_QUEUE_ID`, `CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN`, `RELAY_POLL_SECONDS`). The key of the least free disk stays too: the file store of the hub reads `config.sandbox.minFreeDiskGb`. Keep its name, and give the field a place outside `sandbox` in the config.
6. A host whose env file still holds a removed key must start. Check how `loadConfig` treats a key that it does not know, and write the answer in the pull request. If it refuses one, it must not: the owner removes the keys from the vault after this pull request, not before.
7. The groups of `loadConfig` that name removed keys go.

The docs:

8. `docs/agents.md` goes. `README.md`, `docs/host.md`, `docs/criteria.md`, `docs/release.md`, `docs/desktop.md` and `docs/testing.md` lose each part about the agents in code: the agents folder, Podman, the sandbox image, the GitHub App and the relay setup as a need, the budgets, the mail, and the commands that issue 13 removed. `docs/host.md` keeps the backups, and says in one paragraph that the receive path for webhooks is parked and needs no setup.
9. Each spec of a part that is gone gets one status line at its top, "Removed with the agents in code (decision 0022).", and stays as a record. The list: read `docs/specs/` and mark each spec whose code issue 15 deleted. Do not delete a spec or a decision record.
10. Decision 0022 gets the status "Item 2 is built, apart from the drop of the tables (issue 17)."

The cut list:

11. `scripts/cut-list.ts`, `scripts/cut-list/`, `scripts/cut-list.test.ts` and its step in `scripts/preflight.ts` go: nothing is left to cut. Spec section 2 keeps its last numbers as a record.

## Why

A person who installs tiller reads a host page of 722 lines today, and most of it sets up parts that no longer exist. A key that nothing reads in the env file is a secret with no use.

## Files

The folders of item 1, `package.json`, `scripts/pack-check.ts`, `scripts/preflight.ts`, `.github/workflows/ci.yml`, `platform/config.ts`, `platform/config.test.ts`, `.env.example`, `AGENTS.md`, `README.md`, the files of `docs/` of items 8 to 10, the files of item 11.

## Acceptance check

- `rg -n "GITHUB_APP|PLAN_CEILING|SMTP_|TICKETS_API_TOKEN" --glob '!docs/specs/**' --glob '!docs/decisions/**'` finds only the list of old keys in `docs/host.md` and names in tests that are not keys of the service.
- A throwaway service starts with the `.env.example` of this pull request, filled with test values, and with the env file of before it.
- `bun scripts/pack-check.ts` passes, and the package holds no file of a removed folder.
- `rg -n "GitHub App" README.md docs/host.md` finds no line that names the App as a need.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. New, only if item 6 finds a refusal: "the service does not start after the update until the owner edits the vault". A config with a removed key loads.

To delete: the cases of `platform/config.test.ts` for the removed keys and groups, and `scripts/cut-list.test.ts`.

## Size

About 3,000 lines deleted without `examples/`, `sandbox/` and `skills/`, and about 300 changed.

## Dependencies

- Issues 14 and 15.
- The "config folder" and "hidden names" builds are merged: they change `platform/config.ts`, `examples/` and the docs.

## Steps for the owner, after the merge

1. Remove the unused keys from the deploy vault, and deploy (spec section 6, step 3). The pull request lists the keys. The deploy command lives outside this repository.
2. Keep the GitHub App at GitHub: its webhook feeds another subscriber. Set its Contents and Pull requests permissions to read-only, and give it a name that does not say "agents" (spec section 6, step 4): GitHub, Settings, Developer settings, GitHub Apps, the App, "Permissions & events" and "General". Never delete the App.

## Rollback

It changes no table. A service that goes back one version reads the keys that the vault still holds. So remove the keys from the vault only when no rollback past this pull request is planned.

## Changed from the plan

- Issue 14 waits for the owner, so `RUNS_API_TOKEN`, its routes, `tiller reminders` and their docs stay. The rest of item 4 for them is now item 6 of issue 14. `TICKETS_API_TOKEN` is gone with its mark in `platform/http/`, because no route took it.
- Item 6: `loadConfig` ignores a key that it does not know, because its schema drops it. Before this change it checked the value of each old key, so an old key with a bad value stopped the start. Now it does not. One trap was real: `CLOUDFLARE_ACCOUNT_ID` belonged to the relay group and to the build log group. A host can hold it with no relay, so that key alone turns no group on. A test holds it.
- The free disk key is `config.minFreeDiskGb`. Its name in the env stays `SANDBOX_MIN_FREE_DISK_GB`.
- `TILLER_AGENTS` left the schema and `.env.example`. `agentsFolder` stays for the one line that `tiller start` logs when that key or the folder is there. A later release can drop the line, `agentsFolder` and their test.
- `skills/` was also the target of the links `.agents/skills` and `.claude/skills`, and `.tiller/` held the run profile of this repository. They go too. `.github/dependabot.yml` loses its entry for the sandbox image.
- `.env.example` is in the package now. The install of `docs/host.md` copies it from there, because the starter project that held one is gone.
- `README.md` had the agents in code as its subject, so it is new, with a picture of a thread. `docs/criteria.md` keeps the rows whose test is still there. `docs/release.md` loses the live, sandbox, digest and event watcher checks. `docs/desktop.md` and `docs/automations.md` had nothing to remove.
- Three specs are gone in part only, and their status line says what stays: `SPEC.md`, the event watcher and the live run page. The reminders spec waits for issue 14.
- The install of `docs/host.md` was followed on a throwaway folder and database, with a user unit of systemd in place of the system one. Not run: `useradd`, `apt-get`, the reverse proxy, and the Podman section on real containers.
