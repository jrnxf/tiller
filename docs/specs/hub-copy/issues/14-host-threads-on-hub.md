# The host threads in the thread list of the hub

Status: built in PR 985.

Wave 6. Spec: [the hub copy and the mailbox](../spec.md), section 5.14, and decision 6.2 item 9.

## What

1. `GET /v1/threads` of the hub also lists the host threads, as summaries with `runner: "host"`.
2. The map of `chat/client/threads/host.ts` moves to the service, so each app reads one list.
3. A host summary carries `pullRequests` from `pull_request_states` and `snoozedUntil`, as the host API gives them today.
4. A host thread opens in the run page of today. Its stream stays on the host paths until the host runner spec.
5. The browser build drops the host-thread source and reads the hub source only (desktop shell spec section 5.4).
6. The run profiles of the host that wait for the owner ride beside the host threads, so Needs you still counts them (desktop shell issue 21, added after PR 999).

## Why

One list for each app, and the browser build loses its second source (decision 6.2 item 9). The host runner moves to the rule of one writer in a spec of its own (decision 0014, item 4). Until then the host threads ride in the same list.

## Acceptance check

- The browser build shows the same host threads as before, from the hub source only.
- A host thread still opens in the run page.
- `bun preflight` passes.

## Tests

1. "a host thread drops its pull requests on the move to the hub list": `platform/http/hub-host-threads.test.ts`, "host summaries keep their pullRequests and snoozedUntil on the hub list".

## Files

Changed: `chat/client/threads/host.ts` (its map moves to the service), `chat/client/threads/sources.ts`, `web/src/api/thread-sources.ts`, `platform/http/routes/threads.ts`, `platform/db/pull-states.ts`.

## Known gaps

- A change that sends no signal (a stored pull request state, a snooze that ends, a deleted run) reaches the list within 15s (`HOST_REFRESH_MS`), not at once.
- A host pull request has no title and no checks, as the host stores none. Its chip is neutral: "Open", "Merged", or the number only while no state is stored. The owner label leaves it out.

## Dependencies

Issues 05 and 06.
