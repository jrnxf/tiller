# The subagents of a thread in its summary

Status: not built.

Spec: [the thread family](../spec.md), section 5.1.

## What

1. The summary schema gets the optional field `subagents`: `total` and `list`, in the form of section 5.1. `SUBAGENTS_MAX` is 30.
2. The shared fold of the summary facts fills it, by the fold rule of section 5.1. `SummaryFacts` gets `subagents`, and it is null for a log with no Agent call.
3. The event `background.agents` gets the optional field `ids`. The mapper sends the tool call ids of the live background subagents with each such event.
4. The summary of the runner and of the fake source carry the field. A thread with no Agent call leaves it out.
5. The protocol spec names the field and the new field of the event.

## Why

The family views need the subagents of up to 21 threads at once. The page holds only the tail of one log. The summary reaches the live list, the saved copy and the list of another machine with no new path.

## Files to touch

- `chat/protocol/thread.ts`: the schema of the field, and `SUBAGENTS_MAX`.
- `chat/protocol/summary-facts.ts`: the fold, in `SummaryFold` and `summaryFacts`.
- `chat/protocol/schema.ts` and `chat/protocol/events.ts`: `ids` on `background.agents`.
- `chat/server/mapper.ts`: `emitBackgroundAgents` sends the ids.
- `runner/core/core.ts`: `summaryOf` adds the field when it is not null.
- `web/src/api/fake-source/store.ts`: the summary of the fake source adds it.
- `docs/specs/thread-protocol/spec.md`: the summary and the event.

## Acceptance check

- A thread on a real runner with a scripted agent that makes one Agent call has `subagents.total` 1 in `GET /v1/threads`, with a title, a start and an end.
- The pull request names the size in bytes of one summary before and after, for a log with 30 Agent calls.
- A thread with no Agent call has a summary of the same bytes as before.
- `bun preflight` passes.

## Tests

All in `chat/protocol/summary-facts.test.ts`, on the fold. Each is one bug:

| Test | The bug it catches |
|---|---|
| A foreground Agent call gives one item with its title, its start and its end | A subagent that ended still shows as working in the tree |
| A step with `parentToolUseId` gives no item | Each tool call of a subagent shows as a subagent of its own |
| A background call stays open after its `step.end`, and ends at the event that no longer names it | A background subagent shows as finished while it still works |
| A `run.cancel` ends the open foreground call as stopped | The subagent of a turn that the owner stopped spins for good |
| 31 calls give 30 items and `total` 31 | A long thread makes each list message grow with no limit |

No browser test. The fold is the rule, and a unit test proves it.

## Dependencies

None.
