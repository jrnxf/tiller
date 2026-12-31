# The web pages

Status: the code is written, and each check in the simulator passes. The check on a real iPhone is open.

Wave 9. Spec: [the native phone app](../spec.md).

## What

1. Open review, automations, usage and the board of a machine in a web view, signed in.
2. Keep a link to another origin out of that view.

## Why

These screens exist and work on the phone. A second version adds no value now.

## Acceptance check

- Each page opens with no pairing screen.
- The credential goes to the origin of its own machine only.

## Tests

- A link to another origin opens in the browser of the phone.

## Dependencies

Task 5.
