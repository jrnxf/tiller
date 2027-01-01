# The phone end

Status: not planned. It belongs to the connection part, which is dropped for now.

Wave 5. Spec: [the hosted relay](../spec.md).

## What

1. Add a Swift module with the socket, the key exchange in CryptoKit and the frames. It opens the fixture of task 3.
2. Give the JavaScript part a `fetch` that goes through the tunnel. The thread client takes it as its injected `fetch`.
3. Scan the relay code (`tiller://relay#...`), pair inside the tunnel, and keep the public key of the runner in the Keychain beside the credential.
4. Hold more than one route for a machine, and try the direct one first.
5. The answer to an alert and the widget use the one-shot request.
6. Machines shows the route of each machine, and "The relay does not answer" when it does not.

## Why

The app closed still answers an alert, and that code is Swift. So the tunnel lives one time, in Swift.

## Acceptance check

- In the simulator, the app pairs by a relay code against a local relay and a test runner, and reads a live thread.
- Approve works with the app closed, through the one-shot request.
- With the relay stopped, a machine that also has a direct route still works.

## Tests

- The Swift side derives other keys than the fixture.
- A removed credential leaves a route that loops on a refusal.

## Dependencies

Tasks 3 and 5 (the runner end).
