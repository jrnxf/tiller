# The rule for a subagent or a child thread

Status: not built.

Spec: [the thread family](../spec.md), section 5.9.

## What

`toolInstructions.thread` gets one new line, right after the line that describes `start`:

"Use your own subagent to search, read or review inside this turn. Start a child thread only when the work needs its own branch, must go on after your turn, or the owner asks for a thread."

The tools for threads spec gets the same sentence in its section 5.5.

## Why

The agent knows how to start a child thread, but not when. In one real run, half of the child threads were short reviews. Each one was a full thread in the list of the owner. A subagent does that work inside the turn.

## Files to touch

- `runner/tools/index.ts`: the new line.
- `docs/specs/thread-tools/spec.md`: section 5.5.

## Acceptance check

- The `initialize` answer of the thread tool server holds the sentence, word for word.
- The tool server of a child thread still serves no `start`.
- `bun preflight` passes.

## Tests

None. The text is copy for the agent, and no code reads it. If a test of the instructions compares the whole text, update it.

## Dependencies

None.
