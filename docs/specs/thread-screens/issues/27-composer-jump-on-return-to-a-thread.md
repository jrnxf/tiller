# The composer may jump on a return to a thread with an open drawer

Status: built in PR 966. Measured: the composer jumped 280px for one frame in 4 of 20 returns. The drawer host now opens in a layout effect, as step 2 said: 0 of 20.

Spec: [the screens of a thread](../spec.md), section 5.16, the terminal drawer, and section 4, rule 3 (no layout shift).

## What happens

`useTerminalHost` marks a thread as one with a drawer. On a return to a thread whose drawer shows, it runs `onOpen` at once (`web/src/lib/terminal.ts:62-72`). It does that in a `useEffect` (`terminal.ts:67`), and `useEffect` runs after the first paint.

So on a return to such a thread, the first frame may show the page with no drawer, and the next frame adds it. The composer then moves up. The review of PR 789 did not measure this for a route that loads data after an `await`.

## Why

The composer moves under the owner's eye, and a click aimed at it can land on another part.

## What to do

1. Measure first: open a thread, open its drawer, go to another thread, and come back. Use a route that loads data after an `await`. Record the frames and look for a composer move.
2. If it moves, run the open in a `useLayoutEffect`, so the drawer is in the first paint.
3. If it does not move, close this issue with the result.

## Acceptance check

- On a return to a thread with an open drawer, the composer does not move after the first paint.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a browser test does not assert a layout or a position.

## Dependencies

None.

<!--
Sources of each fact:
- useTerminalHost and its useEffect: read, web/src/lib/terminal.ts:56-80 on origin/main 78884c641.
- Not measured for a route that loads data after an await: from the review of PR 789.
-->
