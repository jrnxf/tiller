# Spec: threads and the dashboard, one app with two views

Status: built and shipped (PRs 366 to 383), and issue 06 (the repository groups): the owner answered question 6.6 on 2026-12-26 with a drag that sets the order of the groups. Replaced in part by the [desktop shell spec](../desktop-shell/spec.md): its section 5.15 lists what this spec loses and what it keeps.
Date: 2026-12-15.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Today the app is a dashboard. The sidebar lists the screens and the agents, and a run starts from a dialog. The owner works in threads most of the time, so the app opens on a new thread, and the dashboard becomes a place the owner visits.

The change is a success when all of these are true:

1. The sidebar has two views, Threads and Dashboard, and one row at its foot swaps them.
2. The app opens on a new thread.
3. A swap by pointer moves as section 4.3 says. A swap by key has no motion.
4. Each link that works today still opens its page.

## 2. Facts

| Fact | Where |
|---|---|
| The sidebar is one component. It holds the logo with a "Start a run" button, the Search row, the six screens, the Agents list and the Settings row. A narrow window shows the same component in a sheet | `web/src/components/shell.tsx` (`Sidebar`, `ShellBody`) |
| The six screens are Home, Runs, Known issues, Schedule, Machine and Usage. The "Go to" group of the palette reads one list | `web/src/components/nav.ts` (`screens`), `web/src/components/palette-view.ts` (`goToTable`) |
| Home is at `/`. The other screens are at `/runs`, `/known-issues`, `/schedule`, `/machine` and `/usage`. An agent is at `/agents/$agentId`, a thread at `/threads/$threadId`, a run at `/runs/$runId`, the settings at `/settings` | `web/src/router.tsx` |
| A thread exists in the data model: a first run and its follow-ups and retries, which share `chain`. The thread link is the id of the first run. The run page and the thread page draw the same thread view | `platform/http/api-types.ts` (`ApiThread`), `web/src/routes/run.tsx` |
| `GET /api/threads` pages the threads, 50 for each page, in the order of the feed. It groups by status, day, agent or nothing. It has no group for a repository, and `ApiThread` names a repository only through its pull request | `web/src/api/queries.ts` (`threadFeedQuery`), `platform/db/threads.ts` |
| One event stream gives the live runs to the whole shell. Each live run has its state, its `chain` and the title of its thread. A run change refreshes the stored feeds | `web/src/app/live-runs.tsx`, `ApiLiveRun` |
| The Home row shows a badge today: the number of live runs in the state `waiting` | `shell.tsx` (`waiting`) |
| No "new thread" page exists. A run starts from the start dialog, which the plus button, the `N` key and the command menu open | `web/src/components/start-dialog.tsx`, `web/src/app/start-dialog-state.tsx` |
| A one-key shortcut has one check (no modifier, not in a field, no open layer). No two-key chord exists | `web/src/lib/shortcut.ts` (`isShortcut`) |
| The router takes a `viewTransition` option on a link and on a navigation (version 1.170.46, read from the installed types) | `@tanstack/react-router` |
| Two browser tests open `/` and use the sidebar: the manual start (the "Start a run" button in the sidebar) and the console-error check (the "Usage" link) | `e2e/manual-start.spec.ts`, `e2e/run-view.spec.ts` |

No data exists on how often the owner swaps the views, or on which thread order the owner reads fastest. Where a recommendation below has no data, it says so.

## 3. Rules

1. Base UI for each primitive. No new dependency for the motion: CSS transitions carry it.
2. No "Loading..." text. A list that loads shows skeleton rows in the shape of the final rows, with no layout shift.
3. An age in the UI is abbreviated with no space (`2h`, `1d`).
4. Any new database query uses Drizzle in `platform/db/`.
5. The composer of the new thread page is under a separate review. This build places a new thread page and does not design its composer.

## 4. Design

### 4.1 The sidebar

From top to bottom, 232px wide as today:

1. The logo. Fixed. It has no "Start a run" button: the "New thread" row replaces it.
2. The Search field. Fixed. It is the row of today, with its chord.
3. Two panels in one clipped area, one on top of the other. Only one is in use. The other is `inert`.
   - The thread panel: a "New thread" row with its `N` key, then the thread list. A thread row shows the title, and at its right a status icon while the newest run runs or waits, else the age of the last activity.
   - The dashboard panel: the six screens as today (Home keeps its badge, Usage keeps its ring), then the Agents list as today.
4. The foot. Fixed. A swap row, then the Settings row as today.
   - In the Threads view the swap row reads "Dashboard", with a badge for the runs that wait for the owner.
   - In the Dashboard view it reads "Threads", with a live dot and a count of the live runs.
   - The two labels sit in one 32px row and cross-fade in place.

### 4.2 Which view shows

The route gives the view, so a reload and a link keep it.

| Route | View |
|---|---|
| The new thread page, a thread, a run | Threads |
| Home, Runs, Known issues, Schedule, Machine, Usage, an agent | Dashboard |
| Settings | The view that showed before |

