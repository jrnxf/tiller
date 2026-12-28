# Tests

A test is code that the next person must read, run and keep green. Each one must pay for that. This file is the bar.

## Contents

- [The question](#the-question)
- [A test earns its place when all five hold](#a-test-earns-its-place-when-all-five-hold)
- [Browser tests have a higher bar](#browser-tests-have-a-higher-bar)
- [What to test instead of the screen](#what-to-test-instead-of-the-screen)
- [Copy](#copy)
- [A bug fix](#a-bug-fix)
- [A review checks](#a-review-checks)
- [Test workers](#test-workers)

## The question

Before you add a test, write down the bug it catches. Use one sentence, in the words of a user or the owner: "a message that I sent while the hub restarts reaches the agent two times". If you cannot write that sentence, do not add the test.

## A test earns its place when all five hold

1. **It guards a behavior that someone relies on.** A plausible bug in the product makes it fail. The bug is one that no other test catches.
2. **It asserts an outcome.** Assert rows in the database, an HTTP status or body, the entries of a thread, or what a user sees and can do. Do not assert a class name, a computed style, a pixel size, the text of a message that no caller reads, the call count of an internal helper, or the shape of a private object.
3. **It sits at the lowest level that can prove it.** Use a pure unit test before an integration test, and an integration test before a browser test. Prove one rule in one place.
4. **It can fail.** It does not compare a constant with itself, read back the input it passed in, test the type system, test a fake or a test helper, or loop over an empty list.
5. **It is deterministic.** It waits for a state, not for a time. A test that fails some of the time is a defect (spec section 13).

## Browser tests have a higher bar

A Playwright test is slow, and the browser adds timing. Before you add one, score its value from 1 to 100. Under 60, do not add it.

- 90 or more: the core promise of the app. A thread starts, streams, takes a control (stop, a queued message, approve or deny, retry), and survives a reload or a restart.
- 60 to 89: a critical flow that a lower level cannot prove, such as the phone approval or a production build that loads with no console error.
- Under 60: a rule that a unit test can prove, a detail of one screen, a repeat of a desktop flow at another width, or a scan of every screen (axe, keyboard walk, no blue). These cost CI time and fail on runner timing or font rendering.

The suite holds 20 tests (2026-12-28). Each one scored 60 or more. The tests of the desktop app are apart, in `desktop/e2e/`.

There are two runs:

- `bun run test:e2e` runs 15 tests of the page at the door, 14 of them on real runners with a scripted agent. It needs no Postgres. `startDoorRunner` (`e2e/support/door.ts`) starts a runner in a temp folder, and gives the test its pairing link, its log and a restart. A new test goes here. A test that only needs a page uses the runner of the global setup (`E2E_BASE_URL`).
- `bun run test:e2e:hub` runs the 5 tests of the flows that only the hub has. It starts a throwaway Postgres. These tests leave with the hub, so add none.

`bun run no-server` is no test of the suite. It is one run of the whole product with no hub, with a push through the real push service, and it takes about 4m. It needs the internet, Linux, `xvfb-run`, `strace` and `xdotool`, so preflight and CI leave it out. Run it by hand after a change that removes a part of the hub, or that changes the push, the clock or the outbox of the page.

Do not add a browser test for:

- A label, a button or an empty state that shows.
- Copy text.
- A layout, a position or a size.
- What a native `<button>`, `<input>` or `<textarea>` does by itself.
- A pure view model. Test it in `web/src/api/*.test.ts`.
- One flow that runs again for each theme and width when the flow has no theme or width logic.

## What to test instead of the screen

- A view model that turns API data into what a screen shows: a unit test, for each branch that has real logic (time zones, failure classes, the states of a thread).
- A formatter: one table test, with the edge cases only (zero, a unit boundary, a negative value). Not one test for each input.

## Copy

Copy is not a contract. Assert copy only when it is a contract: a sentence that a spec fixes, or a web push payload.

## A bug fix

A bug fix starts with a test that shows the bug as a user sees it (spec section 13). When the bug lived in the browser, score that test like any other browser test. Under 60, prove the bug at a lower level.

## A review checks

- The pull request names the bug for each new test.
- No new test breaks a rule above.
- A deleted test does not remove the only line of coverage of a product line. Compare `bun test --coverage` before and after.

## Test workers

`bun run test` runs the test files on four workers (`--parallel=4`). Each worker starts its own Postgres cluster. Measured on a 12-core Mac at a load of 6 to 8 (two runs each for 12 and 4 workers, one run each for 6 and 3):

| Workers | Time | CPU time | Peak memory of the test processes | Postgres clusters |
| ------- | ---- | -------- | ---------------------- | ----------------- |
| 12 (Bun's default, one per core) | 145s, 100s | 265s, 240s | 3.0 GB, 2.8 GB | 10, 9 |
| 6 | 131s | 227s | 2.4 GB | 6 |
| 4 | 131s, 128s | 192s, 200s | 2.8 GB, 1.8 GB | 4, 4 |
| 3 | 177s | 185s | 2.3 GB | 3 |

Four workers take about a fifth less CPU time and start less than half the clusters of twelve, for a run that is about 6% longer on an idle machine, because the longest files set its length. The machines that run the tests also run other agents' checks, so the processors that a run leaves free go to them. A GitHub runner has four processors, so CI runs the same count. Before you change the count, measure it the same way.
