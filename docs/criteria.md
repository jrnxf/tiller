# Criteria map

Each criterion of [the V1 spec](../SPEC.md) (section 15) and of the [event watcher spec](specs/m2-event-watcher.md) that still holds has a test or a named manual check here. The numbers are those of the specs. The criteria of the agents in code went with them (decision [0022](decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)), and those of the webhook path (5, 50, 54 and 56 to 58) went with the server that read it ([tiller with no server](specs/no-server/spec.md)): this page has no row for them. The other specs hold their own acceptance checks, in their issue files.

Kinds: unit (`bun test`), e2e (`bun run test:e2e`), manual.

## Threads

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 2 | A time rule holds across DST | `shared/automations/slots.test.ts` "spring: a skipped local time runs once, at the change", "autumn: a repeated local time has one key for both passes" | unit |
| 6, 12, 14, 15 | A new thread streams, survives a reload, and stops on Stop | `e2e/thread.spec.ts` "a new thread streams, survives a reload, and goes on with the queued message after Stop" | e2e |
| 8, 22 | An approval lets the turn go on, and a restart of the runner keeps the thread | `e2e/thread.spec.ts` "Approve lets the turn go on, and a restart of the runner keeps the thread" | e2e |
| 22 | A push reaches the phone | `runner/push/push.test.ts` "one fact sends one alert, also after a restart", "a push that waits for its next try outlives a restart", `shared/notify/web-push.test.ts`, `shared/notify/thread-push.test.ts`, `shared/notify/apple-push.test.ts`, `shared/notify/live-push.test.ts`, `runner/push/apple.test.ts`, `web/src/sw.test.ts`. See the gaps | unit |
| 24 | Blue only for running | Look at each screen in light and dark before a release: blue marks only a running state | manual |
| 25 | Keyboard and accessibility | An axe scan and a keyboard walk of each screen before a release | manual |
| 28, 68 | `bun run check` passes | Run it before each release (`docs/release.md` step 1) | unit, e2e |

## Gaps

- 22: no automated check sends a push to a real phone, or times it. The tests cover the payload, the subscription and the service worker. `bun run no-server`, by hand, sends one through the push service of Google to a real Chromium.
- 24, 25: the browser audits were removed on 2026-12-01. They scored under 60 and failed on runner font rendering and timing. These criteria are manual now.
