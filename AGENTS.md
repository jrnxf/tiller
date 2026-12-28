# agents

- Tests: add one only for a critical flow or a bug you can name. Simple UI tests have a very high bar. Read `docs/testing.md` before you add or change a test.
- Browser tests: score a new one from 1 to 100 for its value before you add it. Under 60, do not add it.
- UI text: write an abbreviated time with no space between the number and the unit (`12s`, `18m`, `2d`).
- Database: write each query with Drizzle, in `platform/db/` for the service (`db.orm`, awaited through `run()` of `platform/db/pool`) and in `runner/store/` for the runner (through `run()` of `runner/store/run`). A raw `.query()` call fails the `tiller/no-raw-sql` lint rule. A PRAGMA through `exec` does not. Keep raw SQL only where Drizzle cannot write the query, with an `oxlint-disable-next-line tiller/no-raw-sql -- <reason>` comment. Tests may use raw SQL.
- Shared code: pure code that more than one of `platform/`, `runner/` and `web/` reads goes in `shared/<area>/`. It imports only `shared/` by a relative path, npm packages and the chat doors (lint checks it). The web app imports it as `@shared/<area>/<file>`. The service and the runner use a relative path, because the package ships no `tsconfig.json`.
- Product behavior: follow what most comparable products do (for example, Claude Code sends a queued message after a cancel). The current app's behavior is not a reason, because the owner does not use it.
- Users: the owner is the only user today. Add no waiting period, migration period or compatibility layer for other users. Still design for a wider audience.
- Never give the owner a phone task (a manual phone or Safari pass). Run the check yourself, or say that no automated check exists.
- Stable ids: when you touch a command or a panel, give it a stable logical id in code if it has none, in the form of the ids in `web/src/lib/keys.ts` (`new-thread`). No app code may depend on a DOM selector of another part (`docs/decisions/0017-mod-code-stays-out-of-the-page.md`).

## Pre-commit

Run `bun preflight` before each commit. It runs lint, format check, typecheck and the tests in parallel, then the package check and the browser tests. Do not commit while it fails. Fix the issues first. CI runs the same checks, one `bun preflight --group` in each job, at the same time.

`bun preflight` does not start Electron. After a change in `desktop/`, or in the web UI that the shell loads, run `bun run test:desktop` too: the hidden Electron check of the shell. No window shows. CI runs it in the `desktop` job.

`bun run desktop:package` makes a local `.app` in `build/desktop/` (Mac only, about 2m with the runner binary, 7s with `--no-runner`). To run the hidden check on it, set `TILLER_DESKTOP_APP` to the executable in `tiller.app/Contents/MacOS/`.

## Lint and format

- Format with `bun run format` (oxfmt). Never run prettier: it reflows files into a different style.
- Lint rules with few findings are errors. The `--max-warnings` cap in the `lint` script covers only the large warning groups. New code must not add warnings. When you remove some, lower the cap.
- A disable comment names the rule and gives a reason: `// oxlint-disable-next-line <plugin>/<rule> -- <reason>`. A disable comment that no longer matches a finding fails lint.
- The rules of this repository (`tiller/*`) live in `scripts/lint/tiller-plugin.ts`.

## TypeScript style

- Use `type`, not `interface`.
- Never use non-null assertions (`x!`). Narrow, use `??`, or return early.
- Use `Boolean(value)`, not `!!value`.

## Add an environment variable

The service reads all config and secrets from its environment, and nothing else.

1. Add the key to the `schema` in `platform/config.ts`, with a type and a default or `.optional()`. If the key works only with others (as the push keys do), add a group list and put it in the group loop of `loadConfig`.
2. Add the key to `.env.example`, with an empty value and a comment that says what it does and where the value comes from.
3. If the key changes the host setup, update `docs/host.md` in the same change.
4. Never edit the env file on the host by hand. The deploy tooling writes it from an encrypted vault outside this repo, so the next deploy removes a hand edit.
5. To set the value on the host, ask the owner to add the key to the deploy vault and to deploy again. Never ask for a secret value in chat, and never put one in a commit, a PR or a log.
