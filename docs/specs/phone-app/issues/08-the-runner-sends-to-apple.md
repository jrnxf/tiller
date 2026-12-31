# The runner sends to Apple

Status: open.

Wave 7. Spec: [the native phone app](../spec.md).

## What

1. Add the Apple kind of subscription to the protocol, the store and the door.
2. Add the sender: the signed token, HTTP/2, the encrypted text and the answers of Apple.
3. Add the key to Settings of the Mac app, on the socket only.

## Why

The runner is the one part that knows when a thread needs the owner.

## Acceptance check

- A local HTTP/2 server gets a correct request, and the text opens with the key of the device.
- The door refuses the key paths.
- No log line has a token, a key or thread text.

## Tests

- A command that does not fit gives no approve category.
- A 410 of Apple removes the device, and a server error does not.

## Dependencies

Task 1.
