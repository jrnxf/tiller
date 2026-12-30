# The work line still shimmers while a card waits for the owner

Status: built in PR 1016. The owner picked "Waiting for you", still, with the time held. The model already left the wait out of the time, so only the view changed.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation, and section 5.4, approval and question cards.

## What happens

While a turn runs, the work line of the turn shows "Working" with a shimmer and a live time (`web/src/components/thread/thread-turn.tsx:277-284`). The turn keeps that line live while `turn.waiting` is true (`thread-turn.tsx:1000`, `:1051`). `turn.waiting` is true when the turn waits for the owner (`chat/client/thread-turns.ts:894`).

So while an approval card or a question card waits for the owner, the work line still shimmers "Working", and its time still counts.

## Why

The shimmer says the agent works. In fact the turn is stopped until the owner answers. The owner can miss that the card needs them.

## What to do

Needs an owner decision. The options:

1. Stop the shimmer while a card waits for the owner. **Recommended.**
2. Keep it as it is.

The reasons for the recommendation:

- Comparable products: Gemini CLI stops the spinner while a tool call waits for confirmation. It shows a still glyph and hides the "Thinking..." text and the timer ([LoadingIndicator.tsx](https://github.com/google-gemini/gemini-cli/blob/65067659da4db7a7f354379b7aa118b3cf2b749a/packages/cli/src/ui/components/LoadingIndicator.tsx), [GeminiRespondingSpinner.tsx](https://github.com/google-gemini/gemini-cli/blob/65067659da4db7a7f354379b7aa118b3cf2b749a/packages/cli/src/ui/components/GeminiRespondingSpinner.tsx)). Codex CLI: not checked.

## Acceptance check

- With option 1: while an approval or a question waits, the work line shows no shimmer.
- When the owner answers and the turn goes on, the shimmer comes back.
- `bun preflight` passes.

## Tests

One test of the view model of the turn, if the change is in `chat/client/thread-turns.ts`. Bug name "the work line shimmers while a card waits for the owner". No browser test: the repo rule puts a rule that a unit test can prove under 60.

## Dependencies

None.

<!--
Sources of each fact:
- The shimmer of the work line: read, web/src/components/thread/thread-turn.tsx:277-284 on origin/main 78884c641.
- The line holds live while turn.waiting: read, web/src/components/thread/thread-turn.tsx:998-1000 and :1051 on origin/main 78884c641.
- turn.waiting: read, chat/client/thread-turns.ts:894 on origin/main 78884c641.
- Comparable products: a web read of the linked source files on 2026-12-25. Each line was not opened again here.
-->
