# The setup of a new worktree

Status: built.

Wave 9. Spec: [the runner](../spec.md), rule 9, sections 5.11 and 5.12 ("The setup of a new worktree"). Thread screens: [the screens of a thread](../../thread-screens/spec.md), section 5.13 (the trust step).

A new worktree has no ignored files, such as `.env`, and no installed packages. This issue copies the ignored files that the repository lists, and runs the setup script of the repository, after the owner approved that script.

## What

1. **The copy list.** The runner reads `.worktreeinclude` at the root of the main checkout. It is the file of Claude Code, the Codex app, Conductor and Orca, so a repository that has one works the same here.
   - The syntax is the syntax of `.gitignore`. The runner copies a file only when it matches a pattern and git ignores it, as Claude Code and Conductor do. It has no default pattern.
   - The runner lists the files with `git ls-files -z --others --ignored --exclude-from=.worktreeinclude` in the main checkout, and keeps each path that `git check-ignore -z --stdin` names. Each git call takes `SAFE_CONFIG` (`runner/github/git.ts`), so no hook and no file system monitor runs. `ls-files` and `check-ignore` run no filter. The copy list runs no code.
   - The limits are those of Orca: a list file of 256 KiB at most, and 2 GiB and 50,000 entries for each worktree. Over a limit, the runner copies nothing and logs why.
2. **The copy is safe.**
   - The runner skips a source that is a symbolic link, or that is under one. The real path of the source must be the real path of the main checkout plus the relative path. Codex "skips source symlinks and won't overwrite files that already exist".
   - The real path of the folder of each destination must be inside the worktree, so a tracked link to a folder cannot send a write outside it.
   - The runner opens each destination with `O_CREAT | O_EXCL | O_NOFOLLOW`. It never writes over a file. It keeps the mode bits `0o777` of the source and drops the others.
3. **The setup script.** The runner reads `.tiller/worktree.jsonc` in the main checkout. It reads no file of the old project folder (tiller identifiers spec, section 5.8).

   ```jsonc
   {
     "$schema": "https://raw.githubusercontent.com/jrnxf/tiller/main/schemas/worktree.v1.schema.json",
     "version": 1,
     // The steps run in order, in the new worktree. A step that fails stops the rest.
     "setup": [{ "name": "install", "run": ["bun", "install"] }],
     "setupSec": 600,
   }
   ```

   - Each step is an argv list, as `check` of the run profile is. No shell runs unless the repository writes `["sh", "-c", "..."]`.
   - The working folder is the worktree. `PATH` is `trustedPath()`. The environment gets `TILLER_ROOT_PATH` (the main checkout), `TILLER_WORKTREE_PATH` and `TILLER_BRANCH`, as Conductor, Orca and Emdash give the root path.
   - The output of each step goes to a log in the data folder, one file for each thread.
   - `setupSec` is the limit of all steps together, 600 by default. That is the platform default and maximum of `commandSec`, the time of one command in the run profile (`platform/profile/limits.ts:32`, run profile spec section 3.4). At the limit, the runner stops the process group.
4. **The time of the setup.** The runner makes the worktree, then copies the files. Both end before the first turn. Then the setup steps run in the background, and the first turn starts at once. This is the default of each product checked that states one (section "The time of the setup").
   - The `worktree` of the summary gets an optional `setup`: `running`, `done`, `failed` or `skipped` (no file, or no approval). The app shows it on the place pill.
   - A failed step stops the rest of the steps. The thread runs on.
   - An archive or a delete of the thread stops a setup that runs, with its process group.
5. **The approval, by hash.** The owner decided this on 2026-12-23 (choice 1).
   - The runner keeps the SHA-256 of the approved setup steps in the row of the repository (`setup_hash` in `repositories`). The hash covers `setup` and `setupSec` in their parsed form, so a change of a comment asks for nothing.
   - A setup with no approved hash, or with another hash, does not run. The copy still runs.
   - The list item of `GET /v1/repositories` gets `setup`: null with no file, else `{hash, steps, approved}`.
   - `PATCH /v1/repositories/:id` gets an optional `setup`: the hash to approve. The runner refuses a hash that is not the hash of the file now. Only the socket sets it (spec rule 9).
   - The trust dialog shows the steps when the file exists. "Trust and start" approves them with the mark. A setup with a new hash gets the dialog "Run this setup script?" before the next thread in that repository.
   - From the phone, a thread starts with no setup. The phone shows the line "Approve the setup script on the Mac first" on that repository.
6. **The other starts of a worktree.** A child worktree (issue 13) and an unarchive (issue 14) get the copy and the setup too. Issue 14 keeps no ignored file, so an unarchive needs both.

## Why

A thread in a new worktree fails at its first test with no `.env` and no packages. 9 of the 13 products that the specs name ship worktree setup, by a read of their docs on 2026-12-23: Conductor, Orca, Emdash, the Codex app, Vibe Kanban, Cursor, T3 Code, Paradev (once Superset) and Claude Code. That read found none in the other 4: Zed, OpenCode, Gemini CLI and Happy. The first 6 of the 9 ship both a copy list and a setup script. A script alone can copy `.env` only when the product tells it where the main checkout is, and the copy list runs no code.

