# The sidebar shows "Repositories 0" while the marks load

Status: built in PR 906. Found in the review of PR 857.

Spec: [the desktop shell](../spec.md), section 5.12, the Workspace row (Repositories shows a count).

## What happens

`RepositoriesMeta` counts the rows of the Repositories screen from the thread groups and the repository marks (`web/src/components/workspace/section-sidebar.tsx:95-107`). It shows the count once the thread list is loaded (`section-sidebar.tsx:106`). It does not wait for the marks: while they load, `marks` is undefined, and the count uses an empty list (`section-sidebar.tsx:104`).

So at 1280px, with no thread in a marked repository, the row says "Repositories 0" until the marks come. Then the count jumps to its real value.

[Issue 22](22-repositories-count-leaves-out-waiting-profiles.md) also shows "Repositories 0", but its cause differs: the count leaves out repositories that only a waiting profile or an image names.

## Why

The count says 0 for a moment, which is false, and then changes.

## What to do

Show no count, or a skeleton of the same width, until the marks load too. Keep the row height.

## Acceptance check

- While the marks load, the row shows no number.
- When they load, the row shows the real count, with no layout shift.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a browser test does not test a label that shows.

## Dependencies

[Issue 22](22-repositories-count-leaves-out-waiting-profiles.md) changes the same function. Either can land first.

<!--
Sources of each fact:
- RepositoriesMeta: read, web/src/components/workspace/section-sidebar.tsx:95-107 on origin/main 78884c641.
- "Repositories 0" at 1280px while the marks load: seen in the review of PR 857. Not measured here.
- Issue 22 and its cause: read, docs/specs/desktop-shell/issues/22-repositories-count-leaves-out-waiting-profiles.md on origin/main 78884c641.
-->
