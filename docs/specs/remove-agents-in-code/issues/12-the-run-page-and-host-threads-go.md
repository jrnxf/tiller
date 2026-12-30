# The run page goes, and host threads leave the thread list

Status: built in PR 1140. Changed from the plan: see "What changed from the plan".

Wave 3. Spec: [remove the agents in code](../spec.md), section 5, task 7, the second web part, and section 3, coupling 1.

## What

The thread list:

1. A host thread is a run chain of the agents in code. The hub lists it in `GET /v1/threads` and its stream with `runner: "host"`, when the reader asks with `host=include` (hub copy spec 5.14). After this issue no reader asks, and no client knows a host thread.
2. `chat/client`: `threads/host.ts` goes, with `writeHostSeen`, `writeHostSnooze`, `writeHostTitle`, `writeHostSettle` and `NO_HOST_PATH`. `SourceConfig.hostThreads` goes (`threads/sources.ts`, `store.ts`, `join.ts`), and so do the place kind `host`, the profile waits of a host source (`threads/profile-waits.ts`, the `profiles` field of a page in `wire.ts` and `list-stream.ts`) and the host branch of `needs-you.ts`. The setting `RunsOn` with the value `host` in `chat/client/settings.ts` stays: it is for a host runner that speaks the protocol (decision 0014, item 4).
3. `chat/protocol/thread.ts`: `HOST_THREADS_QUERY` and `wantsHostThreads` stay until issue 13 removes the hub side. `HOST_RUNNER` stays in the protocol, with a comment that no hub sends it any longer: an app that is older than this issue may still read a hub that is older too.
4. The web app: `web/src/api/protocol-source.ts` no longer returns null for a host row, `place-chip.tsx`, `row-menu.tsx` and `thread/thread-view.tsx` lose their host branch, and `web/src/app/repository-rows.ts` no longer reads `/api/threads/sidebar`.

The pages:

5. `/threads/$threadId` opens the thread view for an id that the runner or the copy of the hub holds. For any other id it shows the line of today, "No thread has this id." in the browser and "No such thread on this Mac or the hub." in the shell. It never reads `/api/runs`.
6. `/runs/$runId` and `/approve/$runId` open the removed page of issue 11: add both to `removedPath`. The id of a run is not the id of a runner thread, so no redirect to `/threads/<id>` is right.
7. These files go: `web/src/routes/run.tsx`, `approval.tsx`, `new-thread.tsx` (the agent form, which issue 02 took out of the route), `web/src/components/run/`, `phone-approval.tsx`, `start-dialog.tsx`, `handoff-dialog.tsx`, `credential-banner.tsx`, `offer-actions.tsx`, `profile-wait-rows.tsx`, `repository-field.tsx`, `workflow-line.tsx`, `new-thread/composer.tsx`, `mention-menu.tsx`, `run-now.tsx`, the three state files of `web/src/app/` (`handoff-dialog-state.tsx`, `live-runs.tsx`, `start-dialog-state.tsx`), `use-watch-run.ts`, and `repository-view.ts`, `run-changed.ts`, `run-pick.ts`, `session-source.ts`, `sse.ts`, `transcript.ts` of `web/src/api/`.
8. The files that stay lose their last imports of them: `shell.tsx` (6 imports: the three providers, the banner and the two dialogs), `routes/machines.tsx` (`useLive`: the Host detail no longer links to `/runs/$runId` and shows no live run), `new-thread/pickers.tsx` (move `ListError`, `NetworkLine` and `RepositoryPick` to it, or drop what only the agent form used), `lib/thread-defaults.ts` (`DEFAULT_EFFORT`), `routes/protocol-thread.tsx` (`threadFaceKey`: move it out of `components/run/kept-face.ts` first), `thin-sidebar.tsx`, `app/skeletons.tsx` and `api/queries.ts`.
9. `chat/client`: a file that only the run page used goes (`bun scripts/cut-list.ts --files` shows it as "goes" after item 7). Check `run-stream.ts`, `session-stream.ts`, `transcript.ts` and `items.ts`: each has an importer that stays today.
10. `web/public/sw.js` and `platform/notify/urls.ts` do not change here: an old push message keeps its `/runs/<id>` link, and item 6 gives it a page.

