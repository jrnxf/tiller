# Spec: thread sections

Status: approved. Section 5 has the state of each task.
Date: 2026-12-27.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md). The facts behind this plan are in [research.md](research.md).

## 1. Objective

The sidebar groups threads by repository today. It does not say which threads are done, which work and which wait for a later day. The owner wants the list of T3 Code as the default: an active list with no header, then Working, Snoozed and Settled.

The change is a success when all of these are true:

1. The top of the sidebar holds only threads where the next step can be the owner's.
2. A thread that works leaves that list, and returns to its top when it finishes, fails or asks.
3. The owner settles a thread with one action. It returns by itself when it has news.
4. A snooze and a settle show the same on each device, also when no app was open.
5. A thread whose pull request ended, or that had no activity for 7 days, settles by itself.
6. After the update, old threads are in Settled, not in the active list.
7. Each row names its repository, in the quiet look that the owner chose.

## 2. Facts

All facts, with their sources, are in [research.md](research.md). The ones that shape the design:

- T3 stores "settled" and the snooze on its server. One pure function reads them.
- tiller has each other fact already in the thread summary: `state`, `stateSince`, `needsYou`, `tasks`, `lastResult`, `newsSeq`, `lastAt`, `pullRequests`, `parent`.
- `newsSeq` grows only with a turn that is news. A rename and a quiet run of an automation leave it.
- The runner store already keeps reader state that is not in the log: `seen_seq`.
- The snooze of tiller lives in local storage of one device.
- The runner does not keep the time at which a pull request ended.
- The list of the sidebar is already a virtual list of header items and row items.
- [tiller with no server](../no-server/spec.md) removes the hub. The runner serves each device, the device keeps a saved copy of the list, and an outbox on the device replaces the mailbox.

## 3. Rules

1. One pure function gives the section of a thread. The sidebar, the full list, the phone list, the board, the count of "Needs you" and the automatic settling all call it.
2. The runner of a thread is the only writer of its settle and its snooze. This is rule 1 of the no-server spec.
3. A settle and a snooze are state of the reader. They write no entry to the log, so they never make a thread unread and never move it.
4. No rule reads the text of a thread.
5. A wrong automatic action must cost one click to reverse.

## 4. Design

### 4.1 Where the facts live

Three facts go to the `threads` table of the runner store, next to `seen_seq`:

| Fact | Columns | Meaning |
|---|---|---|
| Settled | `settled_at`, `settled_seq` | The time for the order of the Settled list, and the `newsSeq` of the thread at the settle |
| Snooze | `snoozed_until`, `snoozed_at` | The wake time, and when the owner set it |
| Return | `returned_at`, `kept_seq` | When the owner brought the thread back by hand, and the `newsSeq` then |

The thread summary gets three optional fields:

- `settled: { at, seq }`
- `snooze: { until, at }`
- `returnedAt`

The runner sends a summary frame after each write, as it does for the seen mark. Each device reads the same fields, so the phone and the Mac agree. The saved copy of the list (no-server issue 08) holds summaries, so the sections also show with no connection.

### 4.2 The commands

Two new commands in `chat/protocol/commands.ts`. Each has a receipt, as each command has.

| Command | Fields | What the runner does |
|---|---|---|
| `thread.settle` | `settled: boolean`, optional `at` | True: sets the settle to now (or to `at`), clears the snooze and the return. False: clears the settle, sets the return to now and `kept_seq` to the `newsSeq` of now |
| `thread.snooze` | `until: number or null` | A number: sets the snooze, with `snoozed_at` now. Null ("Wake now"): clears it and sets the return to now |

More rules of the runner:

- A command on a thread with children does the same to each child that is not archived. A child has no settle or snooze action of its own.
- A command of the owner that starts or continues a turn clears the snooze: `message.send`, `approval.answer`, `question.answer`, `turn.retry`.
- The runner clears a settle whose `settled_seq` is under the `newsSeq` of the thread, at its next write to the row. The section rule does not wait for that.
- The runner refuses neither command for a thread state. The menu decides what to offer (section 4.9).

### 4.3 The section rule

One function, `sectionOf`, in `chat/protocol/sections.ts`. The runner and each app import it. Its input is a summary, the verdict "the owner label is `you`" and the time.

First, three plain facts of one thread:

- **Needs**: the owner label is `you` (`ownerOf`). This is the rule of "Needs you" today.
- **Works**: the state is `running`. Or `tasks` holds a live background task. Or an open pull request of the thread has "merge when green" on, and no check failed. In each case, the thread does not need the owner.
- **Raised its hand**: `needsYou` of the summary is true, and `stateSince` is after the snooze. A summary with no `stateSince` counts as a raised hand.

