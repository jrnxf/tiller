# The page files in the service worker

Status: built in PR 1170. Changed from the plan:

- The page and the files with a fixed name (icons, manifest) come from the machine first. The saved ones open after 2 s with no answer, or at an answer of 500 or more. Only the files under `assets/` come from the cache first. With the cache first for the page, a new version would need two reloads.
- The files of two older builds stay, so a tab that is still open on an old build can load a screen that it did not open before.
- `theme.js` gets the hash of its content in its name at the build. It was the one script of the page that two builds shared by name.
- `page-layer.js` is not saved, because the frame of a note loads it from an opaque origin. A note that is a page does not draw while the machine is away.
- WebKit did not run, because its system libraries are missing on the test machine.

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
