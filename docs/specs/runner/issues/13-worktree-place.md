# The worktree place

Status: built.

Wave 7. Spec: [the runner](../spec.md), rule 4, sections 5.12 and 5.16, the owner's pick of question 7.3 (section 6, the picks of the second round), and the reversible picks of the second round (items 6 to 8). Tools: [tools for threads](../../thread-tools/spec.md), section 6, item 3.

## What

1. The protocol additions of spec section 5.15 that this issue needs, in `chat/protocol/`:
   - `thread.create` gets optional `worktree: {branch?, base?}` (`chat/protocol/commands.ts`).
   - The place gets optional `worktree: {main, base}` (`threadPlaceSchema` in `chat/protocol/schema.ts`).
   - The summary gets optional `worktree: {changed, ahead, removed}` (`chat/protocol/thread.ts`).
   - The refusal code `not_a_repository`, and the `result` subtype `worktree_failed`.
2. The table `worktrees` of spec section 5.16, in `runner/store/schema.ts`, with a new schema version in `runner/store/migrate.ts`. A `thread.delete` removes its row in the same transaction.
3. A module `runner/worktrees/` that runs git for the thread host. Each call runs `git` with the `PATH` of the owner's shell (`runner/launchd/shell-path.ts`), and with a time limit.
4. The steps of spec section 5.12, "What the runner does", in the thread host. They run before the thread host calls `start` of the driver for the first turn. The driver makes nothing (spec rule 4).
   - The folder of the place must be in a git repository and trusted (issue 12). Otherwise refuse `thread.create` with `not_a_repository` or `folder_untrusted`.
   - The base: `git fetch origin <default branch>` with a limit of 30s, then `origin/<default branch>`. With no `origin`, or when the fetch fails, the local default branch.
   - The branch: `tiller/<slug>-<4 hex>`, from the first line of the first message.
   - From the main checkout: `git worktree add -b <branch> <folder> <base>` for a new branch. A given `branch` that exists and is not checked out elsewhere gets `git worktree add <folder> <branch>`, with no `-b`. The folder is `~/.tiller/worktrees/<repository name>/<branch slug>`, the owner's pick of question 7.3.
   - `thread.start` holds the new folder, the branch and `worktree: {main, base}`. A folder inside the repository maps to the same folder inside the worktree.
   - A failed step ends the first turn with a `result` of the status `error` and the subtype `worktree_failed`, with the last line of git in its message. `turn.retry` runs the steps again.
5. The trust of a worktree. `trusted(folder)` of issue 12 also gives true for the folder of a row of `worktrees` whose main checkout is trusted.
6. The Claude driver passes the worktree as `cwd`, and the main checkout as `projectConfigRoot` (spec section 2).
7. The changes of a worktree. At the end of each turn, the thread host reads `git status --porcelain` and the count of commits ahead of the upstream branch (null with no upstream). The summary gets `worktree: {changed, ahead, removed}`. `removed` stays false in this issue. Issue 14 sets it.
8. The child worktree. The tool `thread.start` (`runner/tools/thread.ts`) gets an optional input `worktree`, a boolean. With true, the child gets a worktree of its own, with the HEAD commit of the parent as its base.

## Why

Two threads of one repository change the same files when they share one folder. A worktree for each thread fixes that, as Conductor, Superset, Emdash and Vibe Kanban do (spec section 2). `projectConfigRoot` keeps the hooks, the permissions and the `.mcp.json` of the session on the main checkout that the owner trusted, not on the branch. This issue also closes the "commits to push" gap of thread screens section 5.14, and the child worktree gap of tools spec section 10.

## Acceptance check

- A thread with `worktree` runs in a new worktree on a new branch from the base, with the main checkout as `projectConfigRoot` (spec section 9, item 11).
- A thread with no `worktree` runs in the folder of its place, as before.
- `thread.create` with `worktree` in a folder that is not a git repository is refused with `not_a_repository`. In a folder that is not trusted, it is refused with `folder_untrusted`.
- A fetch that fails falls back to the local default branch, and the thread starts.
- A worktree whose `git worktree add` fails ends the first turn with `worktree_failed`, and `turn.retry` makes it.
- A child with `worktree: true` starts from the HEAD of its parent, and sees a commit that the parent made.
- The summary of a worktree thread gives the count of changed files and of commits to push after a turn.
- `bun preflight` passes.

The tests use a real git in a temporary folder, with a bare repository as `origin`. They use the fake driver, and check the `cwd` and the `projectConfigRoot` that the Claude driver passes with the fake SDK.

## Tests

1. "a worktree thread runs its hooks from the branch, not from the main checkout"
2. "a worktree of a repository that the owner never trusted starts"
3. "a thread with a worktree changes the files of the main checkout"
4. "a child worktree misses the work of its parent"

## Files

New: `runner/worktrees/git.ts`, `runner/worktrees/place.ts`. Changed: `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/thread/host.ts`, `runner/core/core.ts` and `runner/core/list.ts` (the summary), `runner/repositories/list.ts` (issue 12), `runner/drivers/claude/driver.ts`, `runner/main.ts` (the `cwd` of a thread), `runner/tools/thread.ts`, `chat/protocol/commands.ts`, `chat/protocol/schema.ts`, `chat/protocol/thread.ts`.

## Dependencies

Inside this spec: issue 12 (the trust mark). Issue 14 builds the lifetime of a worktree on this issue.

Across specs: tools issue 03 (the tool `thread.start`, built). The default of the app, when it sends `worktree`, belongs to the thread screens spec. The place pill belongs to the thread screens spec too.

## What it does not do

- The archive, the unarchive, the delete of a worktree and a worktree removed by hand: issue 14.
- A setting that changes the root for new worktrees. The `worktrees` table keeps the folder of each worktree, so a later setting moves no worktree that exists (spec section 5.12).
- A setup script and a copy of ignored files such as `.env` into a new worktree: [issue 30](30-worktree-setup.md).
- The full diff of a worktree: the spec of the review of changes.
