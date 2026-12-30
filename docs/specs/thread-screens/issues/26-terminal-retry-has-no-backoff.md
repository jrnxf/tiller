# The terminal retries a broken stream each 1s, and nothing says the runner is gone

Status: built in PR 1016. The owner picked option 1. The line sits in the header row of the drawer, not under the screen as in the mock, so the terminal text does not move. The jitter takes up to a fifth off each wait, not the full jitter of the line client. Only a failed read (a throw, a refused answer, or an end with no frame) shows the line: a read that ends after its output reads again at once. A header under 912px shows a short line. Its words give way first, then a tab too narrow for its whole name shows only its number, and only the shown tab keeps its X. When even the numbers do not fit, the other tabs shrink to nothing.

Spec: [the screens of a thread](../spec.md), section 5.16, the terminal drawer.

## What happens

The terminal drawer reads the output of a shell as a stream. When the stream breaks, it waits `RETRY_MS` and reads again (`web/src/components/thread/terminal-view.tsx:196`). `RETRY_MS` is 1000ms (`terminal-view.tsx:18`). The wait does not grow. Only `terminal_unknown` ends the loop (`terminal-view.tsx:190-193`).

So while the runner is gone, the drawer retries each 1s with no end. The screen shows nothing about it.

## Why

The owner types into a terminal that does not answer, and cannot tell why. Each open drawer sends a request each 1s to a runner that is not there.

## What to do

Needs an owner decision. The options:

1. A backoff of 1s, doubling up to 5s, with jitter, plus a "runner not reachable" line in the drawer. **Recommended.**
2. The backoff alone.
3. Keep the 1s retry.

The reasons for the recommendation:

- Comparable products: VS Code waits 0, 5, 5, 10, 10, 10, 10, 10, then 30s between remote reconnect tries. It shows "Attempting to reconnect in N seconds..." with a "Reconnect Now" button ([remoteAgentConnection.ts](https://github.com/microsoft/vscode/blob/4ae3d1ea094af13320e58b80595a1d7bb1bb5283/src/vs/platform/remote/common/remoteAgentConnection.ts), [remote.ts](https://github.com/microsoft/vscode/blob/4ae3d1ea094af13320e58b80595a1d7bb1bb5283/src/vs/workbench/contrib/remote/browser/remote.ts)). ttyd tries once at once after an abnormal close. It shows a "Reconnecting..." overlay, then "Press ⏎ to Reconnect" ([index.ts](https://github.com/tsl0922/ttyd/blob/2922cb89f518bae4d0fcf4d757a7419638fc71fc/html/src/components/terminal/xterm/index.ts)). Both tell the user that the link is gone. Neither retries each 1s without end.
- In the repo: the runner line client already uses this backoff: 1s, then double, at most 5s, with full jitter ([hub copy issue 04](../../hub-copy/issues/04-line-client.md), `runner/hub/liveness.ts:56-63`).

## Acceptance check

- With option 1: with the runner stopped, the drawer waits longer between tries, up to 5s. It shows a line that says the runner is not reachable.
- When the runner comes back, the drawer reads again and the line goes.
- `bun preflight` passes.

## Tests

One unit test of the wait, if it is a pure function, bug name "the terminal retries a gone runner each 1s with no end". No browser test: a unit test can prove the rule.

## Dependencies

None.

<!--
Sources of each fact:
- RETRY_MS and the retry loop: read, web/src/components/thread/terminal-view.tsx:17-18 and :188-197 on origin/main 78884c641.
- No line on screen during the retry: read, the same loop on origin/main 78884c641.
- The backoff of the runner line client: read, runner/hub/liveness.ts:56-63 and docs/specs/hub-copy/issues/04-line-client.md:16 on origin/main 78884c641.
- Comparable products: a web read of the linked source files on 2026-12-25. Each line was not opened again here.
-->
