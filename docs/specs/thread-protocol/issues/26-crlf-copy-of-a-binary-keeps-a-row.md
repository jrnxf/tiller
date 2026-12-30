# A CRLF copy of a text=auto binary may keep one extra row

Status: closed with no code change: the row does not show. Measured on main 28ed344b1 (git 2.54.0, macOS). Found in the review of PR 794.

The measure. Each case: commit on `main`, commit the CRLF copy on a branch `feat`, check out the file again, touch it 1.1s later, then compare the read with `git status --porcelain`:

| Case | The `HEAD` blob | `git status` | The read |
| --- | --- | --- | --- |
| `* text=auto`, a binary file (a NUL byte), LF on `main`, CRLF on `feat` | `61 00 0d 0a 62 0d 0a` (CRLF kept) | Clean | No row |
| The same, with `*.x -diff` too | The same | Clean | No row |
| `*.x text=auto -diff`, a text file whose committed copy holds a CR (committed before the attribute) | `61 0d 0a 62 0d 0a` | Clean | No row |

Spec: [the thread protocol](../spec.md), section 5.3, the changes of the place.

## What happens

`dropSameBinaries` drops a binary row whose only change is its time (`runner/thread/changes.ts:674`). It hashes each file twice: once with the conversions of `.gitattributes`, and once raw with `--no-filters` (`changes.ts:769-773`). A row drops only when both hashes match the old blob (`changes.ts:780`).

Take a branch that commits a CRLF copy of a `text=auto` binary file over a main branch that holds the LF copy. The raw hash of the CRLF file in the work tree may not match the blob, so the row may stay in the uncommitted view. In the same case, `git status` may show the tree clean. This is from a read of the code, not a run.

## Why

The owner sees a changed file that git says has no change, and may commit it for nothing.

## What to do

1. Measure first: build the case above in a test repository, and compare the read with `git status`.
2. If the extra row shows, change the drop rule so it matches what `git status` does for this case. [Issue 27](27-exact-drop-rule-for-same-binaries.md) looks at the same rule. Fix both in one change.
3. If no extra row shows, close this issue with the result.

## Acceptance check

- In the case above, the uncommitted view shows no row when `git status` is clean.
- `bun preflight` passes.

## Tests

Add a test only if step 1 shows the row. Then add one runner test in `runner/thread/changes.test.ts`, bug name "a CRLF copy of a text=auto binary keeps a row that git status does not show".

## Dependencies

[Issue 27](27-exact-drop-rule-for-same-binaries.md): the same function.

<!--
Sources of each fact:
- dropSameBinaries and its two hashes: read, runner/thread/changes.ts:651-785 on origin/main 78884c641.
- That the row stays while git status is clean: from the review of PR 794. Not measured.
-->
