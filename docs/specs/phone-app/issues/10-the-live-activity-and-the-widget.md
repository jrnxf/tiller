# The Live Activity and the widget

Status: the runner side (`runner/push/live.ts`), the Swift views, the widget and the tokens are written. No simulator showed them yet.

Wave 9. Spec: [the native phone app](../spec.md).

## What

1. Build both views in Swift.
2. Send the tokens of the activity to the runner. Start, update and end it from there.
3. Let the widget read the counts of each machine.

## Why

The owner sees the state of the work with no app open.

## Acceptance check

- The counts follow the runner in the simulator, as far as it supports them.
- The activity ends when no thread works or needs the owner.
- The data that goes to Apple has numbers and ids only.

## Tests

- The counts of the runner equal the sections of Home.

## Dependencies

Tasks 8 and 9.
