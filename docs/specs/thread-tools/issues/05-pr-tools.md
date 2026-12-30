# The pull request tools

Status: built in PR 535. Item 7 is built in PR 532 (the child steps).

Wave 3. Spec: [tools for threads](../spec.md), section 5.5, and section 6, item 6.

## What

1. `pr.open`, `pr.link`, `pr.read`, `pr.check_log` and `pr.update` in `runner/tools/pr.ts`, on the `gh` client of issue 04.
2. `pr.open` pushes the branch of the place with `git push` and the `gh` login of the runner user, then runs `gh pr create`. It refuses the default branch and a branch with no commit ahead of the base. It links the new pull request with `by: tool` and asks the watch for a read at once.
3. `pr.link` refuses a pull request of another repository than the place.
4. `pr.check_log` returns the last 300 lines of `gh run view --log-failed`.
5. `pr.update` edits the title and the body, and runs `gh pr ready` when `ready` is true.
6. The `pr` path of the tool server lists these tools. A `gh` error comes back as an MCP error result with a plain sentence.
7. The screens show "Opened #421" at the place of the `pr.link` entry in the turn. Built in PR 532 (the build plan moved it to the child steps task).
8. `repository` is a bare string on the wire. The handler checks it against a strict `owner/name` pattern and passes it after `--` to `gh`.

## As built

- Items 1 to 6 and 8 are in `runner/tools/pr.ts`, the `gh` client (`runner/github/client.ts`) and `runner/github/git.ts`. The `pr` tools reach the core through `pulls` of the tool runner.
- `pr.open` links with `by: open` (owner pick 4 of the build plan), not `by: tool`. `pr.link` links with `by: link`.
- `pr.open` checks the origin URL against the place and records the branch, commit and common git directory. It lists remote branches, fetches the base, counts commits ahead and pushes `<sha>:refs/heads/<branch>` in a temporary bare repository. It removes that repository before setting the upstream in the folder. If setting the upstream fails, it still opens and links the pull request and returns a warning.
- The agent can edit the folder even while `pr.open` runs. The network calls use only the checked URL, the `gh` login of the runner user and the folder's objects. They ignore the global and the system git config (runner issue 31), and the folder's config, hooks and promisor remotes. A missing object fails the push. Git output that exceeds the limit fails the check.
  - The folder must have its own `.git` directory or an entry in an outside clone's `worktrees` directory that points back to the folder. The temporary repository borrows loose objects and packs through a private directory without `info/alternates`. It skips alternate refs during fetch.
  - The tool still refuses explicit local push URLs and URL rewrites to avoid surprising the owner. It reads NUL-separated names and scopes.
  - Each git call has `core.hooksPath=/dev/null` and `--no-lazy-fetch`. The push has `--no-verify`. The owner runs hooks with a push in Bash, which asks for approval.
  - The tool refuses an existing remote branch unless the folder tracks it or its tip already matches the commit to push. The agent can set that upstream. A push can only add commits because it never forces.
  - The end of the calling turn stops git and `gh pr create`.
- `repository` comes from the place, never from the agent. Each text of the agent goes to `gh` after `=` of its flag (`--title=...`), a body through stdin (`--body-file=-`), and a branch only after the strict branch pattern. `--repo` names `github.com`, so `GH_HOST` does not move a call.
- A `gh` or git error comes back as a sentence of the runner, never the output of `gh` or git: a remote URL in that output can hold a token.
- `pr.open`, `pr.link` and `pr.update` change something, so the narrowest mode refuses them, as the `thread` tools do. `pr.read` and `pr.check_log` only read.
- `pr.check_log` reads the job of the failed check run (`gh run view --job=<id> --log-failed`). GitHub gives that log only after the whole run ends, and the tool says so. The runner holds only the last 1 MB of the log, and cuts each line at 2,000 characters, with a `cut` note.
- The real run is the recording `tests/fixtures/sdk/pr-tools.jsonl` (`scripts/record-sdk.ts pr-tools`), on a private scratch repository.

## Why

An agent must open and read the pull request of its work through the runner, so the link lands on the thread at once and the watch reads it. The tools follow the names and inputs of T3 Code and Claude Code desktop.

## Acceptance check

- One real run on a test repository opens a draft pull request with `pr.open`, reads it with `pr.read` and marks it ready with `pr.update`. The panel shows it within 60s. Record the run for a replay.
- `pr.open` on the default branch returns the sentence that tells the agent to make a branch.
- `bun preflight` passes.

## Tests

1. "pr.open on the default branch pushes to it"
2. "pr.link takes a pull request of another repository"
3. "pr.open pushes to another repository through a pushurl of the folder"
4. "pr.open pushes to another repository through a pushInsteadOf of the folder"
5. "pr.open runs a pre-push hook that the agent wrote"
6. "pr.open moves a branch of the remote that is not the default one"
7. "a huge failed log fills the memory of the runner"
8. "a lazy fetch runs a program of the agent during the push"
9. "a cut list of push urls hides a push to another repository"
10. "a tab in a config subsection hides a key from the check"
11. "pr.open runs the SSH command of the folder"
12. "pr.open pushes a branch of a repository outside the folder"
13. "pr.open pushes objects of a repository outside the folder through alternates"
14. "pr.open refuses a worktree made with git worktree add"
15. "a failed upstream after a push blocks the pull request for good"
16. "pr.open cannot retry a push already at HEAD without an upstream"

## Files

New: `runner/tools/pr.ts`, `runner/github/git.ts`. Changed: `runner/github/fake-gh.ts` (the failed log), `runner/tools/index.ts` (the list of the `pr` path), `runner/tools/tool.ts`, `runner/core/core.ts`, `runner/github/client.ts`, `runner/github/limited.ts`. "Opened #421" in `chat/client/thread-turns.ts` is in PR 532.

## Dependencies

Issue 02 (the tool server). Issue 04 (the `gh` client and the table).
