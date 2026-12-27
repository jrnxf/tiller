# The form

Status: built in PR 1091. Changed from the plan:

- A value has three layers: by hand, from the sentence, and the base (the defaults, or the live automation). The summary, the controls and the save read one value, so none can show an old one.
- A new sentence does not replace a field that the owner changed by hand. A line says what the sentence reads, with "Use the sentence".
- An edit sends only the fields that differ from the live automation. When another device changes it while the form is open, a field that the owner did not touch follows, and a touched one stays with "Use that one". After a delete, the form offers Restore, for the 30 days that the service keeps the automation.
- Leaving keeps the unsaved work on the device, also over a reload. Cancel drops it, with Undo. A new sentence from another screen puts the old work aside.
- The kind shows only for a new one. The kind of an automation that exists never changes.
- A row for the model and its effort is there too. A sentence cannot set them, and the runs need them.
- The limit message is in the summary, with the next times after the fix. The schedule control has a short line and the same way out. The way out never adds an hour or a day to the rule, so a rule for one hour of the day gets "Make it one run an hour".
- "Change your limits" opens the section Automations of the settings dialog, which is empty until issue 19.
- Another Mac lists only the folders and the models that its threads used, because the hub has no list of them.
- A new automation starts on this Mac. In a browser it starts on the Mac of the last thread, and a Mac that is online goes before one that is away, because a Mac that is away reads no sentence. It takes the last repository of that Mac, as the preview on the Automations page does (issue 13). These stay with a kept form, so a thread that works does not move it to another repository.
- On the phone, a field opens a sheet, and the window of the hours is in the sheet of "Repeats".
- "Skip dates" of an early draft is not here: a trigger has no place for them.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. The create and edit form, as the approved mock "Say it, then check it": the sentence field, the summary with the next three times, then "Customize" with each field in the groups of a settings page.
2. The fields: kind, name, prompt, schedule (Once, Hourly, Daily, Weekdays, Weekly, Custom), time zone, repository or folder, run place, result place, quiet runs, permission mode, limits.
3. Hourly: every 1, 2, 3, 4, 6, 8 or 12 hours, a time window (From, to) and day buttons. Custom: a cron rule in a mono field, with the rule in words and the next three times under it.
4. A field that the sentence set and a field that took a default carry different quiet marks.
5. A reminder hides the fields that only a run needs.
6. A mode wider than the owner's default is disabled, with "Wider than your default mode". A runner that is not paired is listed and disabled.
7. The limit message of spec section 5.10, with "Make it every hour" and "Change your limits".
8. The phone: one column, the summary as a top card.

## Why

A change of one field must not need a new sentence, and the owner must be able to check the whole automation in one read.

## Acceptance check

- The form matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a change of a field leaves the old summary in view"

## Dependencies

The API. The sentence draft.
