# The sentence draft

Status: built in PR 1059. Changed from the plan:

- The call is not in the driver contract. A driver belongs to a thread, and a draft has none, so each provider has an `Ask` of its own (`runner/drivers/ask.ts`). Claude and Codex have one. An ACP agent has none.
- Codex has no switch that removes its tools, except an isolated thread, which Codex CLI has from 0.179.0. An older one gets no text, and the answer names the update.
- A guess holds what the owner said and the field, not a text of what it was read as. That text could disagree with the value.
- A model, an effort, a permission mode or a daily cap in the sentence is a part that was not read. A sentence cannot widen the mode.
- With the runner away, the form opens at Enter or at the button, not while the owner types. It would take the focus from the field.
- The preview shows a refusal of the limits before Enter. The count of active automations and the twin rule stay with the save.
- Enter does nothing in the first 400ms of a preview, so a second press of the first Enter does not create what nobody read.
- The field reads by itself after a pause of 800ms, from three words on.

Wave 3. Spec: [automations](../spec.md), section 5.13.

## What

1. A new call in the driver contract (`runner/drivers/contract.ts`): a prompt, no tools, a JSON shape for the answer, a limit of 15s. Build it in the Claude and the Codex driver. An ACP driver says that it has none.
2. `POST /v1/automations/draft` on the runner: the text and the zone give a draft (the fields that the sentence set, each guess, each part that was not read).
3. A cron rule in the text is read by the cron check, with no model call.
4. The phone path: the hub passes the request down the line of the runner and the answer back. Update the hub copy spec. With the runner away, the answer says so.
5. The shared preview part for the page, the form and the palette: a skeleton while the read runs, then the summary sentence, the next three times, each guess as a calm line with Change, and each unread part.
6. Enter on a shown preview creates. A first Enter during the read waits for the preview.

## Why

The owner wants natural language first, in each place that makes an automation. The provider sign-in is on the runner, so the read runs there.

## Acceptance check

- The bug tests below pass with the fake driver.
- `bun preflight` passes.

## Tests

1. "enter during the read makes an automation that the owner never saw"
2. "a sentence with no repository makes an automation with no place and no notice"
3. "a cron rule in the field costs a model call"

## Dependencies

The API.
