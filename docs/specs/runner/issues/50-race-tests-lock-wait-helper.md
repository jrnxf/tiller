# Four race tests each poll pg_locks in their own loop

Status: done in PR 965. The four tests call `waitForLockWait` in `tests/support/lock-wait.ts`. Found in the review of PR 647.

Spec: [the runner](../spec.md). No section covers these tests. The writes they guard are in [the hub copy](../../hub-copy/spec.md), section 5.5.

## What happens

Four tests wait until one Postgres backend waits on a lock. Each one writes its own `pg_locks` query and its own wait:

- `platform/db/copy.test.ts:281-292`: a `for (;;)` loop that sleeps 10ms. It races the write that should wait (`:293`). When that write wins, the loop has no stop flag, so it polls on after the race.
- `platform/hub/line.test.ts:728-737`: a `for (;;)` loop with the same query.
- `platform/tickets/crash.test.ts:225` and `:355`: two `waitUntil` calls, each with its own advisory-lock query.

## Why

Four copies of one wait drift apart. The loop with no stop flag keeps a query running after its race ended.

## What to do

1. Add one test helper. It waits until a backend of this database waits on a lock. It takes an optional lock filter and a stop signal.
2. Use it in the four tests.
3. Stop the wait in `copy.test.ts` when the race ends.

## Acceptance check

- The four tests call one helper.
- No wait loop runs after its test ends.
- `bun preflight` passes.

## Tests

No new test. This changes test code only.

## Dependencies

None.

<!--
Sources of each fact:
- copy.test.ts loop and its race: read, platform/db/copy.test.ts:279-293 on origin/main 78884c641.
- line.test.ts loop: read, platform/hub/line.test.ts:727-737 on origin/main 78884c641.
- crash.test.ts waits: read, platform/tickets/crash.test.ts:224-235 and :354-365 on origin/main 78884c641.
-->
