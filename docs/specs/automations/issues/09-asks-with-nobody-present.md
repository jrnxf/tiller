# Asks with nobody present

Status: built in PR 1057. Changed from the plan:

- The mode check of item 5 is in the hub, not in the runner. The hub checks each command of an automation right before it sends it (`platform/automations/send-check.ts`), and refuses a wider one, so the run fails with `mode_too_wide`. A copy of the default on the runner would be old exactly when it matters: on a Mac that slept while the owner changed it.
- A command that a lost line sends again is checked again. The runner can have that one already, so the run does not fail at once. It fails about 2m after the next line opens, when the log of the runner holds no message of it.
- A run that is refused at the send leaves its thread in the archive, unless the Mac took the unarchive on an earlier line.
- The tracker reads the waits from the log at each check, so a stop of the service loses none. Two asks that are open at one time count once, and the older one shows.
- Migration 0093 adds `waits_since` to `automation_runs`. The ask in words is in `detail` while the run waits. The API gives both, as `waitsSince` and `detail` of a run. `waitedMs` holds only the waits that are over.
- The push of each 24h has the queue task `automation-ask`, with one job for each run. The 24h count from the newest push about the thread. A Mac that was away tells of an ask late, and the first push goes out only then.
- The push names the tool, and never the input or the text of a question, as the first push does. A thread that an app shows gets none.
- A delete of the automation ends the job, and a restore makes it again. The run itself goes on. The start of the service makes a job that failed on each try again.
- An ask that is open when the runner restarts ends its turn, so the run ends as `failed` with `runner_restart_approval`. This is the rule of issue 05, and it did not change.

Wave 2. Spec: [automations](../spec.md), section 5.9.

## What

1. The run tracker sets a run to `waits` when its turn opens an approval or a question, and back when the owner answers, with the time it waited.
2. The list and the detail view read "Waits on you" with the age and the ask.
3. While a run waits, each later due time is `skipped` with the reason "waits on you" (the fire task has the check).
4. One job sends one more push each 24h while the ask is open. It stops when the ask closes.
5. The hub checks the mode of a command of an automation against the owner's default again at each send, and refuses a wider one.

## Why

The owner decided that an ask waits with no limit. The cost of the wait must be visible.

## Acceptance check

- The bug tests below pass with a test clock.
- `bun preflight` passes.

## Tests

1. "an automation starts a second run while its first waits on the owner"
2. "an ask that waits for three days sends one push"
3. "an answered ask keeps the automation at Waits on you"
4. "a run that waits for the Mac starts in a mode that the owner took back"

## Dependencies

The run on a runner.
