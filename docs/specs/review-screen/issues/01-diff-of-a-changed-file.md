# The diff of a changed file, from the runner

Status: Built on 2026-12-30 (PR #1210).

Wave 1. Spec: [the review screen](../spec.md), sections 2.1, 3.3 and 4. Depends on: nothing.

## What

1. A read path of the runner: `GET /v1/threads/:id/diff?view=uncommitted|branch&path=<path>`. It answers the fields of spec section 3.3: `path`, `diff`, `state`, `key`, `commit`, `head`, `cut`.
2. The runner serves a path only when the list of that view holds it at the read. Any other path answers 404 `file_unknown`. Use the list of the live watch when it has one, else one `readChanges`. A bad `view` answers 400 `query_invalid`.
3. The diff is what the list counts: for `uncommitted`, the work tree against `HEAD`, with an untracked file as all added. For `branch`, the work tree against the merge-base with the base branch. Three lines of context.
4. The limits of spec section 3.3. Measure the two numbers (1 MiB or 20,000 rows, and 8MB) on a real large file before they are fixed, and write the measured numbers in this file.
5. The read has a time limit, never holds a turn, and never throws. A git failure answers a problem with one plain sentence, as `changesError` does.
6. A new section of the [thread protocol spec](../../thread-protocol/spec.md), "The diff of a changed file", with the schema in `chat/protocol/schema.ts` and its type proof.
7. The path joins `DOOR_PATHS`.
8. `web/src/api/protocol-client.ts` gains the read. A 404 `file_unknown` gives `"gone"`. Any other 404 gives `null`.
9. The fake source serves diffs for its fixtures, and one fixture holds each state of spec section 3.4: a long diff of 10,000 lines, a binary, a too large file, a deleted file, a new file, a file with a quoted name, and a list over 200 files.

## The measured limits

Measured on 2026-12-30 on a 12-core Linux machine. The files are the text of `runner/server/server.ts` (short lines) and of `bun.lock` (long lines), repeated to the size. "Block" is the longest time that the runner answers nothing else.

| File | Diff | Answer | With gzip | Time | Block | Memory |
|---|---|---|---|---|---|---|
| New, 0.4MB, 11,670 lines | Whole | 0.43MB | 0.10MB | 30ms | 5ms | +8MB |
| New, 7.9MB, 230,558 lines | Cut at 20,000 rows | 0.74MB | 0.17MB | 38ms | 10ms | +19MB |
| New, 1.9MB, long lines | Cut at 1 MiB, 8,992 rows | 1.14MB | 0.42MB | 88ms | 25ms | +13MB |
| 1.0MB, each 20th line changed | Whole, 13,137 rows | 0.47MB | 0.11MB | 68ms | 12ms | +29MB |
| 1.0MB, each second line changed | `too_large` | 175 bytes | 131 bytes | 61ms | 17ms | +22MB |
| 7.9MB, long lines, each 100th line changed | Whole, 6,153 rows | 0.72MB | 0.16MB | 119ms | 23ms | +82MB |

The three numbers stay: 20,000 rows, 1 MiB and 8MB. The slowest read takes 119ms of a limit of 2s, and the largest answer is 1.14MB.

The first version of this table missed a block at the end of a read, and it came from a build with no pause in a read.

The runner reads at most two files at one time, and the others wait in one queue. Four files of 7.9MB with each 100th line changed, asked for in parallel with the list of the live watch:

| Reads at once | Block before | Block after | Failed before | Failed after | Memory before | Memory after | All done after |
|---|---|---|---|---|---|---|---|
| 1 | 44ms | 19ms | 0 | 0 | +65MB | +63MB | 101ms |
| 4 | 103ms | 17ms | 0 | 0 | +180MB | +158MB | 288ms |
| 16 | 418ms | 19ms | 0 | 0 | +535MB | +207MB | 1,036ms |
| 40 | 353ms | 20ms | 39 | 0 | +749MB | +243MB | 2,352ms |

With no live list, each read makes the list too. The block of 40 reads then goes from 1,551ms with 27 failed to 102ms with 0 failed, and all are done after 11.6s. One read at a time took 3.5s for 40 files, and four at a time took more memory for about the same time as two.

A file under 8MB can still be `too_large`: the list compares at most 400,000 lines and 2,000,000 steps, and the diff takes the same limits. The list gives such a file no counts.

## What the build decided

- The diff starts at the first `@@` line. So a new empty file, a new mode, and a commit that the work tree undoes have the state `text` and an empty `diff`.
- The `key` of a binary file covers its bytes, not its size and time. A file that is written again with the same bytes stays viewed.
- A git failure answers 503 `diff_failed`.
- The time limit starts when a read gets its place in the queue. A dropped request leaves the queue, and its read stops at the next step.
- A diff that is cut before its first changed row is `too_large`, such as a new file of one line over 1 MiB.

## Why

The runner sends the list of changed files and no diff text (spec section 2.1). The review cannot exist without it.

## Acceptance check

- A request for a file of the list gives the same added and removed lines as the counts of the list. With no filter driver, they are the lines that `git diff` gives.
- A request for `../../x`, for an absolute path, and for a tracked file with no change each answer 404, and git never gets that path.
- The runner stays up when git fails or takes too long.
- `bun preflight` passes.

## Tests

1. "a review request reads a file outside the thread's folder"
2. "a new file that git does not track yet shows no diff"
3. "a diff of a huge file fills the memory of the runner"
4. "a failed diff read ends the runner"
5. "the phone cannot open a diff"

## Files

New: `runner/thread/file-diff.ts` and its test. Changed: `runner/thread/changes.ts` and `runner/thread/change-files.ts` (exports, and five parts of a function that became functions of their own, so that nothing is copied), `runner/server/server.ts`, `runner/server/door-paths.ts`, `chat/protocol/schema.ts`, `chat/protocol/session.ts`, `web/src/api/protocol-client.ts`, `web/src/api/fake-source/`, `docs/specs/thread-protocol/spec.md`.

The runner makes the diff itself, and git never compares a file on disk (see the top of `runner/thread/change-files.ts`): a `git diff` of the work tree can run a filter that the agent wrote. Read the old side by its object id, and the new side with the reader and the line-end rule of `change-files.ts`. Make the hunks with `@jest/diff-sequences`, which that file already uses. Run each git call through the wrapper of `runner/thread/changes.ts`, not with `safeGit` alone. Export what you need from both files, and copy nothing. Do not use `noFilters`: it is for owner commits and drafts. Do not edit `runner/github/git.ts`: another build owns it this week. Build no pattern from input: a name with a `-` or another special character must not break one.
