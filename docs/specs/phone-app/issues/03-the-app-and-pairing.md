# The app and pairing

Status: open.

Wave 3. Spec: [the native phone app](../spec.md).

## What

1. Add `phone/` as a workspace, with its typecheck and its lint in the present scripts.
2. Scan a code, or open its link, and redeem it. Keep the credential in the Keychain.
3. Build Machines: the name, the state and Remove.

## Why

Each other screen needs a paired runner.

## Acceptance check

- The app pairs with a test runner in the simulator, and it is still paired after a restart.
- A wrong, used or old code says why it failed.
- Remove takes the device off the list of the runner.

## Tests

- A removed credential clears the machine and does not loop on a 401.

## Dependencies

Tasks 1 and 2.
