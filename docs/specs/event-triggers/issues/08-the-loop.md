# The loop

Status: built in PR 1097, and corrected in PR 1102. Changed from the plan:

- A report names only the repository of its read, so the time of the last read is right for each one. The state of `gh` goes in each report, and alone when no read can carry it.
- The first read of a repository that joins the list, or whose entry changed, comes at once and always sends a report. A read whose entry changed while it ran counts for nothing.
- `no_access` counts as a failed read for the pace, so a repository that is gone costs a call every 5m after five reads.
- A read that GitHub refuses for its limit stops each read for 5m, and gives the state `limited` at once.
- A part of a report that the service refuses holds back no other part. With no answer, the rest waits for the next read.
- The service took a body of at most 64 KiB, so it refused 100 events with long titles (413) at each read. This path now takes 512 KiB.
- A read that finds the sign-in gone makes the watch check it at once. The loop has no check of its own.
- The first bug test counts the reads of a stub client. The fake `gh` starts a process for each read, and 1,250 of them take minutes. The other tests use the fake `gh`.
- Two more bug tests: "a Mac that is signed out tells nobody" and "an event of a pause starts a run at the resume".

Measured on 2026-12-27 on a Mac, with a throwaway service and runner, the real `gh`, and a private scratch repository, merged with fold and fire:

| What | Result |
|---|---|
| The first read, with 12 open pull requests and 8 issues | 2.0s after the save. No event, and no row in the history |
| A pull request, an issue and a label, then the failed check of that pull request | Each one in its history at most 52.1s after it was made, in one read |
| A label while the runner restarted | In the history 6.1s after the start of the runner. One row, and no event of before came again in the next 70s |
| Three issues while the runner was off | One run with three events, 6.1s after the start |

## Found by the review

A review with a test clock found nine flaws. Each one has its own fix, and the spec holds the new rules (sections 5.3, 5.6, 5.11 and 5.16).

1. A wake with no network read as "signed out", and no read followed for 10m. A sign-in is now gone only after two checks, and only when GitHub refuses it or no token is there. The second part is more than the review asked: with no network for more than 30s, `gh auth status` fails two times too.
2. An event between a save and a late first read was lost. The first read now reports the last 12h, and the door drops what is older than the save.
3. An answer with data and `errors` counted as a whole read. It is now a failed read.
4. An old red pull request that came back into the read started a run. Its commit now gives its age. The creation of the pull request counts too, so a new pull request with an older commit still starts a run.
5. A label on more than 20 issues in one go lost the rest. The read now gets up to 10 pages.
6. A clock that was set back in the 5m pause stopped the reads. The watch of pull requests had the same flaw.
7. A clock that was ahead at the first read hid new events. Now only a clock that is more than 12h ahead does.
8. A new name of the default branch reported the same red commit again. It is now a first read.
9. A named branch that does not exist looks healthy. The log names it once. A state for the owner needs a new value in the report of the runner, in the column of the service, in `eventTrouble`, and in the words of the screens.

Measured on 2026-12-27 on a Mac, with a throwaway service and runner, the real `gh`, a private scratch repository, and a fake agent in place of the model:

| What | Result |
|---|---|
| An issue before the save, a save, and an issue after it, all while the runner was off | One run with the second issue only, 6.0s after the start of the runner |
| One label on 29 issues in one go | 29 of 29 in one run, 47.2s after the last one |
| No network for 75s after the clock jumped 11m | The hub never got "signed out". An issue of that time arrived 47.7s after the network came back |
| The cost of a page with `updatedAt` and `committedDate`, on this repository and on `microsoft/vscode` | 1 point each |

Wave 3. Spec: [event triggers](../spec.md), sections 5.5, 5.6, 5.7 and 5.11.

## What

1. One loop in the runner, in `runner/events/`, beside the watch. It starts with the first `triggers` frame that holds an entry, and stops with an empty one.
2. The pace of spec section 5.5: each repository every 60s, `N x 2.88s` above 20 repositories, 5m after two reads in a row with `remaining` under 1,000, and 5m for a repository after 5 failed reads in a row. The reads run one after the other.
3. The loop uses the sign-in state of the watch. With `signed_out` or `missing` it reads nothing.
4. The report: `POST /v1/automations/events` through `runner/hub/automations.ts`, with each event that is not in `event_seen`, at most 100. The runner writes a key to `event_seen` only when the answer names it.
5. A report with no event goes out at each change of a state of spec section 5.11, and at least every 5m.
6. After a sleep of the machine, the first tick reads each repository that is due. It needs no code of its own: a tick compares the time of the last read with now.
7. A pause, or a change of the repository, the event or the branch, removes the row of `event_watches`. The runner removes a key of `event_seen` that is older than 90 days and that the last read did not give.
8. No log line holds a title or a login.

## Why

This is the poll. It must hold its share of the GitHub limit beside the watch, and it must not lose an event when the hub is away.

## Acceptance check

- With a test clock and the fake `gh`: 50 repositories give at most 1,250 reads in one hour.
- A report that gets no answer is sent again at the next read, with the same key.
- A run on the owner's Mac: a new pull request on a scratch repository shows in the history of an automation within 2m.
- `bun preflight` passes.

## Tests

1. "fifty repositories use up the GitHub limit"
2. "an event is lost when the hub is away at its read"
3. "a repository that is gone costs a call each minute"

## Dependencies

The read and the events. The door.
