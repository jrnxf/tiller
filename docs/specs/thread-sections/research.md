# Research: how T3 Code sorts its threads into sections

Date: 2026-12-27. Source: `pingdotgg/t3code` at commit `f780c67c4f6e353d7e29374cea0b997d0ecd9521`, read from its code and its user guide. The paths below are in that repository, unless a line says tiller.

A second reader checked each claim against both code bases on 2026-12-27. The last section lists what that check changed.

## The short answer

T3 does not guess with a model. It never reads the text of a thread to decide its status. It keeps a few hard facts for each thread, and one pure function puts the thread in exactly one section.

Three choices make it feel right:

1. **"Done" is a stored state, not a derived one.** A thread that finishes returns to the top of the active list and stays there. It leaves only when the owner settles it, or when a hard fact says that the work is over: its pull request merged or closed, or 7 days passed with no activity.
2. **Working threads leave the active list.** The active list then holds only threads where the next step can be the owner's. A thread returns to the top when it finishes, fails or asks.
3. **Each way out has a way back.** A new run brings back a settled thread. A new question, an approval or a failure ends a snooze early.

## The section rule

`resolveThreadListSection` in `packages/client-runtime/src/state/threadList.ts`. The first that holds wins:

| Order | Section | When |
|---|---|---|
| 1 | Snoozed | A wake time in the future, and the thread did not raise its hand |
| 2 | Settled | `settledOverride` is `settled` |
| 3 | Pinned | The owner pinned it |
| 4 | Working | The agent works and nothing waits for the owner |
| 5 | Active (no header) | All others |

So Active is the rest: a thread that finished, failed, asks a question or was never started.

More facts of `partitionThreadList`, in the same file:

- The Working section is a setting of each device ("beta", on by default). With it off, a working thread stays in Active.
- A thread in a thread group never goes to Working, and neither does a pinned thread.
- A child thread (a subagent, a side chat, a delegated task) that shows under its parent is not a row of the list. The parent row speaks for it.
- A settled thread with a message that waits in the offline queue of the device stays out of Settled.
- Settled wins over Working. A thread that the owner settles while it runs shows in Settled until its next run starts.

## What "working" means

`isThreadRunWorking` in `threadInbox.ts`:

- Not working when an approval, a question or a request of a subagent is open, even while the process runs. `isThreadWorking` adds: not working while a message of a guest waits.
- Working when the runtime is active.
- Also working when the runtime is `idle` and still alive: the turn ended, but the thread waits on subagents, background tasks or a watched pull request.
- Also working when another machine reports work (`remoteWorking`).
- Not working in plan mode, when the run ended and a plan waits for the owner.

## What ends a snooze early

`threadRaisedHandWhileSnoozed` in `threadSettled.ts`:

- An approval. A question that is newer than the snooze. A request of a subagent. A message of a guest. A failure that is newer than the snooze, or a failure with no time.
- A run that only completes does not end it. A long thread that wakes itself for background work stays hidden.
- To snooze a thread with an open question means "ask me later", so that question does not wake it.
- `canSnooze` refuses a snooze while an approval is open, while a request of a subagent is open, while a message of a guest waits, and in the 2 minutes after a message that no run took yet.
- The user guide says that a new message also wakes the thread. The code path of that was not read.
- A snooze whose time passed stays on the thread. Its wake time then counts as activity.

## What settles a thread by itself

`apps/server/src/orchestration-v2/ThreadSettlementService.ts` (`isAutoSettlementCandidate`, `pullRequestSettles`, `resolveAutoSettlementAt`). It runs on the server, so it works with each app closed. It sweeps each minute, and also after each event that can end work: a run that ends, a background task that ends, a pull request that syncs.

It settles a thread when one of these holds:

- **Its pull request ended.** A closed pull request always counts. A merged one counts while the "on merge" setting is on (the default). The end time must not be before the newest of: the thread's creation, the last message that resumed it, and the time of a snooze that the owner set after an un-settle by hand. This rule also settles a snoozed thread.
- **No activity for 7 days** (the default, `DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS`). Activity is the newest of: the last message of the owner, the request, start and end of the last run, the last wake, and a snooze time that passed. A snooze that holds blocks this rule. The setting "Keep threads with a PR" blocks it for a thread with any pull request.

