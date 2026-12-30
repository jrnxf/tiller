# A file fetch finds a closed line only through a 1s check

Status: built in PR 977. Found in the review of PR 786.

Spec: [the hub copy](../spec.md), section 5.10, files.

## What happens

Before a command runs, the runner fetches its files from the hub (`commandFiles`, `runner/hub/line.ts:841`). The line has no close hook in that function. So an interval checks each 1s whether the line is still the current one, and aborts the fetch when it is not (`runner/hub/line.ts:848-853`). The interval is `FILE_RETRY.firstMs`, 1000ms (`runner/hub/files.ts:39`).

So a fetch can run for up to 1s after its line closed. The later commands of the thread wait behind it.

## Why

A closed line means that the hub sends the command again on the next line. Each fetch that runs on after the close is wasted work. It holds the next commands of the thread for up to 1s.

## What to do

1. Give the line a close hook that the fetch can listen to, or an `AbortSignal` that the close aborts.
2. Abort the fetch from that hook at once, and remove the 1s interval.

## Acceptance check

- A fetch stops in the same tick as the close of its line, not up to 1s later.
- A new line that replaces the old one also stops the fetch of the old line.
- `bun preflight` passes.

## Tests

One bug test: "a file fetch stops at once when its line closes". Base it on the test at `runner/hub/line.test.ts:827`. That test moves the fake clock 60s after the close, so it passes with the 1s check too. The new test moves the clock less than 1s.

## Dependencies

None.

<!--
Sources of each fact:
- commandFiles and its interval check: read, runner/hub/line.ts:841 and :848-853 on origin/main 78884c641.
- FILE_RETRY.firstMs is 1000: read, runner/hub/files.ts:39 on origin/main 78884c641.
- The test of a fetch after a close moves the clock 60s: read, runner/hub/line.test.ts:827-853 on origin/main 78884c641.
-->