The browser tests:

11. These files test the run page and go: `approval-states`, `cancel`, `controls`, `end-of-run`, `follow-up`, `live-states`, `manual-start`, `phone-approval`, `restart`, `run-view`, `steer`, `stop-retry` and `waiting-state` of `e2e/`, with `e2e/support/live-checks.ts` and `live-frames.ts`. `e2e/end-anchor.spec.ts` tests the scroller of a thread on a run: port it to a thread of the copy, with the line client of `e2e/hub-list.spec.ts`, or delete it and name the test of `desktop/e2e/thread-scroll.spec.ts` that guards the same bug.
12. `e2e/support/service.ts` still starts the fake service. It needs no recording of a run after this issue.

## What changed from the plan

1. The app leaves a host row out where it reads the wire (`chat/client/threads/wire.ts`), so no part after it knows one. The `profiles` frame of the list stream goes too.
2. The event stream `/api/events` stays: it carries the changes of automations and of repository marks. `web/src/api/live-changes.ts` follows it in place of `sse.ts` and `live-runs.tsx`.
3. A hub that does not answer now fails the thread page with its error. Without the run page behind it, the page would say "No thread has this id.", which is wrong.
4. The defaults of the agent form leave Settings > General (Model, Effort, Agent). Only that form read them, and their choices came from `/api/agents`.
5. `platform/http/engine-page-reads.ts` goes: no page makes one of its reads.
6. `e2e/replay.ts` goes from issue 15, because it recorded the run page. `e2e/shape.ts` keeps the check of the new thread page, and `docs/skeleton-shape.md` takes its part of `docs/replay.md`.
7. More files had no importer left and went: `app/skeletons.tsx`, `new-thread/pickers.tsx`, `lib/thread-defaults.ts`, `lib/picker-faces.ts`, `hooks/use-uploads.ts`, `hooks/use-focus-after-list.ts`, `components/model-pick.tsx`, the parts of `components/review/` without the line counts, and the views `chat.ts`, `failure.ts`, `failure-cause.ts`, `credential-view.ts`, `approval-note.ts`, `model-pick-view.ts`, `new-thread-view.ts`, `review.ts`, `view.ts` and `live-frames.ts` of `web/src/api/`. The package `@tanstack/react-pacer` goes with them. `sseFrames`, `timeLabel`, `minutesLabel`, `modelName` and `itemIdOfStep` leave `chat/client`: only the run page called them.

## The deleted browser tests

`e2e/hub-thread.spec.ts` is new. It starts the real runner core on the real line, with a driver that plays a script.

| Flow | Deleted from | The test on a thread |
|---|---|---|
| Start and stream, a reload during a turn, no console error | `manual-start`, `run-view`, `live-states` | "a new thread streams, survives a reload, and goes on with the queued message after Stop" (score 95) |
| Cancel | `cancel`, `stop-retry` | The same test |
| Steer | `steer`, `stop-retry` | The same test: on a thread, a message during a turn waits for the next turn |
| A follow-up | `follow-up`, `end-of-run` | The same test: the second turn |
| An approval that waits, on the phone too | `approval-states`, `controls`, `phone-approval`, `waiting-state` | "Approve lets the turn go on, and a restart of the hub keeps the thread" (score 85). From the list: `desktop/e2e/needs-you.spec.ts`, "an approval answers once from the filter, and its row leaves it" |
| Retry | `controls`, `stop-retry` | `desktop/e2e/needs-you.spec.ts`, "a failed thread shows Retry in the filter, and a click retries once" |
| A restart keeps the history | `restart` | "Approve lets the turn go on, and a restart of the hub keeps the thread" |
| The scroller | `end-anchor` | "a scroll away from the end keeps the text in place when a block above grows" (score 62). The End key now keeps the follow, so the test leaves the end with an arrow key |

