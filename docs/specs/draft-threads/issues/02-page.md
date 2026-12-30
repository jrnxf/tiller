# The new thread page saves and restores a draft

Status: built, in review.

Wave 2. Spec: [draft threads](../spec.md), section 5.

## What

1. `web/src/router.tsx`: the search parameter `draft` on `/` and `/threads/new`.
2. `web/src/routes/protocol-new-thread.tsx`: write, restore, send and leave by section 5. `new-thread-draft.ts` goes.
3. `web/src/components/thread/draft-files.tsx`: start from kept files, keep a file whose upload failed for a draft thread, and give each file to the store. The composer of an existing thread keeps its behavior.
4. `web/src/components/thread/waiting-threads.tsx`: "Take back" makes a draft.

## Why

Leaving the page loses the files and the picks today, and a reload loses the text too.

## Acceptance check

In the real app: a text, an image, a file, a folder, a model and a mode come back after a reload, also with the runner off at the open. A send removes the draft. `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a file stays when its upload fails": a draft that opens while the machine is off loses its files.

The end-to-end check has the rest.

## Dependencies

The store.
