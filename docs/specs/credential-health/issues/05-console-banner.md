# The console banner

Status: built in PR 385.

Wave 3. Spec: [credential health](../spec.md), section 4.7.

## What

1. `GET /api/events` sends a `credentials` frame after the `snapshot`, and again on each pause, check and resume.
2. A banner in `web/src/components/shell.tsx`, above `main`, for each paused pool, with the text of spec section 4.7 and a "Check now" button. Use a Base UI primitive for the button, and the danger tone of the design system.
3. The banner shows the times in the short form of `AGENTS.md` (`14h`, `2m`).
4. While "Check now" runs, the button keeps its width and shows a spinner. No "Loading..." text.
5. `tiller runs list` prints one line above the runs while a pool is paused.

## Design

Picked in a review of hi-fi mocks: one row for each paused pool, with the details in a "More info" panel.

- The row is 36px tall, in the danger tone (`bg-destructive/[0.06]`, `dark:bg-destructive/[0.1]`, a `border-destructive/20` bottom border). It holds a warning icon, the fact in `text-destructive` medium ("Plan token refused 14h ago. 6 runs of 3 agents wait."), "More info" and "Check now".
- "More info" is a ghost `xs` button with a chevron that turns when open. It opens a Base UI Collapsible (200ms height, `cubic-bezier(0.23,1,0.32,1)`). The panel is a two-column list, `text-xs`, up to 80ch wide:
  - Fix: "Put a new `CLAUDE_CODE_OAUTH_TOKEN` in the deploy vault and deploy." The key name may break anywhere.
  - Last check: "2m ago: 401", or "Not checked yet". A long result wraps.
  - Paused: the clock time.
  - Agents: the waiting agent names. After 6, the first 5 and "and N more".
- Nothing in the row grows with the fix or the check result. So the last check of spec section 4.7 moves from the banner into the panel.
- "Check now" is the destructive `xs` button. It scales to 0.97 on press. While a check runs, the label blurs out and a spinner fades in over 150ms. Both stay in the DOM, so the width never changes.
- Words follow the numbers: "1 run of 1 agent waits.", "No runs wait.".
- Two paused pools give two bands, stacked, plan first.
- The layout follows the width of the banner (a container query), not of the window. Below 672px the fact wraps, and "More info" shows only its chevron, with the label for screen readers.
- The banner grows in from 0 height over 200ms (`@starting-style` on grid rows), so the page moves down once and smoothly. It shows rarely, so a short motion is fine.

## Why

The push can be missed or swiped away. The banner is where the owner looks next, and it shows the state with no reload.

## Acceptance check

- Drive the real UI on a local build with `chrome-devtools-axi`: pause a pool in the fake service, see the banner on the home page and on a run page, press "Check now", see the banner go away. One screenshot of the banner at phone width and one at desktop width, in the pull request.
- No layout shift when the banner shows or goes.
- `bun preflight` passes.

## Tests

1. "the banner stays after the pool resumes": a unit test of the view that reads the frames.

No browser test (spec section 5).

## Dependencies

03 the resume check, for the routes and the frame data.
