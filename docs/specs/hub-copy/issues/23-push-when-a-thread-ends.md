# The switch "Push when a thread ends"

Status: built.

Spec: [the hub copy and the mailbox](../spec.md), section 5.11. It ends the open part of [issue 12](12-thread-push.md): the rule of the "Done" push was there, with no switch.

## What

1. **The store.** The table `push_settings` (migration 0099) has one row with one time, `thread_end_since`. Null, or no row, is off, and off is the default. A time, not a yes or no, keeps the ends from before the switch quiet. The hub reads it at each end of a thread, so a change needs no restart.
2. **The routes.** `GET` and `PUT /api/push/settings`, with `{ "threadEnd": boolean }`. A second `true` keeps the time.
3. **The row.** "Push when a thread ends" in Settings, Notifications, under "Push notifications". Its id is `push-thread-end`. It holds for all devices, so a browser that cannot take a push can still change it. With push off on the service, or with no device, it says so as the row above it does.
4. **The rule** (`threadEndOf` and `threadPushOf` in `platform/notify/thread-push.ts`), checked against the code of now:

   | Case | Push |
   |---|---|
   | A good turn ends, and the thread is idle | "Done" |
   | The turn waits on the owner, or failed | Its own push of issue 12, and no "Done" |
   | A quiet run, a stopped turn, a turn with no result | None |
   | An app streams the thread on the hub | None, and the hub claims the end |
   | A child thread | None. It reports to its parent |
   | A parent whose child has a turn, or whose subagent runs in the background | None, and the hub claims the end. The end of the child starts a turn of the parent, and the last such turn sends "Done" |
   | A shell runs in the background | "Done". A dev server never ends |
   | A turn that a background task started | "Done" when it ends, as for any turn |
   | A follow-up from the queue | One "Done", after the last turn. The runner starts the next turn in the same write |
   | An archived thread | None, and the hub claims the end |
   | A snoozed thread | "Done". A snooze is a mark of one device, and a new turn ends it |
   | The owner saw the end (the seen mark) | None |
   | The hub starts again | None for an old end: the claim of issue 12 holds |
   | The switch goes on | None for a thread that ended before |

## Comparable products

- Claude Code runs its `Stop` hook for the main agent only, and has `SubagentStop` for a subagent. Its `idle_prompt` notification waits while a background agent runs, and not for a shell ([hooks reference](https://code.claude.com/docs/en/hooks), read on 2026-12-27).
- Codex sends its `notify` event for a subagent too. A user asks to tell them apart, because the alerts come while the main agent still works ([openai/codex issue 52922](https://github.com/openai/codex/issues/52922), open).

## Cost

Measured on 2026-12-27 with a real runner core, its line, and a hub with Postgres. Before this issue, the hub reads the row of the copy once for each write.

| | Reads more | Claims more |
|---|---|---|
| A write while a turn runs, switch on or off | 0 | 0 |
| The end of a thread, switch on | 3: the switch, a live child, the newest cards and results | 1 |
| A write after a claimed end (a seen mark, a rename) | 0 | 0 |
| A write to an idle thread that ended in the last 24h, switch off | 1: the switch | 0 |

A whole turn made 7 writes: 7 reads before, 9 with the switch off, 10 with it on. The length of the turn does not change the count of the extra reads, because the rule looks at the summary before it reads anything. The child read is a scan of the copies of the runner: 7ms with 5,000 threads, once for each end.

## Tests

1. "the push texts of a runner thread": a row for each case of the rule that has a bug to name.
2. "the switch sends Done from the next end on": no restart, no old end, a parent with a child.
3. "PUT /api/push/settings keeps the time of a switch that is on".

## Limits

- When the owner stops or deletes the last child or subagent, no turn of the parent follows, so the parent sends no "Done" until its next turn.
- While "Take new runs" is off, a queued message waits and the thread is idle. That end sends "Done", because nothing runs until the owner acts. The queued message sends its own later.
- The hub does not know that the Mac app shows a thread of its own Mac. The seen mark comes a moment after the end, so the phone can still get the push (question 2 of the spec).
- The switch compares the clock of the runner with the clock of the hub. A Mac clock that is behind loses the ends of that many seconds after the switch goes on.
