# Usage and the quota bar read the runner

Status: built in PR @@PR. Changed from the plan: the owner changed item 4 on 2026-12-27. See "What changed from the plan".

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 7.

## What

1. The Usage section of the settings dialog (`web/src/routes/usage.tsx`) shows only the plan windows of each provider: of the runner of the window in the shell ("This Mac"), and of each Mac through the hub in a browser ("Plan limits"). It makes no read of `/api/usage`.
2. The parts that count runs of the agents in code leave the section: the plan windows of the host, the API credits of the month, the runs by day, the budget of each agent and the link to `/agents/$agentId`.
3. The quota bar at the foot of the sidebar (`quotaOfLimits` in `web/src/components/workspace/parts.tsx`) reads `/api/usage` when the window has a hub, and the runner when it has none. It reads the runner only. The usage line of the phone home list (`web/src/components/phone-home.tsx`) shows from 80% of the host week: it reads the runner too.
4. The owner decided on 2026-12-27: "Carry the usage of the Mac to the phone". The hub carried no limits of a runner. Now the runner sends its plan limits in the `machine` frame, and the hub gives the last ones in `GET /v1/runners` ([thread protocol](../../thread-protocol/spec.md) 5.30). So a browser or a phone shows the plan usage in the quota bar, in the line from 80% of the week and in the Usage section. With the Mac off, it shows the last numbers with their age, and none for a window that has reset.
5. `usageQuery`, `useUsage`, `useSuspenseUsage` and the types of `/api/usage` leave `web/src/api/queries.ts` when no file that stays reads them. The agent screens of the agents in code still read `usageQuery` until issue 11, so keep what they need.

## Why

`/api/usage` counts runs of the agents in code and reads their budgets. It goes with the engine. The owner still needs the plan windows, and the runner already knows them.

## Files

`web/src/routes/usage.tsx`, `web/src/api/limits.ts`, `web/src/api/limits-view.ts`, `web/src/api/usage-view.ts`, `web/src/components/thin-sidebar.tsx`, `web/src/components/shell.tsx`, `web/src/components/workspace/parts.tsx`, `web/src/components/phone-home.tsx`, `web/src/api/queries.ts`, `web/src/app/skeletons.tsx` (the Usage skeleton).

## Acceptance check

- A production build in a browser, signed in to a throwaway service with a throwaway runner: the three places show the numbers of the runner, then their age when the runner stops. The network log holds no request to `/api/usage`.
- The shell with no hub shows "This Mac" as today (`desktop/e2e/settings.spec.ts` passes).
- The skeleton of the section has the shape of the loaded section: no part moves when the data comes.
- Screenshots before and after of the Usage section and of the quota bar, light and dark, at 1280px and 390px, in the pull request.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "One plan window that the hub cannot read closes the line of the Mac, or hides the other windows": `platform/http/hub-threads.test.ts`.
2. "The phone shows the last number of a Mac that is off as a live one, or shows it after the reset": `web/src/api/limits-view.test.ts`.
3. "Two Macs with one account show the plan two times, or the older number": the same file.
4. "The frame leaves the Mac without the limits": one more assertion in the `machine` test of `runner/hub/liveness.test.ts`.

To delete: the tests of `quotaOf`, with the function.

## Size

About 400 lines, most of them deleted.

## Dependencies

- None.
- It can run at the same time as issues 03 to 07, 09 and 10. It changes `web/`, so merge `origin/main` after the "hidden names" build merges.

## What changed from the plan

1. A field of the `machine` frame, not a new frame or an ask. The frame goes each minute, the hub stores it already, and `GET /v1/runners` gives it already, so the hub needed no new code. An ask, as `new.ask`, gives nothing while the Mac is off.
2. The runner answers with the same read as `GET /v1/limits`, so a paired runner asks Codex for its limits each 10m, also with no window open.
3. A number of a Mac that is online shows its age too, once its reading is 15m old. Claude gives its limits only with a turn.
4. The line "Pair a hub to see the runs and the spend of your agents." left the shell: a hub shows neither now.
5. The page preloads name `/v1/runners` for each page, and `/api/usage` only for the agent screens.
6. The limit line of the composer still reads only the runner of the window.