Then the section. The first that holds wins:

| Order | Section | When |
|---|---|---|
| 1 | Snoozed | `snooze.until` is in the future, and the thread did not raise its hand |
| 2 | Settled | `settled` is set, and `newsSeq` is not over `settled.seq` |
| 3 | Working | The thread works |
| 4 | Active (no header) | All others |

A row of the list is a parent with its children under it. The row speaks for its tree:

1. If a thread of the tree is in Active by its own facts and needs the owner, the row is in Active.
2. Else the row takes the section of the parent, when that is Snoozed or Settled.
3. Else, if a thread of the tree works, the row is in Working.
4. Else the row is in Active.

So a need of a child can never hide under a settled parent.

What differs from T3, on purpose:

- No Pinned section and no thread groups (section 7).
- The Working section is not a setting. It is always on.
- A settle ends by `newsSeq`, not by "a new run starts". So a quiet run of an automation leaves a settled thread in Settled.

### 4.4 The way in and the way out

| Event | Result |
|---|---|
| A turn starts | Working |
| The turn ends, fails or asks | The top of Active |
| The last background task ends | Active, at the place of its last result |
| The owner settles | Settled |
| News comes for a settled thread | Working or Active, by the rule |
| The owner un-settles | The top of Active |
| The owner snoozes | Snoozed |
| The wake time passes | The top of Active |
| A new question, approval or failure in a snoozed thread | The top of Active |
| A run of a snoozed thread only completes | It stays in Snoozed |
| The owner sends a message to a snoozed thread | The snooze ends |
| The owner wakes it | The top of Active |

A failed check with no agent to fix it gives no new state. It does not wake a snoozed thread and does not bring back a settled one. The count of "Needs you" does not show it then. T3 has the same limit. The pull request screen still shows the check.

### 4.5 The order in each section

| Section | Order |
|---|---|
| Active | Newest return first. A return is the newest of: `lastAt`, `returnedAt`, a snooze time that passed, and `stateSince` of a thread that needs the owner |
| Working | `stateSince` of a running thread, else `lastAt`. Newest first. Both stand still while a run streams |
| Snoozed | Next to wake first |
| Settled | `settled.at`, newest first. The first 10 show, then "Show more" adds 25 |

A thread with no entry keeps the place that the list gives it today.

### 4.6 Automatic settling

A small loop in the runner, `runner/settle/`. It runs each minute, and once after each read of the pull request watch that finds an end. The decision is one pure function, `autoSettleAt`. It gives the settle time, or nothing.

It settles a thread when one of these holds:

1. **Its pull requests ended.** The thread has one pull request or more, each one is merged or closed, and the newest end time is not before the last message of the owner in the thread.
2. **No activity for 7 days.** Activity is the newest of `lastAt`, `returnedAt` and a snooze time that passed.
3. **A quiet automation.** An automation started the thread, a run ended, and the thread never had news (`newsSeq` is 0).

It never settles a thread that:

- is archived, settled or a child;
- is in Working or needs the owner, by the rule of section 4.3, for each thread of its tree;
- has a message in the queue;
- the owner un-settled, while no news came since (`newsSeq` equals `kept_seq`);
- has an open pull request, for rule 3, and for rule 2 when the setting "Keep threads with an open pull request" is on;
- is snoozed, for rule 2.

More details:

- The settle time is the last activity, not now, so the Settled list keeps a true order.
- The watch adds the end time of GitHub (`mergedAt` or `closedAt`) to its read. A row that was read before this change uses its `read_at`.
- Each kind of link counts: `open`, `branch` and `link`. Section 8 has the reason.
- Three settings in the runner settings, with a row each in Settings: "Settle after no activity" (7 days, or off), "Settle when the pull request ends" (on) and "Keep threads with an open pull request" (off).
- A child thread never settles alone. It follows its parent.
- A quiet run never brings a thread back, by rule 3 of section 3 and by `newsSeq`.

### 4.7 The first launch

The store step that adds the columns also settles old threads, once: each thread that is not archived, whose state is not `running` or `waiting`, and whose last entry is older than 7 days. The settle time is the time of that last entry.

Each newer thread stays in Active. The automatic settling of section 4.6 then handles the pull request rule from its first sweep.

T3 does the same for threads that it imports: they arrive settled.

