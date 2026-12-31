# The relay Worker

Status: accepted. Alerts only: each line about sockets, tags, frames or the tunnel is dropped.

Wave 2. Spec: [the hosted relay](../spec.md).

## What

1. Add `relay/` as a workspace: a Worker and the Durable Object class `Machine`, with the hibernation API.
2. The runner socket: the first runner claims the address with its signing key, and each later connect signs a challenge.
3. The phone socket: a device tag that the runner registered, or the one-time tag of a pairing.
4. Forward frames by channel, and read nothing else (spec 5.4).
5. Keep for each machine only what rule 3 of the spec names.
6. Deploy from `main` with Cloudflare Workers Builds.

## Why

It is the one part that both ends can reach with an outgoing connection.

## Acceptance check

- Two sockets of a local test pass frames both ways, in order.
- A second runner with another key gets no socket.
- A phone with no tag, or with a removed tag, gets no socket.
- A dump of the storage of an object holds no byte of a frame.

## Tests

- A stranger who knows the address of a machine takes its runner socket.
- A removed device still reaches the runner.
- The object keeps a frame after it forwarded it.

## Dependencies

Task 1.
