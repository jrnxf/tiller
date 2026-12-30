# The cut turn line and the delivery line

Status: built in PR 473.

Delivery through a real mailbox waits for the hub copy. The runner still has no setting for automatic resume.

Wave 3. Spec: [the screens of a thread](../spec.md), sections 5.9 and 5.10. Question 7.2 is settled in the owner's answers of 2026-12-20: no button, the owner types.

## What

1. A view model in `chat/client/` that maps a `result` with the terminal reason `runner_restart` to the line and the action of the table in section 5.9. `runner_restart_cancel` gives no line: the stop line or the next turn of "Send now" already shows what happened.
2. The line in the conversation, in place of the answer of the cut turn. A turn that waits for the owner (`runner_restart_approval`, `_limit` and `_setting`) has no button. The line shows, and the composer takes focus when the thread is open and the line is the last part of the conversation. The focus does not move when the owner types in another field or scrolled up. The owner types to continue, and the message goes as any message. "Retry" sends `turn.retry` for `runner_restart_no_session`. With a queue, the line says that the next message runs after the queued messages, with their count (section 5.9).
3. A turn that starts with `run.start` and `resumed: true` shows below the line, with no message of the owner.
4. The delivery line under a message that this device sent, by the mailbox of the hub, as the table of section 5.10 says: `waiting` gives "Waiting for the Mac" with "Take back". `sent` gives "Sent to the Mac" with no "Take back". A command that left the mailbox with no `DELETE` of this device (`accepted`) keeps "Sent to the Mac" until `queued` or the `user.message` shows it. `queued` or the `user.message` give "Taken by the Mac" with the time. `refused` gives "The Mac refused it: <reason>" with "Remove". Remove sends the `DELETE` of the mailbox, which takes back a refused command too (`chat/protocol/mailbox.ts`). When the `DELETE` of this device succeeds (`taken_back`), the pending message leaves and its text returns to the field. The mailbox list never shows `accepted` or `taken_back`: a command in those states leaves it. "The Mac" is the name of the runner: through the hub, `owner.name` of the `session` frame, or "the Mac" when the hub gives none.
5. Keep the ids of the commands that this device sent in local storage, so the line survives a reload.
6. No delivery line on a device that did not send the message (section 5.14).

## Why

A restart of the runner cuts a turn with no word from the owner. The line says what happened, and the focus puts the owner where the next step is: the composer. The delivery line answers "did my message from the phone reach the Mac".

## Acceptance check

- Each subtype of section 5.9 gives its line and its action in a table test. `runner_restart_cancel` gives no line, after a stop and after a "Send now".
- A turn cut with `runner_restart_approval` shows the line "The runner restarted while this turn waited for you." with no button, and the composer has the focus.
- No text goes to the runner until the owner sends a message.
- A command in the mailbox as `waiting` shows "Waiting for the Mac", and "Take back" sends the mailbox `DELETE`.
- A command in the mailbox as `sent` shows no "Take back".
- `bun preflight` passes.

## Tests

1. "a turn that waits after a restart shows a button" (the table test of the subtypes)
2. "a message that waits for the Mac shows as sent" (a unit test of the delivery state)

## Dependencies

Issues 01 and 02. The line takes the focus of the composer, and a taken back command puts its text back into the field of the composer of issue 02.
