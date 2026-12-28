# The snooze in the runner

Status: not started.

Wave 3. Spec: [thread sections](../spec.md), sections 4.1, 4.2, 4.4 and 4.8. Needs: task 2.

## What

1. Add the columns `snoozed_until` and `snoozed_at` to the `threads` table of the runner store.
2. Add the summary field `snooze` and the command `thread.snooze`. A null wake time is "Wake now".
3. A settle clears the snooze. A snooze of a parent snoozes each child that is not archived.
4. The runner clears the snooze on a command of the owner that starts or continues a turn: `message.send`, `approval.answer`, `question.answer`, `turn.retry`.
5. `sectionOf` reads the snooze of the summary, with the raised hand of spec 4.3: `needsYou` is true and `stateSince` is after the snooze.
6. The list store sends the command from `snooze` and `wake`. It no longer writes a snooze to local storage.
7. The mover of spec 4.8: at the start, each local snooze that holds goes to its runner, and leaves local storage after the receipt.
8. The toast of a snooze has an "Undo" action for 5s. Add the command `wake` to `web/src/lib/keys.ts`.

## Why

A snooze on the Mac must hide the thread on the phone. The wake rule becomes the rule of T3: a run that only completes does not end a snooze, and a new request does.

## Files

- `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/thread/host.ts`.
- `chat/protocol/thread.ts`, `chat/protocol/commands.ts`, `chat/protocol/sections.ts`.
- `chat/client/threads/store.ts`, `chat/client/threads/marks.ts`, `web/src/components/row-menu.tsx`.

## Acceptance check

- A snooze in one window shows under "Snoozed" in a second window.
- A snoozed thread whose run completes stays under "Snoozed".
- A snoozed thread that asks a new question is in the active list, at the top.
- A snooze of a thread with an open question keeps it hidden until the wake time.
- A message of the owner to a snoozed thread ends the snooze.
- When the wake time passes, the thread is at the top of the active list, with no write of the runner.
- A snooze from local storage of the old app shows under "Snoozed" after the first start, and local storage holds it no more.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

One table test of the snooze part of `sectionOf`, and one runner test:

- "I snoozed a long thread until tomorrow, and it came back each time a run completed."
- "A snoozed thread asked me a new question, and I saw it only the next morning."
- "I snoozed a question to answer it later, and it came back at once."
- Runner: "I sent a message to a snoozed thread, and its answer stayed hidden."

No browser test.
