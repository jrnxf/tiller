# The tunnel

Status: not planned. It belongs to the connection part, which is dropped for now.

Wave 2. Spec: [the hosted relay](../spec.md).

## What

1. Add `shared/relay/`: the key exchange with `@hpke/core` (PSK mode, X25519, HKDF-SHA256, AES-256-GCM), the two exported keys, and the sealed frames with a counter nonce.
2. Add the multiplexer: request, answer, data, end, reset and credit, with a window of 1 MiB for each stream.
3. Add the one-shot request: one sealed request and one sealed answer, with the time and a random id (spec 5.4).
4. Write one fixture file with a key exchange and three frames. The Swift side opens the same file.

## Why

Both ends need the same bytes, and the phone end is Swift. A fixture is the contract between them.

## Acceptance check

- The fixture opens in TypeScript.
- A wrong PSK, an old challenge, a doubled frame and a frame out of order all fail.
- A reader that stops reading stops the sender within one window.

## Tests

- A replayed first message opens a session.
- A frame moves to another place in the stream and still opens.
- A stream with no reader fills the memory of the other end.

## Dependencies

None.
