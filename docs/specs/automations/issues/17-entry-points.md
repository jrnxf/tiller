# The entry points

Status: built in PR 1111. Changed from the plan:

- The menu item is in "Go", with the other screens. "View" holds what shows or hides a part of the window.
- With no hub, the row in the sidebar and the entry in "Go to" stay, and the page says why it is empty. The commands and the sentence do not show.
- The palette shows its own row, not the preview card of the page: an option of a list cannot hold the buttons of a card. Both read one preview, so both give one answer. The unused `still` of the card is gone.
- The row shows more than the schedule: the name, the prompt, each guess, and each part of the sentence that was not read. Enter must never make a thing that the owner did not see.
- A read costs a model turn, so a normal search starts none. A read starts only when the text has three words or more and a sign of an automation: a repeat ("every weekday"), a time ("at 9pm", "tomorrow morning", "in 2 hours"), "remind me", a GitHub event ("when a pull request opens"), or a cron rule. A text that finds a thread is a search, so it starts none either. A read starts 800ms after the last key press, or at Enter. One text gets one read, and a cron rule needs no model. When the owner closes the palette, the read stops. The signs are in English. A sentence with no sign still works on the page.
- ⌘Enter during a read gives the sentence to the form, and the form reads it.
- When a field is missing or a limit refuses the schedule, Enter opens the form at that field. When the Mac is away, Enter opens the form.
- After Enter, the palette closes and a toast names the new automation, with "Show". A save that fails shows its reason in the row.
- "Run now: <name>" shows only for a typed query. It is off, with the reason, while a run is open. When a thread matches too, the thread comes first, so Enter does not start an agent by accident. "Pause all automations" follows the same rule.
- "Pause all automations" pauses each active automation that runs an agent. Reminders go on: they run no model, and the owner would lose what they asked to hear. A run that works now goes on.
- One pause that fails stops no other one. The toast says "Paused 2 of 3 automations" and names the one that did not pause, with the reason. The command again does the rest.
- "Undo" in the toast (20s) resumes only what this command paused. What the owner paused before stays paused. After that, each row on the page has Resume. A pause drops the GitHub events that wait, and "Undo" does not bring them back.
- On the phone, the rows of the palette are 44px high, and the sentence has the buttons "Customize" and "Create" in place of the keys.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. A row "Automations" at the top of the thin sidebar, beside Needs you, with no count. On the phone: a row at the top of the home list.
2. A screen row in `web/src/components/nav.ts`, with the id `automations`.
3. The key ⌘⌥S in `web/src/lib/keys.ts`, with a menu item in the shell.
4. The palette: "Automations" in "Go to", the commands "New automation" and "Pause all automations", and "Run now: <name>" when the owner types a name.
5. The palette reads a typed sentence into one row with what it understood and the next time. Enter creates it, and ⌘Enter opens the form.

## Why

One click, one key and one sentence must each reach automations.

## Acceptance check

- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "the key of Automations types a character in a text field"

## Dependencies

The Automations page. The sentence draft.
