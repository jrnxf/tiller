# The detail view

Status: built in PR NNNN. Changed from the plan:

- When shows the words of the service, as the receipt card does. A fact that both screens show has one text.
- The settings also show the model and the quiet setting, because the owner must see all that is set. The mock left them out.
- A row does not name its Mac. The history of the service does not hold it, and Runs on names it once.
- An answered run says "Ran", with "Waited 41m for you". The mock kept "Waits on you" on it, which reads as a wait of now.
- The text on a wait says that the next time is skipped. The mock said "waits too", but a due time in a wait starts no run later.
- A quiet run has its link too, with less weight. Its log is the only place that says why it was quiet.
- A failed run says what happened and what to do, in words for each code of the service and the runner. Its text is not cut.
- Run now is off while a run works or waits. After a press, a row "Starting" shows until the history has the real one, so a second press starts nothing.
- While paused, Resume is the filled button. An ended automation has no Pause.
- Clear asks first, because nothing brings a note back. Delete does not ask, because Undo works for 30 days.
- A link to a deleted automation opens the view with Undo and its history. The service answered 404 before, so `GET /v1/automations/:id` and its `/runs` now give a deleted one to a device for 30 days.
- `threadOpens` in the history says whether the thread of a run still opens. A refused run has a thread id with no thread, and the owner can delete a thread.
- A reminder has "Pushes" in place of "Runs", "Send now" in place of "Run now", its text, and no settings of a run and no note.
- The times are on the clock of the automation, as on the receipt. The head of the history names the zone when it is not the zone of the device.
- The history loads 50 rows, and a button loads the older ones.
- On the phone the settings and the prompt open in a sheet, and Edit is in the menu with Delete. The buttons are 44px, and the mock had 40px.
- A narrow window of the desktop keeps two columns, and the rows take the form of the phone.
- No migration. No new browser test. The cold load test (`e2e/page-reads.spec.ts`) has this page now.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. The route `/automations/$id` in `web/src/routes/automation.tsx`, as the approved mock "Two columns".
2. The head: the name, the state with the next time, and Run now, Pause, Edit and a menu with Delete. Primary rightmost.
3. The left column: the summary sentence with the next three times, the settings as labelled lines, the prompt, and the note with its age, its size and Clear.
4. The right column: the run history, with the outcome words of spec section 5.11, the late mark, the one-line detail and a link to the thread. A quiet run looks calm.
5. The state "waits on you": the view leads with the ask and one filled button that opens the thread, and says that no new run starts while it waits.
6. The phone: the head with the two main controls, then the history as two-line rows.

## Why

The owner must see what an automation did while nobody watched.

## Acceptance check

- The view matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "four missed times show as four rows"

## Dependencies

The API. The run on a runner.
