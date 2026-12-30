# The list screens of the agents in code go

Status: built in PR 1139. Changed from the plan: see "What changed from the plan".

Wave 3. Spec: [remove the agents in code](../spec.md), section 5, task 7, the first web part. This is the first pull request that removes a thing that a user sees.

## What

1. These routes of `web/src/router.tsx` go, with their screens: `/agents`, `/agents/$agentId`, `/runs`, `/tickets`, `/known-issues`, `/schedule`, `/repositories/$owner/$name` (the run profile) and the moved path `/overview`. The run page (`/runs/$runId`), the approval page and the agent form stay until issue 12, so a host thread still opens.
2. Each path of item 1 opens one new page, the removed page, in the sidebar layout. Its text: the title "This page was removed", the line "The agents in code and their screens left tiller in <the version of the release>. Threads and automations do this work now.", and two links, "New thread" (`/`) and "Automations" (`/automations`). A hash or a query in the old link changes nothing. The redirect of `/#ticket-…` to `/tickets` in `newThreadRoute` goes.
3. One pure function in `web/src/lib/`, `removedPath(pathname)`, says whether a path belongs to a removed screen. The router and its test use it, and issue 12 adds its paths to it.
4. The entries of these screens leave `web/src/components/nav.ts` (`agents`, `runs`, `tickets`, `known-issues`, `schedule`), the palette (`palette.tsx`, the agent rows and the screen rows), a key of `web/src/lib/keys.ts` that opens one (none does at `607ed723c`), and the link to `/known-issues` in `thin-sidebar.tsx`.
5. These files go when `bun scripts/cut-list.ts --files` shows no importer that stays: `web/src/routes/agent.tsx`, `agents.tsx`, `runs.tsx`, `tickets.tsx`, `known-issues.tsx`, `schedule.tsx`, `repository-profile.tsx`, the agent parts without `agent-mark.tsx` and `agent-html.tsx`, `store-editor.tsx`, `runs-feed.tsx`, `ticket-graph.tsx`, `tickets-card.tsx`, `known-issues.tsx` of `components/`, `overview/parts.tsx`, `use-feed-display.ts`, and the views `feed-view.ts`, `findings-view.ts`, `home-view.ts`, `profile-view.ts`, `tickets-view.ts` of `web/src/api/`. A file that the run page or the agent form still imports stays until issue 12.
6. `web/src/app/skeletons.tsx` loses the skeletons of these screens. `web/src/api/queries.ts` and `keys.ts` lose the queries that only they read (`agentQuery`, `storeQuery`, `sourceQuery`, `findingsQuery`, `ticketsQuery`, `scheduleQuery`, `remindersQuery`, `profileQuery`, `threadFeedQuery`, `recentQuery`, the usage query), each only when no file that stays reads it.
7. `platform/http/page-reads.ts` names no read of a removed page.
8. Do not delete `automation-preview.tsx`, `agent-html.tsx` and the page notes parts, which the cut list shows as "neither" (spec section 2.3).

## What changed from the plan

1. The old paths have no route of their own. One route for each path with no page of its own asks `removedPath`, and shows the removed page or "No page at this URL". That line now has the sidebar beside it.
2. On a phone, "New thread" opens `/threads/new`, because `/` is the home list there.
3. Parts that led only to the run profile screen go too: the waiting run profiles in "Needs you" with their count (`profile-wait-rows.tsx` and `chat/client/threads/profile-waits.ts`, from issue 12), the Image column of Repositories, and the "Run profile" buttons of the settings. The frame `profiles` of the list stream stays as the end of a host read: the host rows need it until issue 12.
4. The run page loses its links to an agent page and to its store. The card of a failed run still shows the command. The approval page goes back to the threads.
5. The Go menu of the desktop app loses its Agents item, and `test:desktop` leaves a thread through Automations.
6. More files had no importer left and went: `offer-actions.tsx` (from issue 12), `agent-view.ts`, `schedule-view.ts`, `reminder-view.ts`, `store-edit.ts`, `ticket-graph.ts`, `ui/empty.tsx`, `use-hash-target.ts`, `use-highlighted-code.ts` and `highlighter.tsx`, with the package `shiki`.

## Why

The owner removed the agents in code (decision 0022, item 2). The list screens link to the run page, so they go first. An old push message, a bookmark or a link in a mail must end on a page that says what happened, not on "No page at this URL".

No data exists on what comparable products show for a removed screen. The removed page is my pick: it costs one route, and it answers the question that a person with an old link has.

## Files

`web/src/router.tsx`, a new route file for the removed page, `web/src/lib/removed-path.ts` (new) and its test, `web/src/components/nav.ts`, `palette.tsx`, `thin-sidebar.tsx`, `web/src/app/skeletons.tsx`, `web/src/api/queries.ts`, `web/src/api/keys.ts`, `web/src/api/workspace-view.ts`, `platform/http/page-reads.ts`, the files of item 5 with their tests, `web/src/api/fake-source/` where it serves these screens, `e2e/page-reads.spec.ts` and `e2e/shell-host-reads.spec.ts` (their lists of pages), `e2e/restart.spec.ts` (it opens `/agents/echo`: start its run through the API in its stead), `desktop/e2e/` where a test names one of these screens, `scripts/cut-list/products.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- A real run on a production build against a throwaway service, at 1280px and at 390px: each path of item 1 shows the removed page, and its two links open their pages. `/runs/<the id of a run>` still shows the run.
- The sidebar, the palette and the phone home list hold no entry of a removed screen.
- `bun scripts/cut-list.ts` shows fewer lines under "goes" for `web`, and `--check` passes.
- Screenshots before and after of the sidebar and of one old link, light and dark, in the pull request.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. New, a unit test of `removedPath`: "an old push message opens 'No page at this URL'". It lists each old path, with a query and a hash, and two paths that stay (`/threads/<id>`, `/automations`).

To delete: the test files of the files of item 5 (the cut list marks 27 test files of `web` as "goes"; this issue takes those of the list screens). The rule of spec section 5.3 applies: none of these tests is the only test of a line that stays.

## Size

About 9,000 lines deleted and 200 added.

## Dependencies

- Issues 02 and 08. Issue 08 removes the link from Usage to an agent page.
- The "hidden names" build is merged: it renames strings in `web/`.
- It can run at the same time as issues 03 to 07, 09 and 10.

## Steps for the owner, before the deploy of 0.1.0-pre.39

A merge deploys nothing. Both steps are due before the host gets the first release after 0.1.0-pre.38.

1. Pause each schedule on the Schedule screen (spec section 6, step 5). That release removes the screen, and the service takes a pause only from a signed-in device. No command exists for it.
2. Read the Tickets and the Known issues screens one last time, if a row there matters. Their data stays in the database until issue 17.

## Rollback

It changes no table and no route of the service. A service that goes back one version shows each screen again, with its data.
