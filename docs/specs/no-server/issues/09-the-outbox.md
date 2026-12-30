# The outbox on the device

Status: built in PR 1174. Changed from the plan:

- The outbox has an IndexedDB database of its own, `tiller-outbox`. A new version of the copy drops the stores of the copy, and what waits exists only on the device.
- Each message and each new thread at a door goes through the outbox, also with a connection. So a lost answer leads to the same command with the same key, never to a second one.
- The outbox asks the machine for its name before each send. So a message for a machine that is off never counts as sent, and "Take back" stays true. Once a send started, the button goes away until the runner answers.
- A refused command does not hold the later ones. A failure that can pass holds the order.
- A message with "Send now" that is late and has no known result does not go by itself. It can stop a turn that the owner did not mean, and the runner can have it already. The owner decides. "Try again" then keeps the key and stops no turn.
- A refused command whose thread or automation is gone shows in the list "Failed", beside the threads that wait.
- What may wait: a message, a new thread and a change of an automation. An approval, an answer, Stop, a retry, a git command and "Run now" do not wait, because they can do harm hours later. They say that the machine does not answer.
- A browser can refuse the database, or have no room for a write. The row then waits in the local storage of the page, or in its memory when that refuses too. The rules are the same for each row. It moves to the database as soon as that takes it.
- A database can fail in one tab while it works in another one. A tab sends a row only after it read it from the store that has it, so an old copy shows and does not go. Its line says that it goes when the browser can read it again. "Take back", "Retry" and "Remove" of an old copy fail with a reason.
- While no read works, older rows can be there that the page does not know. So nothing goes for 8s, and then the rows beside the database go. A call that answers late ends the wait. The time is shorter than the 10s of a "Send now".
- A row that is only in memory says that a reload loses it. A Take back or a Remove that no storage can keep fails, because a reload would bring the message back.

Wave 2. Spec: [tiller with no server](../spec.md), section 5.5.

## What

1. The module of issue 08 gets two more calls: queue a command, take it back. A command waits in IndexedDB with its receipt key and leaves in order while the page is open and the machine answers.
2. The thread shows a waiting message in place, with a way to take it back. A refusal of the runner shows on the message.
3. Two open tabs send one command once.

## Why

It replaces the mailbox of the hub.

## Acceptance check

- A message sent with no connection arrives once, in order.
- A message taken back never arrives.

## Tests

- "my message arrived two times"
- "my second message arrived before the first"
- "a message that I took back still started a turn"

## Dependencies

08.
