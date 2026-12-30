# The end-to-end check of draft threads

Status: built, in review.

Wave 3. Spec: [draft threads](../spec.md), section 8.

## What

One hidden Electron check of section 8 in `desktop/e2e/`: two drafts, a reload, a discard with its undo, and a send whose files reach the runner.

## Why

The parts meet only here: the store, the page, the rows and the upload.

## Acceptance check

`bun run test:desktop` passes with the new check. The check fails when the restore of the files is taken out.

## Tests

1. "a draft thread comes back whole after a reload": the owner loses the files or the picks of a new thread.

## Dependencies

The page and the rows.