No data says how many threads stay in Active after that step. If the list is still long, an action that settles many threads at once is a later task.

### 4.8 The move of today's snoozes

At the start of the app, for each snooze in local storage that still holds, the app sends `thread.snooze` with its wake time. After the receipt, it removes the local one. A snooze whose machine does not answer waits for the next start.

The section rule never reads local storage. The last task removes the mover and the local snooze code.

### 4.9 Offline, and an older runner

- **The Mac app and its own runner.** They share a socket, so a command always arrives.
- **A machine that does not answer.** The command fails as an archive fails today, with a toast. When the outbox of the no-server spec (its issue 09) lands, both commands wait in it as each command does. This spec adds no queue.
- **The row moves at once.** The app patches the row before the receipt, as `dismiss` does today, and puts it back on a refusal.
- **An older runner.** It refuses a command type that it does not know. The toast says "Update tiller on this machine". Its summaries have no new field, so its threads show in Active and Working only.
- **The hub.** It needs no change. It stores each summary whole, and it reads commands from the shared schema. It is stopped today and goes in the last wave of the no-server spec. This spec adds no hub task and no mailbox task.
- **An older app.** It ignores the new fields and shows the list of today.

### 4.10 The screens

**The sidebar.** Sections are the default. From the top: the Active rows with no header, then Working, Snoozed and Settled, each with a header of 12px that shows the name and the count. A section with no thread shows no header.

- **The place of the sections.** With free space in the list, Working, Snoozed and Settled sit at its bottom, over the foot bar, as in T3. With no free space they follow the active rows and scroll with them.
- **Folds.** A click on a header folds the section. The device keeps the folds under a new key. Working starts open. Snoozed and Settled start folded, so the list opens on what matters now.
- **The tree.** Children stay under their parent, with the fold of today.
- **The virtual list.** A section is a header item, as a repository group is today. Settled shows its first 10 rows and one "Show more" item.
- **Keys.** "Next thread" and "Previous thread" walk the rows in the order on screen. A new key settles the open thread. `S` snoozes it, as today.
- **Stable ids.** The commands `settle`, `unsettle` and `wake` in `web/src/lib/keys.ts`. The sections `section-working`, `section-snoozed` and `section-settled`.
- **Group order by drag.** Sections have a fixed order. No drag.

**The view by repository.** It stays as a choice of each device, in the menu of the filter button: "Sections" (default) or "Repository". In the repository view, the groups hold the Active and Working threads, with the drag order of today. Snoozed and Settled show as sections under the groups. Section 8 has the reason.

**The row menu.** "Settle" replaces "Dismiss". A settled row offers "Un-settle". "Snooze until tomorrow" and "Wake now" stay. "Archive" stays. "Settle" is off while a turn runs, because the next entry would bring the thread back.

**Undo.** The toast of a settle, a snooze and an archive has an "Undo" action for 5s. It sends the reverse command.

**"Needs you".** The filter and its count show each thread that needs the owner and that no snooze and no settle holds. This is the set of today, less the settled ones. The filter stays a flat list. In the sidebar, "Needs you" and "Automations" are icon buttons, first in the foot bar, and not rows over the list. The count is a badge on the "Needs you" icon. Each button has its name in a tooltip.

**Archive.** It stays apart. An archived thread leaves each list and shows only in the Archived view. A settled thread stays in the list and in the search.

**Search.** It finds a thread in each section. A result of a settled or a snoozed thread shows that word.

**The full list.** It is the sidebar at full width, so it gets the same sections.

**The phone list.** From the top: the cards of "Needs you", the other Active rows, then Working, Snoozed and Settled. `phoneGroupsOf` calls `sectionOf`. A long press opens the same menu.

**The board.** Its four columns stay. It leaves out each settled and each snoozed thread, so "Landed" holds only what the owner did not settle yet.

**The search row.** It has the look of T3: a 16px search icon and "Search" at 14px, with no fill and no key hint. The key is in the tooltip. A click opens the palette, as today. At the right are two 28px buttons: the filter and "New thread".

**The top row.** The button that hides the sidebar comes first, then the logo.

**The filter button.** It opens a menu with a project search, "All projects", each project with its icon, and "No project". A choice filters each section and its count, and the button then shows the icon of the project. The badge of "Needs you" still counts every project, and its list shows every project. The menu also holds the choice "Show the list by": Sections or Repository. Both choices are kept on the device.

### 4.11 The row

A row in the active list and in Working has three lines, as in T3:

