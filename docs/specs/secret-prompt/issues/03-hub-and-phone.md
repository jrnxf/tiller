# The hub and the phone

Status: dropped, never built. The owner dropped the tool on 2026-12-27, so that no path collects secrets where an agent could go rogue. The agent gives the owner exact steps instead (the status of [the spec](../spec.md)).

Wave 2. Spec: [a secret prompt for an agent](../spec.md), sections 5.9 and 5.11.

## What

1. The command route of the hub takes `secret.answer` and stores it in the mailbox, sealed. It holds the command back from a runner that does not name the feature `secret.answer` (`unknownCommandsOf` in `chat/protocol/line.ts`).
2. The copy keeps `secret.request` and `secret.update`. The summary of the copy shows the thread as waiting.
3. The push of a thread that waits: "Needs a secret" under the title (`platform/notify/thread-push.ts`, `PUSH_TEXT`). The push holds no label of a field and no reason.
4. The phone layout of the card (`web/src/components/thread/thread-phone.tsx`): the card of issue 02 at the phone width, with the keyboard open. If issue 02 is not merged yet, this item moves into it.
5. A late answer: the runner refuses it with `secret_closed`, and the thread shows "The card closed before the Mac got your answer."
6. Automations: a run whose turn opens a `secret.request` counts as `waits`, as with an approval or a question. If the run tracker of [automations issue 09](../../automations/issues/09-asks-with-nobody-present.md) is not on main yet, add one line to that issue file in place of the code.
7. Check the logs of the hub for the body of a command. If a line holds it, remove the body from that line for each command, in its own commit.

## Why

The owner is often away from the Mac when an agent needs a token. The hub must carry the answer and keep nothing that opens.

## Acceptance check

- Against the test hub and a fake runner line: an answer from a device credential reaches the runner, and the file holds the value.
- A search of `mailbox_commands`, of the copy tables and of the log lines of the hub for the value finds nothing, while the command waits and after it is accepted.
- An answer that waits while the line is closed reaches the runner after the line opens, when the turn still runs.
- `bun preflight` passes.

## Tests

1. "a token that the owner gave from the phone is readable in the mailbox table of the hub"
2. "the hub sends a secret answer to an older runner, and the runner closes its line"
3. "an answer that reached the Mac after a restart of the runner writes a secret file"
4. "the push of a secret card shows the label of its field on the lock screen"

Each one is an integration test of `platform/hub/` or a unit test of `thread-push.ts`. No browser test: the phone approval test covers the path of a card from the phone, and the seal has its test in issue 02.

## Files

Changed: `platform/hub/mailbox.ts`, `platform/http/routes/mailbox.ts`, `platform/notify/thread-push.ts`, `chat/protocol/needs-you.ts`, `chat/protocol/line.ts`, `web/src/components/thread/thread-phone.tsx`. The automations build changes each of the `platform` files (spec 5.11). Start after it is on main.

## Dependencies

Issue 01.
