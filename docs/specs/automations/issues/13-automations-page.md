# The Automations page

Status: built in PR 1092. Changed from the plan:

- The routes came first, on the branch `t3/automations-routes`: `/automations`, `/automations/$id`, `/automations/new` and `/automations/$id/edit`. Issues 14 and 15 filled the last three. The page hands the form a text, what was read of it and the defaults that the preview showed in the route state (`web/src/api/automation-form-start.ts`), not in the URL.
- The phone has the field on top, and the preview and the receipt under it, as item 9 says. The mock had a bar at the bottom and a sheet.
- A row shows the words of the service ("At 9:00 AM, Monday through Friday"), as the receipt does. The mock had "Every weekday at 9:00 AM". The zone shows only when it is not the zone of the device.
- The icon of a row says its kind: a clock or a bell. The mock had an icon for each task, and the record holds none.
- The grid holds three suggestions and "Customize a blank one". "See all" opens the whole list in its place. A suggestion that the owner made already goes to the end. The rows of issue 18 go into `web/src/api/automation-suggestions.ts`, which holds the four of the mock now.
- An automation from a suggestion gets the name of the suggestion, so the grid knows it again.
- A row says "Starting" and then "Working" while its run is open, as the history of the detail view does, so the owner sees that "Run now" worked. The mock had no such state. An ended row says "Ended".
- "Run now" is off while a run is open or waits. A reminder says "Send now". In the receipt of a new automation, Resume is the filled button while it is paused. In a row, Resume stays an outline button, so the list has no filled one.
- The page and the detail view share the acts (`web/src/api/automation-acts.ts`), and one query for each read.
- A phone row has the menu too, and the state goes over its age. The mock's phone rows had no menu.
- Delete asks nothing. A toast has Undo for 8s, as a delete can come back for 30 days.
- A new automation takes the provider, the model and the repository that the owner used last, on this Mac. In a browser it takes the Mac of the last thread, and a Mac that is online goes first. The page and the form take these from one function (`web/src/api/automation-defaults.ts`), so Edit in a preview opens the form with the same values. They stay from the first read of a sentence on, so a thread that works does not change what Enter saves. A thread in a worktree gives its main checkout.
- With a provider that reads no sentence, a "New automation" button takes the place of the field.
- While the hub does not answer, the list stays, one line says so, and the buttons are off.
- The page loads with its own chunk, because the field brings the words of the schedules (`cronstrue`). Its skeleton loads with the shell.
- No migration, and no new browser test. The cold load test and the shell tests got the path.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. The route `/automations` in `web/src/routes/automations.tsx`, with the stable id `automations`.
2. The layout of the approved mock: the sentence field with its label, the suggestions as a two by two grid with "See all 11", then the list in one card.
3. A row: an icon, the name, the schedule in words with the repository, and the state on the right. A row that waits sorts first, with "Waits on you 2h" and an outline Open button. A failed last run shows in the destructive color. A paused row has Resume. A reminder row is lighter.
4. The row menu: Run now, Pause, Edit, Delete.
5. The count line: "5 of 20 active", and "reminders have no cap".
6. The empty state: the field and the suggestions carry the page, and one line teaches the sentence in a thread.
7. The walk of the mock: typed, understood, created. After Enter the preview becomes the receipt, the field is empty with the focus, and the list gets the new row with a quiet New mark.
8. With no hub: the one line of spec section 5.18.
9. The phone layout: one column, rows with two lines, the field on top. Skeletons in the shape of the page.

## Why

This is the home of automations, and the place where the owner makes one with words.

## Acceptance check

- The page matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a row that waits on the owner sits under the fold"

## Dependencies

The API. The sentence draft.
