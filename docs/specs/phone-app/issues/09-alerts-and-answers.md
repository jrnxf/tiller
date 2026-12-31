# Alerts and answers

Status: the code is written. The check in the simulator is open. The start of the extension by iOS needs a real iPhone and a real push key.

Wave 8. Spec: [the native phone app](../spec.md).

## What

1. Add the extension that opens the text and adds the buttons.
2. Send the answer from Swift.
3. Ask for the permission in Machines, with a switch for each machine.

## Why

The answer from the alert is the main reason for the app.

## Acceptance check

- Approve in the simulator with the app closed answers the approval on the test runner.
- A text that does not open shows "A thread needs you" with no button.
- A failed answer gives a new alert.

## Tests

- The text that the runner encrypts opens in Swift: one fixture for both sides.

## Dependencies

Tasks 3 and 8.
