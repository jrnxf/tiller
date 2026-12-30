# The automation icon and the quiet row

Status: built in PR 1113. Changed from the plan:

- The summary has the new optional field `startedBy`: `{ id, name }` of the automation that sent the first message. The runner reads it from the log, so a thread of before this change gets its icon too. A thread that the owner started keeps no icon when an automation goes on with it.
- The place in the list is `lastAt`. A run that may be quiet does not move it until the run has news. A move at the start would send the row up, and down again at the quiet end.
- The readers of `lastAt`, checked one by one. The sorts of the lists (the runner, the hub and the app), of the repository chip and of the defaults of a new automation read it as "used last", and a watch with nothing to say is no use of a thread. The age of an idle row is the word "Quiet" now. The push reads `lastAt` only for a host stop, to stay silent about a thread of more than 24h. A stop in a weekly watch would then look old. So `lastAt` counts each entry of the run while the thread is `failed`. The Mac alert does not read `lastAt`. An agent that lists threads gets the same value as the list.
- The board and the child list of a thread show an age too, so they say "Quiet" as well.
- A thread that needs the owner for something else, such as a failed check, is not shown as quiet.
- The full list says "Quiet 18m" with a muted mark where it says "Done 3h". Its label always has an age.
- The icon has a tooltip with the name of the automation.
- No unread dot: no list has one today, so there was nothing to hide.
- A run that asked for a secret counted as quiet when it called the tool. It is never quiet now.
- A retry of the owner is never quiet.
- No migration.

**The snooze stays through a quiet run.** Help Scout (by default), Productlane and Meetergo end a snooze when a new message comes. A quiet run brings no message. With the old rule, a watch of each hour ended each snooze within the hour. The summary has a new optional field, `newsSeq`: the last `seq` of a turn that moved the thread. A snooze ends only when it goes past the snooze, so an ask or a failure in the middle of a run still ends it, and a rename does not. The snooze also holds the state and the turn. A snooze of an older app has no such mark, so any news ends it.

**An archived thread comes back, also for a quiet run.** Section 5.4 of the spec says so, and nobody knows at the start of a run whether it is quiet. It comes back to the place that it had before the archive, as read and with the word "Quiet". The Codex app archives a run with nothing to report. To archive the thread again after the run would follow it, but an archive stops the background tasks of the thread and removes its worktree. A pause of the automation keeps its thread away.

**Older versions.** `threadSummarySchema` is a loose object in each version, so an unknown field passes and refuses no frame.

- An older hub keeps `startedBy` and `newsSeq` in its copy and sends them on. The hub line stays open.
- An older app shows no icon, and it shows the age of the last news in place of "Quiet". It gets the right order, because it sorts by `lastAt`. It still ends a snooze at the start of a run.
- An older runner sends no `startedBy` and no `newsSeq`, so its threads have no icon. Its quiet runs show "Quiet", and they still move the thread up and end a snooze.

Wave 4. Spec: [automations](../spec.md), sections 5.7 and 5.15.

## What

1. The summary of a thread says which automation started it. The runner sets it from the `from` of the first message.
2. The thin sidebar, the full list and the phone home show the automation icon before the title of such a thread.
3. A thread whose last turn was quiet shows "Quiet" in place of the age, in the muted color, with no unread dot. It does not move up in the list.
4. A run that needs the owner sits in Needs you with its usual state word, and the icon.

## Why

The owner decided that the output of an automation is a thread in the list, like any thread. The icon says who started it.

## Acceptance check

- The rows match their mock.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a thread of an automation looks like a thread of the owner"
2. "a quiet run moves its thread to the top of the list"

## Dependencies

The service as a sender. Quiet runs.
