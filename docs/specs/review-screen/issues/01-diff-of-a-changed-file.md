# The diff of a changed file, from the runner

Status: not built.

Wave 1. Spec: [the review screen](../spec.md), sections 2.1, 3.3 and 4. Depends on: nothing.

## What

1. A read path of the runner: `GET /v1/threads/:id/diff?view=uncommitted|branch&path=<path>`. It answers the fields of spec section 3.3: `path`, `diff`, `state`, `key`, `commit`, `head`, `cut`.
2. The runner serves a path only when the list of that view holds it at the read. Any other path answers 404 `file_unknown`. A bad `view` answers 400 `query_invalid`.
3. The diff is what the list counts: for `uncommitted`, the work tree against `HEAD`, with an untracked file as all added. For `branch`, the work tree against the merge-base with the base branch. Three lines of context.
4. The limits of spec section 3.3. Measure the two numbers (1 MiB or 20,000 rows, and 8MB) on a real large file before they are fixed, and write the measured numbers in this file.
5. The read has a time limit, never holds a turn, and never throws. A git failure answers a problem with one plain sentence, as `changesError` does.
6. A new section of the [thread protocol spec](../../thread-protocol/spec.md), "The diff of a changed file", with the schema in `chat/protocol/schema.ts` and its type proof.
7. The path joins `DOOR_PATHS`.
8. `web/src/api/protocol-client.ts` gains the read. A source with no such path gives `null`.
9. The fake source serves diffs for its fixtures, and one fixture holds each state of spec section 3.4: a long diff of 10,000 lines, a binary, a too large file, a deleted file, a new file, a file with a quoted name, and a list over 200 files.

## Why

The runner sends the list of changed files and no diff text (spec section 2.1). The review cannot exist without it.

## Acceptance check

- A request for a file of the list gives the same lines as `git diff` gives in the folder.
- A request for `../../x`, for an absolute path, and for a tracked file with no change each answer 404, and git never runs on them.
- The runner stays up when git fails or takes too long.
- `bun preflight` passes.

## Tests

1. "a review request reads a file outside the thread's folder"
2. "a new file that git does not track yet shows no diff"
3. "a diff of a huge file fills the memory of the runner"
4. "a failed diff read ends the runner"
5. "the phone cannot open a diff"

## Files

New: `runner/thread/file-diff.ts` and its test. Changed: `runner/server/server.ts`, `runner/server/door-paths.ts`, `chat/protocol/schema.ts`, `chat/protocol/session.ts`, `web/src/api/protocol-client.ts`, `web/src/api/fake-source/`, `docs/specs/thread-protocol/spec.md`.

Import `safeGit` of `runner/github/git.ts`. Do not edit that file: another build owns it this week. Read `runner/thread/changes.ts` for the base branch and the merge-base, and reuse its memo where it is exported. A name with a `-` or another special character must not break a pattern: build no pattern from input.
