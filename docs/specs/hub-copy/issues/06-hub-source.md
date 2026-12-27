# The hub source in the app

Status: built in PR 698.

Wave 3. Spec: [the hub copy and the mailbox](../spec.md), sections 5.1 (the hub source), 5.7 (the last paragraph) and 5.12, and "done when" item 5.

## What

1. The `hub` kind of `chat/client/threads/sources.ts` sends requests at last. Today it "sends nothing yet".
2. The browser build and the installed web app read the hub at the same origin with the cookie.
3. The Mac app reads it at the base URL `app://app/hub`, through the main process (sign-in issue 10).
4. The list joins the threads of the runner and the copies of the hub. A thread of the Mac shows once: the runner source wins for a thread that its own runner owns.
5. A 401 marks the source `refused` (sign-in issue 08).
6. `web/src/api/thread-sources.ts` adds the hub source when a hub is paired.
7. Each read of the hub source on a cold page load gets its entry in `platform/http/page-reads.ts`. Issue 05 added no entry, because no page read `GET /v1/threads` before this issue.

## Why

Each app reads the hub with the same client code as the runner (sign-in spec section 5.7). The phone home list, its groups and its cards come from `GET /v1/threads` and its stream (spec section 5.12).

## Acceptance check

- The phone list reads the hub and shows the gap fields of a Mac thread. ("Done when" item 5.)
- A thread of this Mac shows once in the Mac app, not twice.
- A new read on a cold page load is listed in `platform/http/page-reads.ts` (moved here from issue 05).
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a thread of this Mac shows twice in the Mac app"
2. Browser test: "the phone list shows no thread of the Mac while the Mac sleeps". Score 75: it is the first reason for the copy (decision 0007, item 7), and only a page with a fake hub proves it end to end.

## Files

Changed: `chat/client/threads/sources.ts`, `chat/client/threads/wire.ts`, `chat/client/threads/store.ts`, `web/src/api/thread-sources.ts`, `platform/http/page-reads.ts`. New: a browser test in `e2e/`.

## Dependencies

Issue 05. Sign-in issues 05 (the cookie) and 10 (the Mac app reaches the hub).
