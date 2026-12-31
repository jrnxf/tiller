# The runner sends to Apple

Status: done, except a send to the real Apple.

Done:

- The Apple kind of subscription: `applePushSubscribeSchema` in `chat/protocol/push.ts`, its own table, and `PUT /v1/push` of the door.
- The sender: `runner/push/apple.ts`. The payload and its box: `shared/notify/apple-push.ts`.
- The key: `runner/push/apple-key.ts`, and Settings, Phone, "iPhone app".
- The acceptance check and the tests run against a local HTTP/2 server with a throwaway key: `runner/push/apple.test.ts`.

For the phone app:

- `box`, `key` and `iv` use base64url with no padding. The bytes of `box` are the nonce (12), the encrypted text and the tag (16). The `id` of the payload is the extra data of the encryption. `shared/notify/apple-push.fixture.json` holds one full example for a Swift test.
- The text in the box is `{ title, body, thread, approval?, answerable }`. Show Approve and Deny only when `answerable` is true. An `approval` with `answerable: false` gets "Open" only. `thread` can be null, as in a test alert.
- Send the subscription again at each start of the app.

Left:

- A send to the real Apple, with the key of the owner and a real iPhone.
- iOS can cut a long text in the open alert. The runner calls a command answerable when the whole command is in the text, so check on an iPhone that iOS shows all of it.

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
