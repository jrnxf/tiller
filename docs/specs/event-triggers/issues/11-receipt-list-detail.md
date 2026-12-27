# The receipt, the list and the detail view

Status: planned.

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

## Dependencies

Fold and fire. The receipt, the page and the detail view of automations ([automations issues 11, 13 and 14](../../automations/issues/)).
