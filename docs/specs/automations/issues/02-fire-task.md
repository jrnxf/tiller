# The fire task

Status: built in PR 1046. Changed from the plan:

- The act runs in the transaction of the claim, not after it. A stop during a fire then leaves nothing to repair, and a fire that committed never runs again.
- The act is one function for a run and for a reminder (`AutomationAct` in `platform/triggers/automation.ts`). Until the run task and the reminder task build it, each fire goes in the history as `failed`, with the reason `not_built`.
- After a stop of the service, the newest due time starts the catch-up run, and the earlier ones are one `missed` row with the reason `hub_away`.
- "Run now" while a command waits is `skipped`, not folded. The payload of its job also holds the id of its history row and the time of the ask.
- The 12h rule is a queue task of its own, `automation-expire`. The fire task applies the same rule first, so the order of the two jobs does not matter.
- A refused command fails its run. A run whose command left the mailbox, and that has no `started_at` 12h after its due time, fails with `never_started`. Otherwise such a run has no end, and each later due time is skipped.
- A run that failed before it started does not count for the daily cap. The run tracker sets `started_at`.
- When the last try of a fire fails, the history says `failed` and the next due time is armed. The start of the service makes a job for each active automation that has none that can run. The seventh test guards both.

Wave 1. Spec: [automations](../spec.md), sections 5.3, 5.5 and 5.11.

## What

1. A new queue task, `automation`, registered in `platform/triggers/queue.ts`. Its payload holds only the id.
2. The steps of spec section 5.3: read, claim the due time in `automation_runs`, arm the next job in the same transaction, then act.
3. The checks of a run, in order: a run still works or waits, a command still waits in the mailbox (fold), the daily cap. Each gives its history row.
4. The fold: a later due time adds one to the `missed` row of the automation while its command waits.
5. The 12h rule: a job takes back a command that waited longer, joins its due time to the `missed` row and sends one push.
6. Rows that share an outcome and a reason one after the other become one row with a count.
7. Run now: the same task with `by: owner`. It counts for the daily cap.
8. Until the run task is built, the act of a run is one function that a test replaces.

## Why

This is the clock. It holds the three rules that the owner fixed: one catch-up run, no second run beside the first, and the limits.

## Acceptance check

- The bug tests below pass with a test clock.
- `bun preflight` passes.

## Tests

1. "a stop of a day starts one run for each missed time"
2. "a second run starts while the first still works"
3. "an automation fires twice after the service restarts during its fire"
4. "a command for a Mac that stays away waits for ever"
5. "run now does not count for the daily cap"
6. "an automation that fired once fires again"
7. "one run that cannot start stops the automation for good"

## Dependencies

The automation store.
