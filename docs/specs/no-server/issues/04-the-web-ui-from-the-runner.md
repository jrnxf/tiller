# The web UI from the runner

Status: not started.

Wave 1. Spec: [tiller with no server](../spec.md), section 5.4.

## What

1. The door serves the production build of `web/`: the page for each app path, the hashed assets with an immutable cache, and the security headers that the service sends today.
2. The Mac app and the release asset of the runner carry the build (`scripts/build-runner.ts`). Measure the size that it adds and write it into spec section 2.
3. The page picks its source by where it runs: the bridge in the shell, else the runner at the page origin. A page with no session shows the pairing screen of today, and its link redeems at the door.

## Why

The phone needs the page, and one version of page and runner needs no version check.

## Acceptance check

- A production build loads from the door with no console error, shows a thread, and sends a message that starts one turn.
- It holds at a phone width and at a desktop width.

## Tests

- One browser test of the door: pair, open a thread, send a message, reload. Its value is 90 or more: it is the core promise with no server.

## Dependencies

03.
