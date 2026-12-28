# Criteria map

Each criterion of [the V1 spec](../SPEC.md) (section 15) and of the [event watcher spec](specs/m2-event-watcher.md) that still holds has a test or a named manual check here. The numbers are those of the specs. The criteria of the agents in code went with them (decision [0022](decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)): this page has no row for them. The other specs hold their own acceptance checks, in their issue files.

Kinds: unit (`bun test`), e2e (`bun run test:e2e`), manual.

## Threads and the service

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 2 | A time rule holds across DST | `shared/automations/slots.test.ts` "spring: a skipped local time runs once, at the change", "autumn: a repeated local time has one key for both passes" | unit |
| 6, 12, 14, 15 | A new thread streams, survives a reload, and stops on Stop | `e2e/hub-thread.spec.ts` "a new thread streams, survives a reload, and goes on with the queued message after Stop" | e2e |
| 8, 22 | An approval lets the turn go on, and a restart of the hub keeps the thread | `e2e/hub-thread.spec.ts` "Approve lets the turn go on, and a restart of the hub keeps the thread" | e2e |
| 22 | A push reaches the phone | `platform/notify/web-push.test.ts`, `platform/notify/thread-push.test.ts`, `web/src/sw.test.ts`. See the gaps | unit |
| 24 | Blue only for running | Look at each screen in light and dark before a release: blue marks only a running state | manual |
| 25 | Keyboard and accessibility | An axe scan and a keyboard walk of each screen before a release | manual |
| 28, 68 | `bun run check` passes | Run it before each release (`docs/release.md` step 1) | unit, e2e |

## The parked receive path

No part of the service reads this path now ([Webhooks](host.md#webhooks)). Its tests stay, so it still works when a part needs it.

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 5 | A signed webhook starts one run | `platform/triggers/webhook.test.ts` "a delivery with a bad signature reaches the receiver", "a delivery that the sender repeats starts a second run" (each name is the bug that the test catches) | unit |
| 50 | The relay answers 404, one 401, 413 and 202 | `relay/src/index.test.ts` "gives one answer to an agent with and without a secret", "answers 413 to a declared length above 64 KiB", "answers 413 to one counted byte above 64 KiB", "answers 202 and queues the id, time, headers and bytes" | unit |
| 54 | A queue duplicate starts no second run | `platform/triggers/relay.test.ts` "a message that comes again after a lost acknowledge starts no second run" | unit |
| 56 | A stop in the middle of a batch loses no message | `relay.test.ts` "a stop in the middle of a batch ends the batch and leaves the rest in the queue" | unit |
| 57 | A database that is down for 10m loses no message | `relay.test.ts` "a database that is down for 10 minutes loses no message and uses 3 attempts or fewer" | unit |
| 58 | A pull refused for 15m sends one notification, and one more after | `relay.test.ts` "a pull refused for 15 minutes sends one notification, and one more when it works again" | unit |

## Gaps

- 22: no automated check sends a push to a real phone, or times it. The tests cover the payload, the subscription and the service worker.
- 24, 25: the browser audits were removed on 2026-12-01. They scored under 60 and failed on runner font rendering and timing. These criteria are manual now.
- 50 to 58: the tests use a fake queue. No check drives the real relay while the path is parked.
