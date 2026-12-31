# The receipt card

Status: built in PR 1070. Changed from the plan:

- When shows the words of the service ("At 9:00 AM, Monday through Friday"), as the preview of issue 12 does. The mock had "Every weekday at 9:00 AM". One text for each screen comes from one place, and the first load of a thread needs no `cronstrue`.
- A folded receipt says the state of now at each width ("Check the deploy now runs at 7:00 PM, Monday through Friday"). The mock had two texts, and one of them told of the change.
- A paused card says "No run starts while it is paused." The mock had the time of the pause, and the service keeps no such time.
- "You deleted …" shows only after a delete on this page. The agent, another device or the Automations page can delete one too, so the line then says "The agent deleted …" or "… is deleted".
- An automation card has the mark "Changed" too. The mock had it only on a reminder.
- A fact that no card shows by itself, such as the model or the text, shows once a change moved it, with its old value.
- A card that waits on the owner has Pause and Answer, as the mock. Answer goes to the end of this thread, or opens the thread of the run. Edit and Delete come back after the answer.
- A "once" automation that fired says "Ended", with Delete and Edit. The mock had no such state.
- The list of the service is read once for a thread. An id that it does not hold is a deleted one. The desktop shell gets no live frame of the hub, so an open thread with a receipt reads the list again each 30s there.
- With no service, the card shows the last state that it knows, with its time, and says why the buttons do not work. A shell with no hub says that.
- The editor has the sentence, the time, the result and the mode. The name, the prompt and the runner stay with the form of issue 15. A sentence with no zone keeps the zone of the automation. A provider that reads no sentence shows the controls only. The editor cannot show the first sentence of the owner, because nothing keeps it, so the field starts empty.
- The controls hold once, each few hours in a window, and once a day. Another cron rule shows as it is, and only the sentence changes it.
- A turn whose only step was the call keeps the line "Worked for 6s". It opens nothing, so it has a clock and no chevron.
- No migration, and no new browser test.

Wave 3. Spec: [automations](../spec.md), sections 5.12 and 5.15.

## What

1. The card of an `automation.link` entry in the thread view, as the approved mock "Receipt": a head (icon, name, state), then one labelled line for each fact: When, Next, Result, Mode, Runs on. The Next line is the heaviest, with its zone, then the two later times in a quieter weight.
2. The actions on the right of the footer: Delete, Pause, Edit. Edit opens a small editor that leads with the sentence field.
3. The reminder card: smaller, two facts, "A line here, and an alert" and "No model runs".
4. A change: the new card strikes out the old value, and the earlier card of the same automation folds to one line that points at the new state.
5. The states: paused (with Resume), deleted (one quiet line with Undo), waits on you.
6. The card reads the live state from the service, and falls back to the fields of the entry.
7. The phone: the state moves under the name, and the actions are 44px tall.
8. A skeleton in the shape of the card while the live state loads. No sparkle icon.

## Why

Prose hid the wrong zone in the comparable tool. The receipt gives each fact its own line.

## Acceptance check

- The card matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a changed automation shows two cards that both look current"
2. "a receipt shows the next time with no zone"

## Dependencies

The thread tools.