No browser test on a thread watches each painted frame, as `live-states`, `end-of-run`, `waiting-state` and `stop-retry` did on the run page. The timing rules have unit tests: `web/src/components/thread/live-hold.test.ts` and `live-row.test.ts`.

## The lines that lost their last test

From `bun test --coverage` before and after, for the files that stay:

- `chat/client/run-stream.ts`: the cases `model.refusal` and the new form of `model.spend`. `session-stream.ts`: the case `clock` of the session view. `turns.ts`: the title of reused steps and the reply of a run with only a result. `items.ts`: the host items placed by step. Only an app that installs the chat parts from the registry reaches them.
- `web/src/components/ai/prompt-input.tsx` (`PromptInputButton`), `ai/thinking.tsx` (the end of `idleSince`), and the parts `combobox`, `dropdown-menu`, `input-group` and `label` of `ui/`: markup that a test of the agent form rendered.

`web/src/api/refresh.ts` lost its test too, and has a new one.

## A bug that this work found, not fixed here

A browser that follows a live thread through the hub can lose the first words of a reply until the step ends or the page reloads. The hub sends a live delta at once, and the `step.start` entry waits for the copy. `onStep` of `chat/client/thread-log.ts` drops a delta of a step that it does not know. It failed 4 of 8 runs with a delta right after the start of its step, and 0 of 8 with a pause between them. The bug was there before this issue.

PR 1147 fixes it. It also gives a second page the words of a step that was open before it.

## Why

The run page is the last screen of the agents in code. Host threads open only on it, so they leave the list in the same pull request. After issue 02, the browser and the phone open and start a runner thread through the hub, so nothing that the owner uses needs the run page.

## Files

The files of items 2 to 12, `web/src/router.tsx`, `web/src/lib/removed-path.ts`, `platform/http/page-reads.ts`, `web/src/api/fake-source/`, `docs/testing.md` (the count of browser tests), `scripts/cut-list/products.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `bun scripts/cut-list.ts --couplings` shows no pair of `web/` and none of `chat/`.
- A real run on a production build against a throwaway service with a fake runner on the line, at 1280px and at 390px: a new thread starts, streams and takes a follow-up through the hub. `/runs/<any id>` and `/approve/<any id>` show the removed page. `/threads/<an unknown id>` shows "No thread has this id.". The thread list holds no host row, also when the database holds runs.
- The network log of each page holds no request to a path under `/api/runs`, `/api/threads`, `/api/agents`, `/api/handoffs`, `/api/credentials` and `/api/approvals`.
- Screenshots before and after of the thread list and of one old run link, light and dark, at both widths, in the pull request.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. New cases in the unit test of `removedPath`: "the push message of a run that ended last week opens an error page" (`/runs/<id>?handoff=open`, `/approve/<id>`).
2. New, a unit test in `chat/client/threads/`: "a host row of an older hub breaks the thread list". A page with a summary of `runner: "host"` gives a list with no such row and no throw.

To delete: the 13 browser test files of item 11 (24 tests), and the unit tests of the files of items 7 and 9. `docs/testing.md` asks that no deleted test is the only test of a line that stays. For the shared chat parts (`web/src/components/chat/`, `chat/client/`), run `bun test --coverage` before and after and list each line of a file that stays that lost its last test. For the browser tests, name for each deleted file the test of `desktop/e2e/` or `e2e/hub-list.spec.ts` that guards the same flow on a thread: start and stream, cancel, steer, a follow-up, a question that waits, a reload during a turn. If one flow has no test on a thread, add it there in this pull request and score it.

## Size

About 22,000 lines deleted (the cut list counts 6,452 lines in `components/run/` alone) and about 400 added.

## Dependencies

- Issues 02 and 11.
- The "hidden names" build is merged.
- It can run at the same time as issues 03 to 07, 09 and 10. This issue does not change `platform/http/routes/threads.ts`: the hub side of the host threads goes in issue 13.

## Rollback

It changes no table and no route of the service. A service that goes back one version shows the run page and the host threads again.
