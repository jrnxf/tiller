# The thread list groups by repository

Status: built in PR 1019. Changed from the plan: the group menu is new (a ⋯ button that shows at all times on a touch screen, and a right click), and the dragged header stays in place at 40% so that no other row moves before the drop. The owner picked "Drag to set the order" on 2026-12-26 (question 6.6). The rest was built by the desktop shell (PR 466).
The desktop shell spec (section 5.15) replaced it: the thin sidebar groups threads by repository from the summary of the place (PR 466), not from a new `ApiThread` field.

Wave 4. Spec: [threads and the dashboard](../spec.md), question 6.6.

## What

1. Give each thread of the feed its repository: the repository of the workspace of its first run, or null.
2. Write the read with Drizzle in `platform/db/threads.ts`. Add the field to `ApiThread`.
3. Group the thread list of the sidebar by repository, in the order of the newest thread of each group. Each group has a small header with the repository name in the mono face. The threads with none sit under "No repository", last.
4. Keep the Runs screen and the agent page as they are.
5. The skeleton of the list keeps the shape of the grouped list.

## Why

The mock that the owner picked grouped the threads by repository. The owner has not confirmed the groups, so this issue waits.

## Files

- `platform/db/threads.ts`, `platform/http/api-types.ts`, the route that serves `GET /api/threads`.
- `web/src/api/feed-view.ts`: the field on the thread item.
- The thread list of issue 01.

## Open questions

Blocked on spec 6.6: the groups, their order, and whether the threads of scheduled agents show. Also open: one more query option of the feed, or a group on the client over the first page. A group on the client can split a repository across pages. Recommendation: the client groups the first page, since the sidebar shows one page. No data.

## Acceptance check

1. On a local build with the fake service, start a run of an agent with a workspace and a run of `echo`. The first shows under its repository, the second under "No repository".
2. The headers and the rows do not shift when the list loads.
3. `bun preflight` passes.

## Tests

One database test in `platform/db/threads.test.ts`: "a follow-up in a copied workspace moves a thread to no repository". Add it only if the read joins the workspace of the first run. No browser test.

## Dependencies

Issue 01, and the answer to question 6.6.

## Time

About 45m after the answer.
