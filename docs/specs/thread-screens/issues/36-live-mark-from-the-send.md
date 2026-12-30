# A live mark from the send, and no skeleton after it

Status: built in this issue's pull request.

Spec: [the screens of a thread](../spec.md), section 5.3, the fold and the live step items.

## What

1. The new thread page reads the stream of the new thread up to `live` before it opens the thread (`primeThreadLog`, at most 1.5s). The thread view starts from that log, so its first frame shows the title, the message, the state pill, the composer and the panel. No skeleton, no "Reconnecting" and no panel skeleton shows between the send and the stream.
2. The fold line says "Working" with the time from the send, before the first step. The first step takes the line in place. A turn of text alone loses the line at its first word.
3. The time of a turn counts from its message, not from the `run.start` of the agent. A turn with no step yet counts too: the header and the line no longer stand at 0s until the first step.
4. In a gap after a call or a thought, the step that ended stays in the slot, with no shimmer and no time. The fold line above keeps the shimmer and the time.
5. The fake source plays a turn at the pace of a real Claude turn: 3.6s before the first event, a call that opens before its input, a 2.9s gap, a short thought, then the answer in large pieces. It also sets `stateSince` on a change of the state name, as the runner does.

## Why

A screen recording of a real Claude turn on the Mac (2026-12-26) showed: one frame of a full skeleton after Enter, a panel skeleton that moved Details 62px, 3.7s with no live mark, then "Working 1s" that moved the message up 38px in one frame, three clocks that disagreed (header 1s, list 3s, line 1s), and an empty slot for 2.9s.

The streaming survey (2026-12-22) found that 8 of 10 products show a word at once after a send, and that Claude Code and Codex count from the send.

## Acceptance check

- A send opens the thread in one frame, with no skeleton.
- "Working 0s" shows under the message from the first frame, and counts each second.
- The header, the thread list row and the line show the same time.
- A gap after a call shows the call, still, under the shimmering line.
