# The runner sends to Apple

Status: done, except a send to the real Apple.

Done:

- The Apple kind of subscription: `applePushSubscribeSchema` in `chat/protocol/push.ts`, its own table, and `PUT /v1/push` of the door.
- The sender: `runner/push/apple.ts`. The payload and its box: `shared/notify/apple-push.ts`. The words: `shared/notify/alert-text.ts`.
- The rule that says when a request fits: `approvalFit` in `shared/notify/approval-fit.ts`. It has no Node import.
- The key: `runner/push/apple-key.ts`, and Settings, Phone, "iPhone app".
- The acceptance check and the tests run against a local HTTP/2 server with a throwaway key: `runner/push/apple.test.ts`.

For the phone app:

- `box`, `key` and `iv` use base64url with no padding. The bytes of `box` are the nonce (12), the encrypted text and the tag (16). The `id` of the payload is the extra data of the encryption. `shared/notify/apple-push.fixture.json` holds one full example for a Swift test.
- The text in the box is `{ title, subtitle, body, thread, kind, approval?, answerable }`. `title` is the title of the thread. `subtitle` is the kind and the place, as in "Approval · games on Mac", and it can be empty. Set each one as it is.
- Show Approve and Deny only when `answerable` is true. An `approval` with `answerable: false` gets "Open" only. `thread` can be null, as in a test alert.
- `kind` is `approval`, `question`, `failed`, `done` or null. The first two are time sensitive.
- The card on Home asks the same rule: `approvalFit(openCard, thread)` gives `fits` and the text to show. With `fits: false` the card shows "Open" only.
- The app reads its environment from its entitlement. A wrong one makes Apple answer `BadDeviceToken`, and the runner removes the phone until the app starts again.
- Send the subscription again at each start of the app.

Left:

- A send to the real Apple, with the key of the owner and a real iPhone.
- iOS can cut a long text in the open alert. A command fits up to 140 characters (`FIT_CHARACTERS`). The simulator shows 140 wide ones whole, up to the largest normal text size. The app gives no buttons at the accessibility sizes.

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
