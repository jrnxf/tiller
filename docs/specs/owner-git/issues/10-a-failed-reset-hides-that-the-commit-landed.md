# A failed reset after an owner commit does not say that the commit landed

Status: done in PR 932. Measured before the fix: a config that broke between `update-ref` and the reset gave "git cannot read the config of this folder.", and the commit had landed. The same PR covers an `update-ref` that throws after it wrote the ref, as on a time limit.

Spec: [the owner's git buttons](../spec.md), section 5.2, "The commit".

## What happens

After `update-ref` moves the branch, the owner commit runs `git reset` to put the committed files in the index (`runner/github/commit.ts:382-398`). When the reset ends with a code that is not 0, the owner reads "The commit landed, but git could not update the index afterward. Run git status in a terminal." (`:399-403`).

When the reset throws, the owner does not get that text. For example, a reset that passes the time limit of 10s (`runner/github/git.ts:34` and `:284`) throws a `GitError`. The catch of `ownerCommit` then returns its text, "git took more than 10s and stopped." (`runner/github/commit.ts:201-209`). The commit landed, but the text does not say so. `git status` then shows the committed file as deleted in the index and as untracked.

## What to do

1. In `commit`, catch each error of the reset step, and return the "commit landed" text.
2. Keep the texts of the steps before `update-ref` as they are.

## Acceptance check

- A reset that throws gives the "commit landed" text.
- An error before `update-ref` gives its own text, as today.
- `bun preflight` passes.

## Tests

One runner test, bug name "a reset that times out after an owner commit hides that the commit landed". It fakes a git that waits on `reset`, through a `mock.module` of `runner/system/tools.ts`.

## Dependencies

Issues 08 and 09 change the same file (`runner/github/commit.ts`). Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- The reset and its text for a code that is not 0: read, runner/github/commit.ts:382-403 on origin/main 195be5f48.
- The time limit of 10s and its text: read, LOCAL_LIMIT_MS at runner/github/git.ts:34 and the throw at :284 on origin/main 195be5f48.
- The catch of ownerCommit returns the text of a GitError: read, runner/github/commit.ts:201-209 on origin/main 195be5f48.
- A reset that passes the time limit gives "git took more than 10s and stopped." after about 10.5s, HEAD moved, and git status showed "D  b.txt" and "?? b.txt": measured, git 2.54.0 on a Mac, a fake git that waits 15s on reset, on origin/main e20a5f505. runner/github/commit.ts and runner/github/git.ts are the same on 195be5f48 (read).
- A reset that ends with code 129 gives the "commit landed" text: measured, the same run.
-->
