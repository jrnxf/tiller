# The runner end

Status: not planned. It belongs to the connection part, which is dropped for now.

Wave 4. Spec: [the hosted relay](../spec.md).

## What

1. Add `runner/relay/`: one outgoing socket to the relay, with a reconnect whose wait doubles to 60s with a random part.
2. Add the second entry of the door for the tunnel (spec 5.5): the path list, the credential, the standing check, the bounds and the command list stay. The Host, the origin and the cookie go.
3. Take the pairing secret of the QR code one time, as a code today.
4. Drop the keepalive of a stream before the tunnel.
5. Settings of the Mac app, Phone: the switch "Connection through the tiller relay", the QR code, "New relay address" and the state of the relay. Over the socket only, never the door.
6. `tiller-runner phone` gets the same switch.

## Why

The runner must reach the relay by itself, and the door must stay the one gate.

## Acceptance check

- A test client reads threads and sends a message through a local relay, with a test runner.
- Each closed path of the door is closed through the tunnel too.
- A removed device loses its session at once.
- With the relay unreachable, the runner starts and serves the door as before.

## Tests

- A request through the tunnel reaches a path that the door closes.
- A failed key exchange does not count in the limiter of redeems.
- A relay that is down stops the runner or its door.

## Dependencies

Tasks 2 and 3.