Which pull request counts (`threadOwnsPullRequest`, `settlementPullRequestLinks`):

- One that the thread created, one that the owner linked by hand, one that matches the branch of the thread, or one that the thread was started to review. Other pull requests of the same stack count with it.
- A pull request that an agent links for context does not count.
- A link that was made after the pull request ended does not count.
- One open pull request, or one that was never read, blocks the pull request rule for the whole thread.

It never settles a thread that:

- is archived or settled already;
- works, or waits for background work;
- has an open approval, question or other request;
- has a blocked tool call that the owner did not see;
- has a message of a guest that waits;
- has a message that no run took yet (2 minutes at most);
- watches a pull request;
- is pinned, or has automatic settling off for this thread;
- the owner brought back by hand (`settledOverride` is `active`), unless a snooze holds.

Settling sets the time to the last activity, not to now, so the Settled list keeps a true order.

## What a settle and an un-settle write

`Orchestrator.ts`, the commands `thread.settle`, `thread.unsettle`, `thread.snooze`, `thread.unsnooze`:

- A settle also clears the snooze, the pin and the drag order, stops each pull request watch and turns off "resume at reset".
- An un-settle by hand sets `settledOverride` to `active`. That value blocks automatic settling.
- The start of a new run sets `settledOverride` to null. So a new message brings a settled thread back, and it also ends the block of an un-settle by hand.
- A pin also un-settles and ends a snooze.
- A thread that T3 imports from another tool arrives settled (`AgentSessionImporter.ts`). This is how T3 keeps old work out of the active list.

## The order in each section

| Section | Order |
|---|---|
| Active | Newest return first. A return is the newest of: created, un-settled, last run asked for, last run ended. A drag by the owner places a row until its next return. The rows do not move while a run streams |
| Working | By the last send of the owner |
| Snoozed | Next to wake first |
| Settled | Last settled first. The first 10 show, then 25 more for each "Show more" |

## The row

`threadStatus.ts`:

- `shouldRecedeThreadListRow` dims a row that is busy, or that the owner read and that has nothing new. A question or an unread result stays bright. An approval that the owner read dims too. This is the quiet look that the owner likes.
- An unread result is a run that completed after the last visit. A run that the owner stopped does not count, and neither does a scheduled check with nothing to report. A thread that the owner never visited is not unread.
- A failure that the owner opened stops showing as failed.
- An unpin, a settle, a snooze and an archive each offer a 5s Undo, on web and desktop only.
- With no project header over it, each row shows its project. The exact parts of the T3 row were not read from its code.

## What tiller has today

From tiller at `138153b1`:

