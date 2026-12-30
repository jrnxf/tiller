# Give the put of a file from the runner a time limit

Status: built in PR 981.

Spec: [the hub copy and the mailbox](../spec.md), section 5.10. Issue 11 gave the hub a time limit for the body of a put. Issue 17 wired the sender of the runner.

## What

1. The sender of `runner/hub/files.ts` ends each put after 60s, plus the length of the file at 32 KiB/s. It is the limit that the hub sets for the body of a put (section 5.10).
2. A put that ends this way counts as a failure that a new try may fix: the file keeps its hold, and it goes again after the wait of `FILE_RETRY`.

## Why

A put of the sender has no time limit today. It ends only on an answer, a network error, `forget` or `stop`. The sender sends one file at a time, so a hub or a proxy that takes the bytes and never answers holds back each later file of the queue while the line stays open. The phone then shows "On the Mac. Not copied yet." for each image after that file.

## Acceptance check

- A hub that never answers a put gets the next try of that file after the time limit, and the files behind it are not held back for good.
- A file of 50 MiB on a link of 32 KiB/s still gets through.
- `bun preflight` passes.

## Tests

1. "a put that the hub never answers ends after its time limit"

## Files

Changed: `runner/hub/files.ts` (`sendOne`), `runner/hub/files.test.ts`.

## Dependencies

Issue 17.
