# readChanges lists the hooks of the config before each git call

Status: done in PR 895 (commit b8b7612d0). `hookList` in `runner/thread/changes.ts` lists the hooks once for each signal and repository, so one read runs the list once. A failed list still rejects the read before its call. An idle read now spawns 8 git processes, not 14.

Spec: [the thread protocol](../spec.md), section 5.3, the changes of the place.

## What happens

Each git call of a change read runs through `git()` (`runner/thread/changes.ts:148-180`). Before the real call, it runs a second git call that lists the hooks of the config (`HOOK_LIST`, `changes.ts:172-173`). It then turns those hooks off for the real call (`changes.ts:178-179`).

So one change read runs the hook list once for each of its git calls. The review of PR 797 put each list call at about 11-20ms on Linux. Not measured here.

## Why

The list adds time to each change read, and the changes view reads often. The hooks of the config do not change between two calls of one read in the normal case.

## What to do

1. List the hooks once at the start of `readChanges`, and pass the result to each `git()` call of that read.
2. Keep the rule that a failed list stops the read before any other git call.
3. Keep the list per read, not across reads, so a hook added between two reads is still turned off.

## Acceptance check

- One change read runs the hook list once.
- A config with a hook still has that hook turned off in each call of the read.
- A failed list still stops the read (the test at `runner/thread/changes.test.ts:213`).
- `bun preflight` passes.

## Tests

No new test. The existing test of a failed list (`changes.test.ts:213`) and the hook tests guard the rule. A count of git calls would test an internal detail.

## Dependencies

[Issue 24](24-keep-the-untracked-cache-on-change-reads.md) changes the config of the same calls. Either can land first.

<!--
Sources of each fact:
- The hook list before each call: read, runner/thread/changes.ts:148-180 on origin/main 78884c641.
- The failed-list test: read, runner/thread/changes.test.ts:211-224 on origin/main 78884c641.
- About 11-20ms for each list call on Linux: from the review of PR 797. Not measured here.
-->
