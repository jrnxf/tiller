# The receipt, the list and the detail view

Status: built in PR 1100. Changed from the plan:

- The line of the last read stands in the head of the history, in the place of "Newest first". So the page does not move when it shows. A state of spec section 5.11 gets a line of its own there.
- A row shows the events first and then the answer of the run, as the mock does for a wait. A row of events that started no run shows the cause first, then the events.
- The column of the outcome is 112px for an event automation, not 84px, so "Missed, 5 events" stays on one line.
- On the receipt, a state that stops the reads takes the place of "Every 60s on This Mac". A state that only slows the reads stands under the pace.
- `github_missing` has a sentence of its own: "Install `gh` on This Mac, and sign in with `gh auth login`."
- While paused, the detail view says "GitHub is not read while it is paused", and the receipt says "None while paused".
- "From" also shows for a failed check on pull requests, because that trigger has the same choice. It says "and you" when the owner's own ones count.
- The settings of the detail view have the lines Checks and From too. Limits says "One at a time, at most 24 a day" and counts the last 24h, as the service does. The next times do not show.
- The clock of the hub comes from the `Date` header of its answers. No route changed. A difference under 5s is the way of the answer, and does not count.
- The list and the receipt have the icon of the event.
- The fake source has a thread with the receipt of an event automation, for work on the UI.

Wave 4. Spec: [event triggers](../spec.md), sections 5.11, 5.12 and 5.14.

## What

1. The receipt: "When" holds the words of the trigger. In the place of "Next", an event automation shows "Checks" with "Every 60s on This Mac" as the heaviest line, and "Waits while this Mac sleeps" under it. One more line, "From", shows for a pull request and an issue trigger.
2. The list: the state on the right is "On event". A row that waits on the owner still sorts first.
3. The detail view: one status line above the history, "GitHub read 40s ago on This Mac", or the state of spec section 5.11 with its sentence.
4. The history rows of spec section 5.12: "Ran" with the first event, "3 events: #428, #429 and #430 opened" with the mark "catch-up", "Missed, 5 events", "Skipped, 2 events". Only `Waits on you` and `Failed` get color.
5. The age of the last read counts on with the clock of the host, as the ages of the Machine screen do.
6. No "Loading" text: a read shows a skeleton in the shape of the line.

## Why

An event automation has no next time. The owner must see instead that the poll works, and when it last did.

## Acceptance check

- Each of the three screens matches its mock at desktop and phone width, light and dark.
- A runner that is offline shows "This Mac is offline. GitHub was read 3h ago."
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "an event automation shows a next time of 1970"
2. "a Mac that is offline looks like one that reads GitHub"
3. "the runs of an event automation before midnight still count"

## Dependencies

Fold and fire. The receipt, the page and the detail view of automations ([automations issues 11, 13 and 14](../../automations/issues/)).