The approval is by hash because an agent can write `.tiller/worktree.jsonc` in the main checkout. Claude Code does not protect that path (issue 26), and the Codex and ACP drivers have no deny rule at all (issue 24). The script runs outside each sandbox, as the runner user, so a script that an agent wrote must not run with no look from the owner. Orca gates the commands of its repository file: "A valid file does not bypass Orca's command approval." Conductor keeps its scripts "in each person's Conductor, not in the repository". The run profile of the host is approved by its content too (run profile spec, section 3.2).

## The owner's decisions

The owner took the recommended option of both choices on 2026-12-23. The table keeps the other options and what competitors do, as the record of why.

| Choice | Decided | Other options | What competitors do |
| --- | --- | --- | --- |
| 1. Who approves the script | Approve the exact steps by hash. A change asks again | The trust mark of the folder covers the script. No migration and no new dialog, but each edit of the file runs with no look | Orca: an approval of each command of `orca.yaml`, with saved trust. T3 Code: "requires approval" for `worktreeLayout` commands. Conductor: no script in the repository. Claude Code: the trust of the folder, and no setup script. Codex app and Emdash: not stated |
| 3. Where the script is set | `.tiller/worktree.jsonc` | A key in the run profile (`.tiller/profile.jsonc` today). `platform/profile/schema.ts` reads the profile with `strictObject`, so a new key needs a new profile version, and the host approves the profile in its own flow | Conductor: the app settings. Orca: `orca.yaml`. Emdash: `.emdash.json`. Codex app: the `.codex` folder. T3 Code: `t3.json` |

## The time of the setup

The repository rule is to follow what most comparable products do. The default of each product checked on 2026-12-23:

| Product | Default | Source |
| --- | --- | --- |
| Orca | Start at once: `setupAgentStartupPolicy` is "`start-immediately`" when it is not set. "`wait-for-setup` waits for successful setup before agent startup" is the other value | [orca.yaml](https://orca.dev/docs/model/orca-yaml) |
| T3 Code | Start at once: "`true` (default) starts the agent immediately; `false` waits for the script to finish first" | [t3.json](https://github.com/pingdotgg/t3code/blob/main/docs/user/t3-json.md) |
| Conductor | Not stated. The script runs "After Conductor creates a workspace" | [scripts](https://www.conductor.build/docs/reference/scripts) |
| Codex app | Not stated. "Setup scripts run automatically when Codex creates a new worktree at the start of a new chat" | [local environments](https://learn.chatgpt.com/codex/environments/local-environment) |
| Emdash | Not stated. "Setup and run follow the project's auto-run settings" | [project config](https://emdash.com/docs/project-config) |
| Claude Code | No setup script | [worktrees](https://code.claude.com/docs/en/worktrees) |

2 products start at once, and none states a default that waits. So the first turn starts at once.

The option that lost: the first turn waits for the setup. An agent that runs a test before `bun install` ends fails for a reason that is not real. Orca and T3 Code offer the wait as a setting. A later issue can add `"wait": true` to `.tiller/worktree.jsonc`.

## Acceptance check

- A new worktree has each file of the main checkout that `.worktreeinclude` names and git ignores, and no other file.
- A listed link to a file outside the main checkout is not copied. A tracked link to a folder outside the worktree gets no write.
- An approved setup runs in the worktree with `TILLER_ROOT_PATH`, and its log holds its output. The first turn starts before the setup ends, and the summary shows `setup` as `running`, then `done` or `failed`.
- A changed `.tiller/worktree.jsonc` does not run until the owner approves its new hash on the Mac.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a worktree copy follows a symbolic link out of the main checkout": a listed link to a file outside, and a tracked link to a folder outside in the destination.
2. "a changed setup script runs with no new approval".
3. "the first turn of a worktree thread starts before the copy ends, or waits for the setup script".

## Files

New: `runner/worktrees/include.ts` (the copy), `runner/worktrees/setup.ts` (the file, the approval check, the steps and the log), `schemas/worktree.v1.schema.json`. Changed: `runner/worktrees/place.ts` (issue 13), `runner/repositories/list.ts` (issue 12), `runner/store/schema.ts` and `runner/store/migrate.ts` (`setup_hash`), `runner/server/server.ts` (the `setup` of `PATCH`), `chat/protocol/repositories.ts` (issue 12), `chat/protocol/thread.ts` (`setup` in the `worktree` of the summary), `web/src/routes/protocol-new-thread.tsx` (the dialogs). `runner/thread/host.ts` needs no change: the steps run inside the place of issue 13.

## Dependencies

Inside this spec: issue 12 (the repository list) and issue 13 (the worktree place). Issue 14 calls the copy and the setup at an unarchive. Across specs: thread screens issue 12 (the trust step on the runner's mark).

## What it does not do

- A run script or a teardown script. Orca has `scripts.archive`, Emdash has `run` and `teardown`, and Conductor has an archive script. A later issue.
- A default copy pattern, such as the `.env*` of Conductor.
- A setting in the app for the copy list or the script.
- A wait for the setup before the first turn (section "The time of the setup").

## Notes from the build

- The setup state (running, done, failed, skipped) lives in the memory of the runner. A restart of the runner loses it. The log in `setup-logs/` keeps the record.
- The app does not send `worktree` in `thread.create` yet. So the setup dialog asks about a script that only a child thread (`worktree: true`) or an unarchive runs today.
- Through the hub, the app has no repository list (thread screens spec 5.14). So the phone line about the setup shows only on the socket.
