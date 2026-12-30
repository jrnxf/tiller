# The work line moves down when the owner answers a card

Status: built in PR 1033. Found in the review of PR 1016.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation, and section 5.4, the steps.

## What happens

While an approval or a question card waits, the work line of the turn sits above the card and says "Waiting for you" ([issue 25](25-work-line-shimmers-while-an-approval-waits.md)). When the owner answers, the card leaves.

Then the work line moves down, and settles over about 170ms:

- 95px at a 1280px width.
- 185px at a 195px width.

Two people measured the same numbers, each by sampling every frame: the writer and the reviewer of PR 1016.

## Why

The most likely cause is the end-pinned scroller of the conversation. It keeps the end of the thread in view. When the card leaves, the content gets shorter, so the scroller moves everything above the end down by the height of the card, and the work line moves with it. Nobody measured this part by part yet: step 2 of "What to do" does that. PR 1016 does not cause the move. It was there before.

## What to do

1. Measure first, with every frame sampled: answer a card at 1280px and at 195px, and record the top of the work line in each frame.
2. Find out which part of the move comes from the scroller, and which part from the answer line that takes the place of the card.
3. Make the work line stay in place, or move once with no settle. Follow what comparable products do. Write down what Claude Code, Codex and T3 Code do when an approval card leaves.

## Acceptance check

- When the owner answers a card at 1280px and at 195px, the work line moves 0px, or once with no settle. Measure every frame.
- `bun preflight` passes.

## Tests

Score a browser test after the fix, by `docs/testing.md`. A layout move is a size, so it most likely scores under 60.

## What we found

Measured on 2026-12-26, in each painted frame (sampled after paint), at a device pixel ratio of 2, with the approval thread of the fake source:

- At 1280px, the work line moved 95px down in one frame, then 30px up over about 170ms. At 195px: 185px down, then 30px up.
- The down move is the scroller: the card leaves, so the view grows by about 120px, and the scroller keeps the end in view.
- The up move is the live row of the approved command. It opens with a 220ms transition and pushes the turns 30px up. The answer line adds about 25px in the frame that the card leaves.

What comparable products do:

- Codex CLI puts the approval in the bottom pane, under the history. When the pane gets shorter, it clears the rows that the pane freed and does not scroll the history. The lines stay in place, and the freed rows stay blank until new output fills them.
- T3 Code puts the approval card in the timeline, at the end of the list. A short thread does not move. A long thread at the end moves down by the height of the card.
- Claude Code: its source is not public, and its docs say nothing about this.

The fix follows Codex CLI. The turns stay in place, and the room of the card stays as blank space after the turns. New content fills that room first, and a new card takes it back. The room goes when the view changes width, or when the thread opens again. A card that leaves while the owner reads away from the end adds no room: the view keeps its place, as before. After the fix, the work line moves 0px at 1280px and at 195px, for an approval and for a question, on a short thread and on a long one.

One frame at 195px still jumps when the owner skips a question: about 50ms after the click, while the card still shows, the turns are under the card and off screen. The same frame shows on main. It is not part of this issue.

## Dependencies

None.

<!--
Sources of each fact:
- 95px at 1280px and 185px at 195px, settling over about 170ms: the review of PR 1016 on 2026-12-26 (every rAF frame, Chromium, an approval thread from a fake source). The writer of PR 1016 measured the same numbers.
- The cause, the end-pinned scroller: the reviewer's reading of the move. Measured part by part on 2026-12-26 (see "What we found").
- Codex CLI: openai/codex at 2c3aa99b, codex-rs/tui/src/bottom_pane/mod.rs (the approval overlay) and codex-rs/tui/src/tui.rs (a viewport that shrinks clears its rows and does not scroll the history).
- T3 Code: pingdotgg/t3code at 142829be, MessagesTimeline.tsx (the approval card in the timeline, a top-aligned list that keeps the scroll at the end).
-->