1. The mark and the short name of the repository (`placeLabel`), with the age or the status at the end.
2. The title, at the full width.
3. The machine with its icon and the child count, with the pull request and the agent mark at the end.

A thread with no project shows the dashed square (`PlaceMark`) and "No project". The spacing is the one of T3: 8px of padding above and below, 10px at the sides, lines of 20px, 20px and 16px with 4px and 2px between them, and 5px between rows and around a section name. A row is 78px.

A row in Snoozed and Settled is one line of 36px, as in T3: the mark, the title and the time, with 1px between rows. Its children have the same form.

The mark is the icon file of the repository (`RepoMark`). Two letters show only for a repository with no icon file. The runner reads SVG, PNG and ICO files (`runner/repositories/icon.ts`), as T3 does.

The look is mock B of the research: a title at rest steps back, the open row and a row with news stay bright.

A row in Working, Snoozed or Settled uses the title color of a row at rest. A snoozed row shows its wake time in place of the age (`9h`, `2d`).

## 5. Waves

Each task is one pull request, and each ships alone. The times are agent wall-clock time, with review and CI.

| Order | Task | What the owner gets | Needs | Time |
|---|---|---|---|---|
| 1 | [Sections in the sidebar](issues/01-sections-in-the-sidebar.md) | Active, Working and Snoozed, with the repository on each row | - | 1h30m |
| 2 | [Settle](issues/02-settle.md) | The Settled section, the settle action, Undo, and old threads out of the way | 1 | 1h30m |
| 3 | [The snooze in the runner](issues/03-the-snooze-in-the-runner.md) | A snooze on each device, with the wake rule of T3 | 2 | 1h |
| 4 | [Automatic settling](issues/04-automatic-settling.md) | A thread settles when its pull request ends or after 7 days | 2 | 1h30m |
| 5 | [The phone list, the board and the search](issues/05-the-phone-list-the-board-and-the-search.md) | The same sections on each screen | 2 | 1h |
| 6 | [Cleanup and the decision record](issues/06-cleanup-and-the-decision-record.md) | One path in the code, and the docs say what is true | 3, 4, 5 | 30m |

Tasks 3, 4 and 5 can run side by side after task 2. The whole build takes about 7h in one line, and about 5h with that wave in parallel.

## 6. Done when

1. A thread that runs is under "Working", and it returns to the top of the active list when it ends.
2. A settle on the Mac shows on the phone with no action there.
3. A settled thread returns after a new message, and stays settled through a quiet run of an automation.
4. A snoozed thread stays hidden through a run that completes, and returns on a new question.
5. A thread whose pull request merged settles within 6 minutes, with each app closed.
6. After the update, no thread older than 7 days is in the active list.
7. Each row names its repository.
8. `bun preflight` and `bun run test:desktop` pass.

## 7. Out of scope

T3 has these, and tiller does not need them now:

- Thread groups, and pins.
- Drag to order the active list, and drag to settle a range.
- Worktree cleanup and scripts on settle.
- Snooze choices, custom times and "indefinitely". The one choice of today stays.
- "Never settle this thread" for one thread. An un-settle already holds a thread until its next news.
- A setting to turn the Working section off.
- `mod+z` for Undo.
- A queue for offline commands. The outbox of the no-server spec covers it.

## 8. The owner's decisions

Each line has a pick. No data from the owner's own use stands behind them: the counts of threads in each state were not measured.

1. **Does the view by repository stay?** Decided by the owner: yes, as a choice of each device, with Sections as the default. Reason: T3 keeps the same choice ("group by project"), the code shipped in PR 1019 one day ago by the owner's own pick, and the virtual list serves both views with one item model. If the owner does not use it, its removal is one small task.
2. **Which pull request links count for a settle?** Pick: each kind. T3 leaves out a link that an agent made. In tiller, the link tool is also how a thread takes its own pull request from another worktree. A wrong settle costs one click, and the thread is at the top of Settled.
3. **Does an open pull request block the 7-day rule?** Decided by the owner: no by default, with a setting to keep such a thread. T3 does the same.
4. **7 days.** Pick: 7, the T3 default, as a setting.
5. **The row with the repository.** Decided by the owner on a mock: three lines, with the order and the spacing of T3.
6. **The settle key.** Pick: `E`. It is free in `web/src/lib/keys.ts`.

## 9. Tests

Few tests, and each one names its bug ([docs/testing.md](../../testing.md)). Each issue file lists its own. No browser test: each rule here is pure or lives in the runner, and a walk through the sidebar scores under 60.
