# The hub line and the hub source go

Status: not started.

Wave 5. Spec: [tiller with no server](../spec.md), section 7.

## What

1. Remove `runner/hub/` with its paths, settings and store rows, the hub source of the web app, the hub bridge of the desktop app (`desktop/main/hub.ts`), and the hub parts of Settings.
2. Keep what other code uses under a name with no hub in it.

## Why

One route.

## Acceptance check

- The Mac app and the page at the door work with no hub. No request goes to one.

## Tests

- None new. A test of a removed part goes with it.

## Dependencies

18, and it passed.
