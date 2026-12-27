# The GitHub states

Status: built in PR 1094. Changed from the plan: this task is new, because the door stores the states and no task gave them to the apps or sent the push.

Wave 2. Spec: [event triggers](../spec.md), sections 5.11 and 5.13.

## What

1. `GET /v1/automations` and `/:id` give an event automation two fields. `eventTrouble` is its state of spec section 5.11, or null. `eventReadAt` is the time of the last read of its repository, in ms, or null before the first one.
2. When two states hold, the automation shows the first of this order: `runner_too_old`, `github_signed_out`, `github_missing`, `repository_no_access`, `runner_offline`, `github_limited`, `repository_partial`. First what the owner must act on, then what stops the reads for now, then what makes them slow or not whole.
3. "Signed out or missing" and "cannot read the repository" send one push. The next push comes only after the state ended and started again. The mark is the column `pushed` of `runner_github` and `runner_github_repositories` (migration 0098), and a report claims it under the lock of the row of its runner. So two reports at the same time send one.
4. A report that changes a state sends the frame `automations` to the open apps. So does a line of a runner that opens or closes, when the runner has an active event automation.
5. No screen. [The receipt, the list and the detail view](11-receipt-list-detail.md) writes the sentences.

## Choices

- **The time of the last read reaches a screen by a read, not by a frame.** A report with no change of state sends nothing. Only the detail view shows the time, so it reads `GET /v1/automations/:id` again every 60s while it is open. A frame for each report would make each open app read the whole list at least every 5m for each runner, for a time that most screens do not show. The desktop shell gets no stream, so it must read again in any case.
- The time is that of the last report, so it can be up to 5m old while the runner reads every 60s. The screen must not say that a read is late before 5m.
- `github_signed_out` and `github_missing` are one state for the push: a change from one to the other sends no second one. The API keeps them apart, so a screen can say that `gh` is not installed.
- While the runner is signed out, a repository that it cannot read sends no push. That push goes out after the sign-in, when the state still holds.
- A state that no active automation is about sends no push and keeps its claim. A report after a new automation or a resume sends it.
- Several repositories in one report give one push, with their names.
- A paused or deleted automation shows only `runner_too_old`. The runner reads nothing for it, so a stored state can be old.
- `repository_partial` shows only on a trigger that reads the open pull requests. It is no trouble for `issue.opened`, or for a check of a branch.
- A runner that never opened a line has no known state, as before.
- The push names the Mac by the name of its runner, and opens the automation, or the list when there is more than one.

## For the loop

After a resume, an automation shows the stored state of its repository until the next report. So the first read of a repository that joins the list must send a report, also when it finds no event.

## Acceptance check

- On a real service and a real Postgres, with a runner credential over HTTP: each state goes in and out.
- Five reports of "signed out" at the same time send one push.
- A report with no change of state sends no frame, and the time of the last read is new.
- `bun preflight` passes.

## Tests

1. "a Mac that is signed out sends a push at each report"
2. "a repository that is readable again still shows trouble"

## Dependencies

The door. The trigger list for the runner.
