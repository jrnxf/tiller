# The watch of pull requests

Status: built in PR 525.

Wave 2. Spec: [tools for threads](../spec.md), sections 5.9 and 5.12, rule 7, and section 6, items 4 and 9.

## What

1. `runner/github/`: a client that runs `gh` with the `PATH` of the owner's shell, with a time limit. It parses the JSON and maps the errors (no sign-in, not found, rate limit) to plain sentences. A fake client for the tests.
2. The `pull_requests` table in `runner/store/schema.ts`, with a migration, written with Drizzle (AGENTS.md). A delete of a thread removes its rows in the same transaction.
3. The sign-in check: `gh auth status` at start and every 10m. `GET /v1/info` carries `github`.
4. The link by branch: an open pull request whose head is the branch of the place of a thread that is not a child. Each link writes a `pr.link` entry with `by: branch`.
5. The watch loop: one `gh api graphql` query for each linked open pull request. The pace: 30s while a check runs or a window shows the thread, 5m else, and the link by branch looks at 30s while the thread has a live turn or a window shows it, else at 5m, one last read after a merge or a close.
6. The summary of the thread carries `pullRequests`, in the shape of issue 01.
7. Measure the point cost of the query with `rateLimit { cost }` on a real pull request. Write the number in the spec, section 5.9, and change the pace if ten pull requests at 30s pass a quarter of the limit.
8. The panel shows "Sign in to GitHub with `gh auth login` on this Mac" when `github` is `signed_out`.
9. `repository` is a bare string on the wire. The handler checks it against a strict `owner/name` pattern and passes it after `--` to `gh`.

## Why

The panel and the state pill wait for this data (thread screens 5.14). The owner picked `gh` with the owner's sign-in (spec section 7.2), as Conductor and Claude Code desktop do. The runner never stores, logs or shows a GitHub token.

## Acceptance check

- On a real repository, a pull request opened with `gh pr create` in a thread shows in the panel within 30s while a window shows the thread, with its checks.
- With `gh` signed out (a fake client), the panel shows the sign-in line and no pull request.
- The measured point cost is in the spec.
- `bun preflight` passes.

## Tests

1. "a thread whose branch has a pull request shows none in the summary"
2. "a child thread gets the pull request of its parent's branch"
3. "a delete of a thread leaves its pull request rows"
4. "a gh call that hangs stops the watch for every thread"

The review of PR 525 added four:

5. "two threads in one folder do not both get the pull request of its branch"
6. "a gh call whose child holds its output ends at the time limit"
7. "a pull request that opens again after a close reads open"
8. "a link by branch leaves the last time of an idle thread"

## Files

New: `runner/github/`, `runner/watch/`. Changed: `runner/store/schema.ts`, a new migration in `runner/store/`, `runner/main.ts`, `runner/server/server.ts` (`/v1/info`), the summary code in `runner/core/list.ts`. One line in `web/src/components/thread/thread-panel.tsx` for the sign-in line.

The other build of the Mac app works on `thread-panel.tsx` now. Keep the panel change to the sign-in line.

## Dependencies

Issue 01 (`pr.link`, `pullRequests`, `github`).

## What the build changed

- The branch of a thread is the branch that its folder has now, read with `git symbolic-ref` at each look, not `place.branch`. The app does not set `place.branch`, and an agent often makes a new branch before `gh pr create`. The repository is `place.repository` when it matches the strict pattern, else the GitHub repository of the `origin` remote of the folder.
- The link by branch skips the default branch of the repository, a pull request from a fork, and an archived thread.
- The `pr.link` entry and the `pull_requests` row are one step of the thread lane, written by the new `link` of `runner/thread/host.ts`. So the log and the row never disagree after a crash.
- The summary code is in `runner/core/core.ts` (`summaryOf`), not `runner/core/list.ts`. The migration is version 3 in `runner/store/migrate.ts`. The fake `gh` is `runner/github/fake-gh.ts`: a real program that the real client runs, so the tests prove the arguments and the time limit too.
- The row keeps the read in the shape of the client, not the raw GitHub answer, and a `linked_at` column for the order of the panel. The `settings` table of spec 5.12, the fixer, and the limit of tries wait for the auto-fix issue.
- The sign-in check is `gh auth status --hostname github.com --active`, and only its exit code counts (gap 19 of the plan).
- At most 4 `gh` calls run at once. A rate limit stops the reads for 5m.
- The child test and the hang test run on the watch, not on the core, as `thread.start` does not carry `parent` yet (the child thread tools issue adds it).
- The panel also says "Install the GitHub CLI (gh) on this Mac." when `github` is `missing` (spec 5.9).
- Measured: each query costs 1 point (`rateLimit { cost }` on a private scratch repository, 2026-12-21), and a read takes 0.6s to 0.9s. The pace stays.

The review of PR 525 changed:

- A link by branch never takes a pull request that a thread holds. The store checks it in the transaction of the link, so two threads in one folder never show one pull request (spec 6.9).
- The look of a branch runs only while a turn runs (at 30s) and once after a turn, not for an idle thread or a thread that a window shows (item 5 above). One find of a repository and a branch serves each look of a tick. Spec 5.9 has the cost of the finds.
- A find of a pull request that the thread has as merged or closed reads it once more, so a pull request that opened again reads open.
- A closed pull request of a thread that is not archived is read at the 5m pace, with no window and no turn, so a pull request that the owner opens again on github.com reads open. Only the 20 newest closed links get this read (`MAX_CLOSED_READS`), so the cost stays under 240 points an hour. A merged one is read no more. A look that gets no answer is tried again every 5m.
- The app reads `GET /v1/info` again after each `live` frame of the list stream, as the runner sends the `info` frame to open streams only.
- A `pr.link` entry by branch leaves `lastAt` of the thread, and carries the id of the turn that runs, if one runs. The row and the entry keep the repository in lower case.
- Each `gh` and `git` call runs in a process group of its own, and the time limit kills the group. A child that holds the output pipe no longer holds a slot.
- The first `GET /v1/info` waits up to 3s for the first sign-in check. A later change of the sign-in sends an `info` frame on the list stream (protocol spec 5.8), and the app reads the info again.