Section 6 holds the URL of the new thread page and of Home.

### 4.3 The motion of a swap by pointer

| Part | Value |
|---|---|
| Panel move | 16px on the x axis. The thread panel rests 16px to the left when it is off, the dashboard panel 16px to the right. So the dashboard comes from the right, and the threads come back from the left |
| Panel move time | 180ms, `cubic-bezier(0.23, 1, 0.32, 1)` |
| Opacity of the panel that comes | 0 to 1 in 180ms, same curve |
| Opacity of the panel that goes | 1 to 0 in 80ms, same curve, so the two lists of text do not show through each other |
| Swap row label | Cross-fade, 135ms (180ms times 0.75), `ease` |
| Main area | Cross-fade, 135ms, `ease`. The page that goes also blurs to 2px |

- A swap by key (`G` then `D`) has no motion at all.
- With reduced motion: opacity only. No move. This spec also drops the blur then (an assumption, see 6.7).
- The fixed parts (logo, Search, Settings) do not move or fade.
- A second click during the motion turns it back from where it is. Nothing waits for the motion to end.

## 5. The owner's decisions

Decided in a mock review on 2026-12-15:

1. The shape is "the dashboard as a place you visit": two sidebar views with a swap row. The icon rail with a peek tooltip was not picked.
2. The motion is "Slide 16px, quick fade-out", with the values of 4.3.
3. The key `G` then `D` swaps the views with no motion.
4. The app opens on a new thread with an empty composer.

## 6. Open questions

Each one has a recommendation. An issue that waits for an answer names it.

1. **What does the new thread page show before the composer review ends?** The decided default is an empty composer, and no such page exists yet. Options: (a) the fields of the start dialog of today, on the page, with no new design; (b) a page with one "Start a run" button that opens the dialog; (c) wait for the composer review. Recommendation: (a), because the app then opens on a page that can start work, and the composer build later replaces one component. No data.
2. **The URLs.** Recommendation: `/` is the new thread page, Home moves to `/dashboard`, and each other URL stays. This breaks no stored link except a link to Home, and Home was the root. The issue checks that no mail or push links to `/` as Home. An alternative keeps Home at `/` and puts the new thread at `/new`, but then the app does not open on a new thread without a redirect.
3. **What does the swap row open?** Options: (a) always Home and always the new thread page; (b) the last page that the owner had open in that view, in this browser tab. Recommendation: (b), since the mock kept both pages in place across a swap. No data.
4. **What does the "Dashboard" badge count?** Today the Home badge counts the live runs in the state `waiting`. Home's "Waiting for you" section also holds handoff offers and failed threads that the owner has not seen. Recommendation: keep the count of today (waiting runs) for both badges, so the two never differ. Decide separately whether both should grow to the "Needs you" count.
5. **What does "N live" count?** Recommendation: the runs in the state `running`. A queued run and a waiting run are not counted, since the badge covers the waiting ones. The row shows no count at zero.
6. **The thread list: order, groups and length.** The mock groups the threads by repository, with a "No repository" group for scheduled work. The API has no repository on a thread. Recommendation: ship a flat list, newest first, first page of 50 (issue 01). Add the groups in issue 06 after the owner confirms them. Also open: does the list hold the threads of scheduled agents, or only those the owner started by hand? Recommendation: all, as the mock showed. No data.
7. **Reduced motion and the blur.** The decision says "opacity only, no translate". Recommendation: drop the 2px blur too.
8. **The chord.** Does `G` then `T` also exist, or does `G` then `D` toggle? Recommendation: `G` then `D` toggles, as decided, and no other chord is added. The second key counts within 1s of the first (no data for the 1s).
9. **Where does an agent page belong?** The Agents list stays in the dashboard panel, as in the mock, so an agent page shows the Dashboard view. The owner did not name the Agents list in the decision.

## 7. Waves

Times are agent wall-clock estimates for the code, the checks and CI. They are not measured.

| Wave | Issues | Time |
|---|---|---|
| 1 | 01 the two views | 50m |
| 2 | 02 the new thread default, 03 the sidebar motion (in parallel, both touch `shell.tsx`) | 40m |
| 3 | 04 the main cross-fade, then 05 the chord | 60m |
| 4 | 06 the repository groups, after question 6 | 45m |

## 8. Done when

1. A fresh load of `/` shows the Threads view and the new thread page.
2. A click on the swap row changes the panel, the label and the page, with the values of 4.3, checked from the running animations and from frames.
3. `G` then `D` swaps with no running animation.
4. With reduced motion, a swap runs no transform and no blur.
5. Each URL of section 2 opens its page, and the right view shows after a reload.
6. No "Loading..." text shows, and the thread list loads with no layout shift.
7. `bun preflight` passes.

## 9. Out of scope

- The icon rail and its peek tooltip.
- The composer of the new thread page: the repository picker, the chips and the send animation.
- A redesign of Home or of any dashboard screen.
- A keyboard shortcuts menu.
