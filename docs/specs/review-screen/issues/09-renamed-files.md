# A renamed file as one file

Status: not built.

Wave 4. Spec: [the review screen](../spec.md), section 3.4. Depends on: issues 01 and 04.

## What

1. The diff answer of a new file gains an optional `from`: the old path, when the runner pairs the file with a deleted file of the same view: first by equal content, then by at least 50% equal lines (the default of git), on the bytes that issue 01 reads and within its limits. Its diff then holds only the changed lines.
2. The review shows one file with "old path → new path". The deleted row of the old path folds into it, in the rail and in the scroll.
3. A note on a removed line of a renamed file keeps the old path as its `file`, as notes issue 05 says.

## Why

The list has no rename mark, so a rename shows as a whole file removed and a whole file added. The reader cannot see what changed.

## Acceptance check

- A file moved with a two-line edit shows as one file with two changed lines.
- A source that sends no `from` shows the two files, as before.
- `bun preflight` passes.

## Tests

1. Runner: "a moved file with a small edit shows as a whole new file".

## Files

Changed: `runner/thread/file-diff.ts`, `chat/protocol/schema.ts`, `web/src/api/review.ts`, `web/src/components/review/`.

This issue does not change the list of `runner/thread/changes.ts`. A rename mark in the list is a larger change of a file that other work touches.
