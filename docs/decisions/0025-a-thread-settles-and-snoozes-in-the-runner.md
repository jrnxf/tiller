# 0025: a thread settles and snoozes in the runner

Status: built. The owner decided the 7-day rule, the groups of the list and the row on a live demo. The other picks are in section 8 of the [thread sections](../specs/thread-sections/spec.md) spec. The [research](../specs/thread-sections/research.md) has the source of each fact on T3 Code.

This record amends the [desktop shell spec](../specs/desktop-shell/spec.md), section 5.17: "Dismiss" goes, and a snooze is no longer a mark of one device.

## Question

The sidebar listed each open thread. It did not say which threads are done, which work and which wait for a later day. A snooze was on one device only, so the phone still showed a thread that the owner had snoozed on the Mac. "Dismiss" archived a thread, and then no list showed it. Where does this state live, and who decides the section of a thread?

## Decisions

| # | Decision | Options that lost | Why |
|---|---|---|---|
| 1 | **The settle and the snooze live in the store of the runner, as state of the reader.** They sit beside the seen mark, and the summary of the thread carries them | A mark on each device. An entry in the log of the thread | The runner is the one place that each device reads. An entry in the log would be news, and news ends a settle |
| 2 | **One pure rule gives the section**: `sectionOf` in `chat/protocol/sections.ts`. The runner stores facts, and never a section | A section column in the store. A rule in each screen | The sidebar, the phone, the board and the search give one answer. A snooze ends at its time with no write |
| 3 | **News ends a settle, by its place in the log** (`newsSeq`) | A new run ends it, as in T3 Code | A quiet run of an automation leaves a settled thread settled |
| 4 | **A new question, approval or failure ends a snooze.** A run that only completes does not | Any new run ends it, as before | The owner asked for quiet until a day. Only a thread that is stuck may break that |
| 5 | **A child that needs the owner brings its parent to the active list** | The section of the parent hides its children | A need must not hide under a settled parent |
| 6 | **"Settle" replaces "Dismiss".** Archive stays apart | Both | A settled thread stays in the list and in the search, one press from its return |

## What T3 Code has, and tiller left out

- Thread groups with names, and pins that each device shares. A pin of tiller is on one device.
- A drag that orders the active list, and a drag that settles a range.
- The cleanup of a worktree and a script at a settle.
- A snooze time of your own, and a snooze with no end. The menu has four times: 1 hour, this evening, tomorrow and next week.
- "Never settle this thread" for one thread.
- A setting that turns the Working section off.

## Consequences

- A runner of an older version does not know the commands. The app then says to update tiller on that machine.
- The snoozes that an older app kept on a device move to the runner at the first start. The code of this move stays until each device of the owner has started once with this build. Then `moveSnoozes`, `withoutSnooze` and the `snoozes` part of the local marks can go.

## Limits of the data

No count from the owner's own use stands behind the 7 days or the 10 settled rows. Both are picks.
