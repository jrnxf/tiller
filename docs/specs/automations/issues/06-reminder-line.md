# The reminder line

Status: built in PR 1053. Changed from the plan:

- A runner names `reminder.post` in the `features` of its `hello` (issue 05). The hub holds a `reminder.post` back from an older runner, which would close its line on it. The command goes out after the update.
- A refused `reminder.post` leaves the mailbox at once. Nobody waits for it.
- The hub refuses a take back of a `reminder.post` with `mailbox_kept`. The command routes refuse one from a device or an app, and the counts of waiting messages leave it out.
- The hub takes the line only while the mailbox of the runner holds fewer than 500 commands, so frequent reminders cannot fill it. The push goes out all the same.
- The summary of a thread gets `workSeq`, the last entry that is not a reminder. Without it, a reminder shows a failure that the owner saw as "Failed" again, and ends a snooze after a reconnect.
- A push that is more than 1m late says so, as a reminder of today does. There is no limit of 12h for a reminder.
- A reminder whose thread was deleted sends the push only, and a tap opens its detail view.
- A reminder with no line and no push channel is `failed` in the history, because it reached nobody.
- An act can give a push (`push` of the `done` result), which goes out after the commit.

Wave 2. Spec: [automations](../spec.md), section 5.6.

## What

1. The act of a reminder in the fire task: send the push through the push channel of today, at the due time, whatever the state of the runner.
2. The new command `reminder.post` and the new log entry `reminder` (the text, the due time, the automation and its name). Update the protocol spec.
3. The runner writes the entry with no turn. The state of the thread does not change. The entry counts as unread.
4. The thread view shows the line: a bell, the text and the time. With a gap of more than 1m: "due 9:00 AM, shown 9:37 AM".
5. A reminder with no thread sends the push only. A tap opens its detail view.
6. The thread view groups entries by turn (`byTurn` in `chat/client/thread-turns.ts`) and drops an entry with no turn, unless the code names its type. Name `reminder` there. A thread with no turn before the line must show the line too.
7. The line joins the turn before it in the view. It must not set the end time of that turn.
8. The entry sets the last activity time of the thread, so the thread moves to the top of the list. The owner asked for this line, so it must be easy to find.

## Why

A reminder must cost no model run, and its push must not wait for a machine.

## Acceptance check

- The bug tests below pass.
- A reminder with the runner stopped sends its push at the due time, and the line shows after the runner starts.
- `bun preflight` passes.

## Tests

1. "a reminder push waits for the Mac to wake"
2. "a reminder starts a model turn"
3. "a reminder line for a late runner shows only the late time"
4. "a reminder command is taken back after 12h"
5. "a reminder line in a thread with no turn does not show"
6. "a reminder line 8h after a turn makes the turn count 8h"

## Dependencies

The fire task. The service as a sender.