| Fact that T3 uses | tiller | Where |
|---|---|---|
| State: running, waiting, failed, idle | Yes | `threadSummarySchema`, `chat/protocol/thread.ts` |
| When the state began | Yes, `stateSince` | same |
| Open question or approval | Yes | `OpenCard`, `chat/client/open-card` |
| "This thread needs the owner", by the runner | Yes, `needsYou` | `chat/protocol/thread.ts` |
| Background tasks after a turn | Yes, `tasks` | `chat/protocol/thread.ts`, drawn by `TaskMark` |
| Last result, cancelled or not, quiet or not | Yes, `lastResult` | same |
| News that a quiet run and a rename do not move | Yes, `newsSeq` and `lastAt` | `foldPlace`, `chat/protocol/quiet-run.ts` |
| Read mark | Yes, `seenSeq` in the runner store and a local mark | `runner/store/schema.ts`, `chat/client/threads/marks.ts` |
| Pull requests with their state (open, merged, closed) | Yes, `pullRequests` | `chat/protocol/thread.ts` |
| How a thread got its pull request | Yes: `open`, `link` (the agent's link tool) or `branch` | `linked_by`, `runner/store/schema.ts` |
| Child threads under their parent | Yes | `threadTree`, `chat/client/threads/tree.ts` |
| Snooze | **On this device only**, in local storage. One choice: until 09:00 tomorrow | `chat/client/threads/marks.ts`, `web/src/components/row-menu.tsx` |
| Snooze ends early | On any new turn that is news, not only on a request | `snoozeEndedBy`, same file |
| Settled | **No.** "Dismiss" in the row menu sends the same command as "Archive" | `dismiss`, `chat/client/threads/store.ts` |
| When a pull request merged or closed | **No.** The watch keeps the state and the time of its last read (`read_at`), not the end time of GitHub | `PullRequestRead`, `runner/github/client.ts` |
| Undo | **No.** A toast has no action. Only the delete dialog names undo | `web/src/components/row-menu.tsx` |
| A place for reader state that is not in the log | Yes: `seen_seq` in the `threads` table of the runner store | `runner/store/schema.ts` |
| A hub that passes new summary fields | Yes: the summary schema is loose, and the hub copy stores the summary whole | `platform/db/copy.ts` |
| The list as groups of rows in a virtual list | Yes: a header item and row items | `ListItem`, `web/src/components/thin-sidebar.tsx` |

So the main gap is one stored fact, "settled", and a snooze that each device can see. Both must live with the thread on its runner.

Two more facts of tiller:

- The hub schema has a `threads` table with a `snoozed_until` column. No code reads it. It is a rest of the threads of the old engine, and it goes with the hub.
- An older tiller spec derived "Settled" with no flag ([needs-you sidebar](../needs-you-sidebar/spec.md), decision 1). The desktop shell spec replaced that spec, and its sidebar is gone. That rule put each finished thread in Settled at once. T3 does the reverse, and the owner asked for the T3 way.

## The look that the owner chose

Mock B, "T3 quiet", chosen on 2026-12-27, with "a result that the owner did not see stays bright" = yes. Dark theme, as OKLCH lightness with no chroma:

| Part | On `main` | Dark | Light | In the uncommitted work of this branch |
|---|---|---|---|---|
| Title at rest | 0.985 | 0.67 | 0.46 | Yes, `--sidebar-title` |
| Title of the open row, weight 500 | 0.985 | 0.82 | 0.28 | Yes, `--sidebar-title-open` |
| Title with a new result or a request, weight 500 | 0.985 | 0.90 | 0.20 | Yes, `--sidebar-title-new`, by `hasNews` |
| Machine, age, count | 0.72 | 0.60 (0.68 on the open row) | 0.53 (0.49) | Not checked |
| Section or group name, 13px | 0.985 at 90% | 0.60 | 0.53 | Not checked |
| Icons of the nav, search and foot | 0.72 | 0.55 | 0.60 | Yes, `--sidebar-icon` |
| Fill of the open row | `#262626` | `#2a2a2a` | 0.935 | Light yes. Dark is `oklch(0.265 0 0)`, with `#2a2a2a` in one theme variant |
| Claude mark | full | 60%, full on hover | same | Not checked |
| Repository mark | full | 65% | same | Not checked |

The search field has no fill and shows its key on hover. The foot has no top line. All row text keeps a contrast of 4.5 or more (measured lowest: 4.54 dark, 5.03 light).

`main` at `138153b1` has none of mock B. The working tree of this branch holds a first build of it that is not committed: the title tokens, the icon token and `hasNews` in `chat/client/threads/band.ts`. The last column says what that work covers. The build of the sections starts from that work, checks the "Not checked" lines and changes only what differs.

## Not measured

- How many threads the owner has in each state at once.
- If 7 days is the right limit for tiller. It is the T3 default.
- Which folds T3 opens by default for the Working, Snoozed and Settled sections.
- How often a tiller thread links a pull request for context only.

## What the check changed

1. The date was one day in the future.
2. The pull request rule was too short. The end time is compared with three times, not only with the last message. A link made after the end does not count. The rule also settles a snoozed thread. A merge counts only with a setting on.
3. Five guards of automatic settling were missing: a blocked tool call that nobody saw, a guest message, a message that no run took yet, the "Keep threads with a PR" setting, and the per-minute sweep.
4. A new run sets the override to null. The first text said only that a message brings the thread back. The null also ends the block of an un-settle by hand.
5. Settled wins over Working, and the Working section is a setting of each device.
6. An imported thread arrives settled. This matters for the first launch in tiller.
7. Three more cases of "working" and three more refusals of a snooze were added.
8. Both "Not checked" cells are filled: tiller keeps no end time of a pull request, and it has no Undo.
9. "Dismiss" is not a kind of settle. It is a second name for Archive.
10. The table of the look now says which lines the uncommitted work of this branch covers. `main` has none of them.
