# The page files in the service worker

Status: not started.

Wave 2. Spec: [tiller with no server](../spec.md), section 5.5.

## What

1. `web/public/sw.js` gets a `fetch` handler that keeps the files of the present build and serves the page from them when the door gives no answer.
2. A new build replaces the old files in one step. An open page keeps the files that it loaded. No answer of `/v1/` enters this cache.

## Why

The installed app opens with no connection.

## Acceptance check

- The installed page opens while the door is closed.
- A new version shows after one reload, and never as a mix of two builds.

## Tests

- "after an update my phone shows a blank page"
- "the app does not open on the train", in the browser test of the door when its score is 60 or more.

## Dependencies

04.
