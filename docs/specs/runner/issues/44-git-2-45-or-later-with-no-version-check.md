# The runner needs git 2.45 or later, but checks no version

Status: done in PR 940. Measured before the fix with a fake git that reports 2.39.5 and exits 129 on `--no-lazy-fetch`: the owner commit gave "The owner commit failed. Look at the changes again."

Spec: [the runner](../spec.md). No section names a lowest git version.

## What happens

The git calls of `runner/github/git.ts`, `runner/thread/changes.ts`, `runner/files/file-list.ts` and `runner/watch/branch.ts` start with `SAFE_CONFIG`. Its first item is `--no-lazy-fetch` (`runner/github/git.ts:50-51`). Git 2.45.0 added that option. So the owner commit, the changes view, the file list and the branch watch need git 2.45 or later.

An older git refuses an unknown option with code 129. The owner then reads texts that do not name the cause:

- The owner commit says "The owner commit failed. Look at the changes again."
- The read of the changes fails with "git config ended with code 129."

No code in `runner/` reads the git version. No doc names a lowest git version.

The reset of the owner commit (`--pathspec-from-file`) needs git 2.25 or later. The floor of 2.45 covers it.

## What to do

1. Read `git --version` once, at start or at the first git call.
2. When the version is older than 2.45, refuse each call that takes `SAFE_CONFIG` with one text that names 2.45 as the lowest version.
3. Write the lowest version in the runner spec, and in the docs that tell the owner what to install.

## Acceptance check

- A git that reports a version older than 2.45 gives a text that names 2.45, in the owner commit and in the changes view.
- Git 2.45 and later work as today.
- `bun preflight` passes.

## Tests

One runner test, bug name "a git older than 2.45 fails each call with a text that names no version". It fakes the git with a `mock.module` of `runner/system/tools.ts`.

## Dependencies

None.

<!--
Sources of each fact:
- SAFE_CONFIG starts with --no-lazy-fetch: read, runner/github/git.ts:50-51 on origin/main 195be5f48. The calls that take it: read, runner/github/git.ts:270, runner/thread/changes.ts:199 and :837, runner/files/file-list.ts:100 and :227, and runner/watch/branch.ts:30 on the same commit.
- Git 2.45.0 added --no-lazy-fetch: read, Documentation/git.txt of git at tag v2.45.0 has it and at v2.44.0 does not, and Documentation/RelNotes/2.45.0.txt lists it.
- An unknown top-level option gives code 129 and "unknown option": measured, git 2.54.0 on a Mac, with an option that does not exist.
- The two texts on a git that refuses --no-lazy-fetch with code 129: measured, a fake git on a Mac, on origin/main e20a5f505. runner/github/ and runner/thread/changes.ts outside noFilters are the same on 195be5f48 (read).
- No code in runner/ reads the git version: read, a search of runner/ outside the tests on origin/main 195be5f48. No doc names a lowest git version: read, a search of docs/ on the same commit.
- git reset --pathspec-from-file needs 2.25: read, Documentation/git-reset.txt of git has it at tag v2.25.0 and not at v2.24.0.
-->
