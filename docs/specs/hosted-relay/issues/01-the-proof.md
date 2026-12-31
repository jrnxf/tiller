# The proof on the real network

Status: accepted. Alerts only: each line about sockets, tags, frames or the tunnel is dropped.

Wave 1. Spec: [the hosted relay](../spec.md).

## What

1. Deploy the prototype relay of section 6 to a test address, after the go of the owner. It holds no key of Apple.
2. Run the measurements of section 6.2 through it: a request, a live event, a 50 MiB file, a reconnect.
3. Measure what section 6.5 lists: the wake of an object that hibernates, the billed duration for each frame, and what a deploy does to open sockets.
4. Send one push from a Worker to the sandbox of Apple, when the owner has a push key.
5. In the simulator: open a web page of the runner on a URL scheme of the app (spec 5.6). Done with a runner on loopback, with no tunnel.

## Why

Each number of the spec is from one Mac with all parts local. The delay, the wake and the bill exist only on the real network.

## Acceptance check

- The spec has a number for each line of section 6.5, or the reason why none exists.
- The price table of section 7 uses the measured duration, not 1ms.
- Question 5 of the spec has its answer.
- The test relay is removed after the run.

## Tests

- None. A proof adds no test.

## Dependencies

The go of the owner for a deploy (question 2 of the spec).
