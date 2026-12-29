# The Timeline view

Status: not built.

Spec: [the thread family](../spec.md), sections 5.4 and 5.6.

## What

1. The switch gets its third choice, "Timeline", and `?view=timeline` opens it.
2. One pure function gives the scale of the axis from the family and the width: the start, the end, the tick step, and the left edge and the width of each bar (section 5.4).
3. The Timeline view draws the sticky axis, the grid, the "now" line of a live family, one row for each thread and one thin row for each subagent.
4. It shares the summary line, the toggle, the footer, the selection and the keys with Tree. Up and down move by row.
5. The palette command `thread-view-timeline`, and `thread-view-next` now walks three views.
6. The thread screens spec describes the Timeline view.

## Why

The tree shows who belongs to whom, but not when each part worked. The owner wants to see what ran at the same time, what took long, and what waits now.

## Files to touch

- `web/src/lib/family-scale.ts` (new): the scale.
- `web/src/components/thread/family-timeline.tsx` (new): the view.
- `web/src/components/thread/family-view.tsx`: the third view.
- `web/src/components/thread/thread-view.tsx`: the third choice.
- `web/src/components/palette-view.ts`.
- `docs/specs/thread-screens/spec.md`.

## Acceptance check

Run each on a local build with the family of the fake source of task 04:

- Each thread has one bar, and each subagent has a thin bar under its thread.
- A thread that works has a bar that ends at the "now" line, and the bar grows with no reload.
- A parent that is 3 days older than its first child does not push the bars of the children into the right edge: the axis starts at the first child.
- A click on a row selects it, and the footer names it.
- With the keyboard alone: the arrows move by row, Enter opens.
- At 390px the name column is narrow, the ticks do not overlap, and the page does not scroll sideways.
- Screenshots: 1280px and 390px, dark and light.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

In `web/src/lib/family-scale.test.ts`:

| Test | The bug it catches |
|---|---|
| A parent that started before the axis gets a bar from 0% that stays inside the chart | The bar of an old parent draws over the name column |
| A span of 20 minutes, of 5 hours and of 3 days each give 8 ticks or fewer | A run of 3 days draws hundreds of tick labels over each other |
| A subagent of 2 seconds in a span of 5 hours gets the least width | A short subagent has no bar, so the owner cannot select it |

No browser test, for the reason of task 04.

## Dependencies

- [04](04-view-switch-and-tree.md), for the switch, the view model, the footer and the keys.
- [01](01-subagents-in-the-summary.md), for the subagent bars.
