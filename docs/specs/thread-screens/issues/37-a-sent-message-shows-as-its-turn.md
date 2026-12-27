# A sent message shows as its turn

Status: built in this issue's pull request.

Spec: [the screens of a thread](../spec.md), section 5.6.

## Why

A sent message first showed as a faded bubble over the composer. When the stream returned it, a second bubble took its place in the conversation. With 250ms of latency, the bubble stood for 316ms, then moved 62px up and 8px left, got full opacity, and "Working" and the stop button came in the same frame.

## What

1. The view adds the sent message to the log as a turn that runs (`chat/client/early-turn.ts`). The turn has its final place, "Working 0s" and the stop button from the send.
2. The turn keeps its element when the stream returns it: its key is the draft id of its message.
3. The state stays `running` between the entry of the message and the `session` frame that says so.
4. The time stands at 0s until the runner gives the start of the turn, so it never goes back.
5. A stop before the stream returns the turn waits, and goes with the id of the turn once it comes.
6. A message that joins the queue shows as a row of the queue at once.
7. A refused message, and a message for a Mac that is away, show over the composer, with their line and their actions. A message that an open Mac does not take in 4s does too.

## Acceptance check

- From the send until the first step, the message does not move and does not change.
- "Working" and the stop button show in the first frame of the message.
- A refused message leaves the conversation and shows its reason with Retry.
