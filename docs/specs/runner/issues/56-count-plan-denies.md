# Count the plan denies, and stop the turn on the second

Status: waits for a trigger: a recorded run that shows a second plan deny in one turn.

Spec: [the runner](../spec.md), section 5.3, the driver.

## What happens

In a thread in plan mode whose turn no owner started or steered (it is of an automation, or of another agent), the Claude driver denies each `ExitPlanMode` call. In a turn of the owner, a card opens instead. The deny text tells the agent to stay in plan mode and not call `ExitPlanMode` again (`runner/drivers/claude/driver.ts:1013-1023`). The driver does not count these denies. An agent that calls it again gets the same deny each time, in the same turn.

No recorded run shows a second deny in one turn. So this issue waits.

## Why

If an agent ignores the deny text, the turn can loop on denies until it ends by itself. The owner sees a turn that does not end.

## What to do

When a recorded run shows a second deny in one turn:

1. Count the plan denies of each turn in the driver.
2. On the second deny in one turn, stop the turn, and show the owner why.

## Acceptance check

- A recorded run with two plan denies in one turn stops the turn at the second deny.
- A turn with one deny runs as today.
- `bun preflight` passes.

## Tests

One test in `runner/mcp/server.test.ts`, bug name "an agent that calls ExitPlanMode again after a deny loops in the turn". It replays the recorded run of the trigger.

## Dependencies

The trigger above.

<!--
Sources of each fact:
- The deny of ExitPlanMode in an owner plan mode: read, runner/drivers/claude/driver.ts:682-693 on origin/main 78884c641.
- No count of denies: read, the same function on origin/main 78884c641.
- No recorded run shows a second deny: from the review of PR 772. Not checked here.
-->
