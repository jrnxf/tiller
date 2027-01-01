# A file whose name starts with `-` shows in the changes list, but the owner commit refuses it

Status: done in the PR of branch `fix/commit-dash-file`, with choice 1. Found in a review of `runner/github/commit.ts` after PR 850.

The reason for choice 1: git commits such a file, and the commit gives the names on stdin. Two calls give names as arguments, and both put them after `--`: the staged removals of the commit, and the draft of the message. So the tests use names that are options of git, not a proof that no name is an argument. One call needed a fix: `git diff --no-index` in the draft read a file named `-` from stdin.

Spec: [the owner's git buttons](../spec.md), section 5.2, "The commit".

## What happens

The path check of the owner commit refuses a ticked path that starts with `-` (`pathProblem`, `runner/github/commit.ts:73`). Its text is "A ticked path is outside the work tree: <path>." (`:76`). For a file such as `-x.txt` at the top of the work tree, that text is false: the file is inside the work tree.

The changes list shows such a file as a normal row, with no mark. So the owner can tick a row that the commit then refuses. A file in a folder, such as `sub/-y.txt`, commits.

The commit dialog of the Mac sends `git.commit` (issue 05), so the owner sees this.

## What to do

Decide with the owner between two choices:

1. Remove the check. First add its own proof: a test that no ticked name reaches a git argument. Remove the check only when that test is in place.
2. Keep the check. Give it a text that is true for such a file, and mark such a row in the changes list, so that the owner knows before the tick.

Say the choice and its reason in the pull request.

## Acceptance check

- Choice 1: the test that no ticked name reaches a git argument passes, and a top-level `-x.txt` commits.
- Choice 2: a top-level `-x.txt` gets a true refusal text, and its row in the changes list shows the mark.
- `bun preflight` passes.

## Tests

One runner test, bug name "a top-level name that starts with a dash is refused as outside the work tree". Choice 1 also adds the test that no ticked name reaches a git argument.

## Dependencies

Issues 09 and 10 change the same file (`runner/github/commit.ts`). Choice 2 also changes the changes list (`runner/thread/changes.ts` and `web/src/components/thread/thread-panel.tsx`). Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- pathProblem refuses a path that starts with "-": read, runner/github/commit.ts:73 on origin/main 195be5f48.
- The refusal text "A ticked path is outside the work tree": read, runner/github/commit.ts:76 on origin/main 195be5f48.
- A top-level -x.txt shows as a normal row with no mark in both views, and its commit gives the "outside the work tree" text: measured, git 2.54.0 on a Mac, on origin/main e20a5f505. runner/github/commit.ts and runner/thread/changes.ts outside noFilters are the same on 195be5f48 (read).
- sub/-y.txt commits: measured, the same run.
- No screen sends git.commit: read, only web/src/api/fake-source/thread.ts:495 handles it, on origin/main 195be5f48. Issue 05 says "Status: not built." (read).
-->
