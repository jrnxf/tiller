# The outbox on the device

Status: built in PR 1174. Changed from the plan:

- The outbox has an IndexedDB database of its own, `tiller-outbox`. A new version of the copy drops the stores of the copy, and what waits exists only on the device.
- Each message and each new thread at a door goes through the outbox, also with a connection. So a lost answer leads to the same command with the same key, never to a second one.
- The outbox asks the machine for its name before each send. So a message for a machine that is off never counts as sent, and "Take back" stays true. Once a send started, the button goes away until the runner answers.
- A refused command does not hold the later ones. A failure that can pass holds the order.
- What may wait: a message, a new thread and a change of an automation. An approval, an answer, Stop, a retry, a git command and "Run now" do not wait, because they can do harm hours later. They say that the machine does not answer.
- A browser that cannot keep a message says so, and the text goes back to the composer.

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
