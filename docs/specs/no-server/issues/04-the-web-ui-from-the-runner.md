# The web UI from the runner

Status: built in PR 1165. Changed from the plan:

- The door marks the page with one tag, and the page reads it before its first request. So one web build serves the hub, the Mac app and the door.
- `GET /v1/new-thread` gives the folders and the providers at the door. `GET /v1/providers` left the list of the door, because it names the arguments of an ACP agent, and those can hold a key.
- The door takes each command that a phone could send through the hub: `option.set`, `thread.update`, `thread.delete`, the git commands and the pull request commands. `reminder.post` stays closed.
- The page hides what has no path yet: notifications, machines, terminals, and the trust and setup dialogs. It hides the automation screens too: the door serves their paths, and issue 13 brings the screens. It registers no service worker until the push task.
- Some refusals of the runner still say "this Mac" (`runner/github/`, `runner/tools/pr.ts`), because the runner writes that text and does not know who reads it.
- A page with no session still prints a 401 in the console, because the page cannot read its own cookie.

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
