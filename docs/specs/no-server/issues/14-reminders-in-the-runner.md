# Reminders in the runner

Status: built in PR 1163. Changed from the plan: the clock hands the push to a listener (`Clock.onNews`) and sends nothing itself, so the push task connects the sender. The row of the run holds the line and the push until each one was taken, in a new column of the store (version 21). A reminder that reached no device and no thread is recorded as failed, as on the hub.

What the sender must do:

- Claim the `run` of the news before it sends, for each device. After a stop in the middle of a send, the same `run` comes again.
- Return a promise. It resolves when the push is out, and the reminder comes no more. It resolves to `"nobody"` when no device has a subscription.
- Reject when the send failed and can work later, such as with no network. The reminder comes again at the next tick, with its late mark. Put a time limit on each send: a promise that never settles holds the reminder until the next start.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. The clock fires a reminder: one line in its thread and one push, with no model turn, by the rules of `platform/automations/act-reminder.ts`.
2. The line and the push agree after a restart between them.

## Why

It is the light kind of automation.

## Acceptance check

- A reminder sends one push and adds one line, with no model turn.

## Tests

- "my reminder came two times"
- "a reminder used my subscription"

## Dependencies

11, 06.
