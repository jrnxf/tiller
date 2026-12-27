# Usage and the quota bar read the runner

Status: open.

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 7.

## What

1. The Usage section of the settings dialog (`web/src/routes/usage.tsx`) shows only "This Mac": the plan windows of each provider of the runner of the window, from `/v1/limits` and `/v1/providers` through `web/src/api/limits.ts`. It makes no read of `/api/usage`.
2. The parts that count runs of the agents in code leave the section: the plan windows of the host, the API credits of the month, the runs by day, the budget of each agent and the link to `/agents/$agentId`.
3. The quota bar at the foot of the sidebar (`quotaOfLimits` in `web/src/components/workspace/parts.tsx`) reads `/api/usage` when the window has a hub, and the runner when it has none. It reads the runner only. The usage line of the phone home list (`web/src/components/phone-home.tsx`) shows from 80% of the host week: it reads the runner too.
4. The hub carries no limits of a runner today (`rg limits platform/hub chat/protocol/line.ts` finds none). So a browser or a phone with no runner has no limits to show. The section then shows one line, "A Mac with tiller shows its limits in its own window.", the quota bar does not show, and the phone shows no usage line. Limits of each runner through the hub are a build of their own (spec section 7).
5. `usageQuery`, `useUsage`, `useSuspenseUsage` and the types of `/api/usage` leave `web/src/api/queries.ts` when no file that stays reads them. The agent screens of the agents in code still read `usageQuery` until issue 11, so keep what they need.

## Why

`/api/usage` counts runs of the agents in code and reads their budgets. It goes with the engine. The owner still needs the plan windows, and the runner already knows them.

## Files

`web/src/routes/usage.tsx`, `web/src/api/limits.ts`, `web/src/api/limits-view.ts`, `web/src/api/usage-view.ts`, `web/src/components/thin-sidebar.tsx`, `web/src/components/shell.tsx`, `web/src/components/workspace/parts.tsx`, `web/src/components/phone-home.tsx`, `web/src/api/queries.ts`, `web/src/app/skeletons.tsx` (the Usage skeleton).

## Acceptance check

- A production build in a browser, signed in to a throwaway service: the Usage section shows the line of item 4, and the network log holds no request to `/api/usage`.
- The shell with no hub shows "This Mac" as today (`desktop/e2e/settings.spec.ts` passes).
- The skeleton of the section has the shape of the loaded section: no part moves when the data comes.
- Screenshots before and after of the Usage section and of the quota bar, light and dark, at 1280px and 390px, in the pull request.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None is new: the view models of the limits have their tests (`web/src/api/limits-view.test.ts`).

To delete: none. `web/src/api/usage-view.ts` has no test file. Its functions that only the parts of item 2 use go.

## Size

About 400 lines, most of them deleted.

## Dependencies

- None.
- It can run at the same time as issues 03 to 07, 09 and 10. It changes `web/`, so merge `origin/main` after the "hidden names" build merges.
