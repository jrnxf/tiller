# Alerts through the relay

Status: accepted. Alerts only: each line about sockets, tags, frames or the tunnel is dropped.

Wave 3. Spec: [the hosted relay](../spec.md).

## What

1. The relay: `POST /m/<machine>/push` takes a token slot and the payload of PR 1270, signed by the runner. It adds the topic and the provider token, and sends to Apple.
2. The relay makes the same provider token in each copy of the Worker: a fixed time step and a deterministic signature (spec 2.4).
3. The runner: a second route in the sender, "through the relay", beside the owner's own key. It registers each push token at the relay.
4. Settings of the Mac app: the switch "Alerts through the tiller relay", with the privacy text.
5. The Live Activity and the widget use the same route.

## Why

The App Store app has one push key. Without this part each person needs an own Apple account, also with Tailscale.

## Acceptance check

- Against the local HTTP/2 server, a request of the relay has the right topic and the box of the runner, unchanged.
- A 410 of Apple removes the token at the relay and in the runner.
- The limits of spec 5.9 for pushes hold.
- The relay holds no text of an alert after the send.

## Tests

- A send with a signature of another machine reaches Apple.
- A machine over its limit still sends.
- The relay or its log holds the box after the send.

## Dependencies

Task 2. The key of Apple, from the owner.
