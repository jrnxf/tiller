# The shape check of the new thread page measures a dev build, which runs each effect twice

Status: built in PR 1204. Found in the shape check work of the UI fine-tune build. Changed from the plan: see "Changed from the plan".

Spec: [the desktop shell](../spec.md), section 4, rule 7 (skeleton rows in the shape of the final rows, with no layout shift). The check is `bun run shape`, in `docs/skeleton-shape.md`.

## What happens

`bun run shape --page new-thread` builds the web app with `--mode development` into `build/web-dev` (`e2e/shape.ts`, the `devDist` folder and the build step in `main`). It needs a dev build, because the fake thread source loads only when `import.meta.env.DEV` is true (`web/src/api/thread-sources.ts`, `fakeSource`).

The app renders in `<StrictMode>` (`web/src/main.tsx`). In a dev build, React mounts each component, unmounts it and mounts it again, so each effect runs twice and each first read can start twice. A production build runs each effect once.

So the new thread page that the check measures is not the page that a user gets. `docs/replay.md` (gone since PR 1140) already named this risk for the run page: "A dev build runs each effect twice, which cancels a run read that takes over 1s". That is why `--page run` used a production build. The section did not say that `--page new-thread` still had the risk.

No measure shows a difference on the new thread page today. The check exits 0 at 195, 270, 302 and 390px on origin/main. That proves only that the dev page holds its shape.

## Why

The shape check is the gate for layout shift on this page. A move that comes only from a second effect run fails the check with no flaw in production. A move that a production timing shows, such as a read that ends before the first paint wait, can pass in dev. Each case costs a fix round or lets a shift ship.

## What to do

1. Build the new thread check as a production build that keeps the fake source. Pass `--mode production` and define `import.meta.env.DEV` as `true` for that build only, in a Vite config of the check. Keep the build out of `web/dist`, as now, because the package check fails on a build with the fake source.
2. If the fake source cannot load in a production build, render the check build without `<StrictMode>` instead, behind a build flag that only the check sets.
3. Update `docs/skeleton-shape.md`: say which build the check measures, and why.
4. Run `bun run shape` at 195, 270, 302 and 390px before and after, and put the frame moves of both in the PR.

## Acceptance check

- `bun run shape` measures a build where each effect runs once.
- The production bundle (`web/dist`) still has no fake source: the package check passes.
- `bun preflight` passes.

## Changed from the plan

- `docs/replay.md` and the `--page` option went with the run page in PR 1140. `docs/skeleton-shape.md` holds the text of the check now, and the new thread page is its only page.
- No Vite config of the check. `e2e/shape.ts` calls `build()` of Vite with `web/vite.config.ts` and the one changed value, so there is no second config to keep in step.
- The output folder is `build/web-shape`, because it is no dev build.

## Result

- A counter in an effect of each component of the page, at 390px on a first visit: 2 runs in each mounted component on the dev build, 1 on the new build.
- The check exits 0 at 195, 270, 302 and 390px on both builds, with the same frames apart from their times. The dev build hid no layout shift.

## Tests

No new test. The shape check is the check.

## Dependencies

None.

<!--
Sources of each fact:
- The dev build of the check: read, e2e/shape.ts on origin/main e79e35b04.
- The DEV gate of the fake source: read, web/src/api/thread-sources.ts fakeSource on origin/main e79e35b04.
- StrictMode: read, web/src/main.tsx on origin/main e79e35b04.
- The run page note: read, docs/replay.md, section "Check the shape of a skeleton", on origin/main e79e35b04.
- Exit 0 at four widths: bun run shape with the every-frame rule, this build's sweep on origin/main e79e35b04.
-->
