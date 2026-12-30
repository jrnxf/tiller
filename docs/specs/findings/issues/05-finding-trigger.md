# The finding trigger

Status: built in PR 331.

Wave 3. Spec: [findings](../spec.md), section 5.6.

## What

1. `finding({ kind, atCount, repositories? })` in `platform/define/triggers.ts`, exported from `@jrnxf/tiller/define`. Agent validation accepts it.
2. A migration adds `finding` to the `runs.trigger_kind` CHECK, and the `finding_trigger_runs` table of spec section 5.6.
3. The report of the findings store queues one graphile-worker job for each agent whose trigger matches, in its own transaction, with the `job_key` `finding:<finding id>:<agent id>`.
4. A `finding` task checks the state of the finding and `finding_trigger_runs` again, then submits the run with the input of spec section 5.6. It records the run in `finding_trigger_runs` in the same transaction as the submit, so a crash starts no second run.
5. A reopen lets each agent start once more.
6. On an agent with a `workspace` and no fixed repository, the run works on the repository of the finding. A finding with no repository starts no run there, and the journal says why.
7. A `finding` run is unattended. A test holds that `isInteractive` is false for it.
8. `docs/agents.md`: add `finding()` to the Triggers section. SPEC.md 5.9 gets it.

## Why

The flake fixer and the dependency steward of the private project start on a repeat. A schedule that reads the list would make empty runs and act late (spec section 10, open point 1).

## Acceptance check

- The two bug tests below pass against a real Postgres with the graphile-worker schema.
- `bun preflight` passes.

## Tests

1. "a flake starts the fixer at each report after the third"
2. "a finding marked known in between still starts the fixer"

## Dependencies

The findings store and the findings tools.

## Changes to the plan

1. The migration is `0072_finding_trigger.sql`. `finding_trigger_runs` has the run as its primary key, and a run of a finding is deleted with its run.
2. An agent starts once for a finding while it stays `open`: the job and the report count a row of `finding_trigger_runs` whose `created_at` is at or after `findings.state_changed_at`. So a reopen, or a move back to `open` by hand, lets each agent start once more.
3. The report skips the job of an agent that already has a run of the open finding. The job checks it again under the lock of the finding, as two jobs of one key can run when the first one is already locked.
4. On an agent with a fixed repository, a trigger with no `repositories` takes a finding of that repository or of no repository only. A run of that agent always works on its fixed repository, so a finding of another repository would send the run to the wrong one. A trigger that names another repository fails the agent check, as the tickets trigger does.
5. The queries and the task are in new files: `platform/db/finding-triggers.ts`, `platform/findings/trigger.ts` (the rules, with no I/O) and `platform/triggers/finding.ts`. `reportFinding` takes `startsAgents`, and the executor gives it the agents of the registry through `createRunFindings`.
6. A job that the executor refuses for good (such as a missing environment variable) logs the reason in the journal and starts no run. A refusal that can pass (the service stops, GitHub did not answer) throws, so the queue tries again.
