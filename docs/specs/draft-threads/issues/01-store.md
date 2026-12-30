# The store of the unsent threads

Status: built, in review.

Wave 1. Spec: [draft threads](../spec.md), section 4.

## What

1. `chat/client/unsent-threads.ts`: `UnsentStore` of section 4, behind `StoragePort` and a port for the bytes. The IndexedDB port uses `idb`, with a database of its own (`tiller-unsent`), and a time limit as in `chat/client/saved/outbox.ts`.
2. `web/src/api/unsent-threads.ts`: the one store of the app, and the hooks `useUnsentThreads()` (the list) and `useUnsentThread(id)`. It clears on `signinGate`, as `web/src/api/outbox.ts` does.

## Why

The page and the rows share this contract.

## Acceptance check

`bun preflight` passes.

## Tests

1. "a second window keeps its drafts": a write from a stale copy drops the draft of another window.
2. "a bad entry drops alone": one bad entry takes all drafts with it.
3. "a discard survives a crash": a discard with no undo and a restart brings the draft back later, or an undo has lost the files.
4. "a sweep keeps new bytes": the start of one window deletes a file that another window is adding.
5. "a full storage takes the words out of the open page": the storage of the window refuses a write with no error, and the draft is gone at once.
6. "a removed device gets its drafts back": the page writes its draft once more as it closes, after the clear.

## Dependencies

None.
