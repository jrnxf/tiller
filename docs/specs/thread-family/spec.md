# Spec: the thread family

Status: approved mock, picks made on 2026-12-29. Built.
Date: 2026-12-29.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

This spec builds on [tools for threads](../thread-tools/spec.md) (sections 5.6 and 5.7), [thread sections](../thread-sections/spec.md) (sections 4.3, 4.10 and 4.11) and [thread screens](../thread-screens/spec.md) (the thread panel).

## 1. Objective

A thread that started child threads is a family: the parent, its child threads, and the subagents of each of them. Today the owner sees the family only as rows in the sidebar and as cards in the chat. The owner cannot see the whole run at once, and cannot see when each part worked.

The build is a success when all of these are true:

1. A thread with child threads has a view switch in its header: Chat, Tree, Timeline.
2. Tree shows the parent card on top, each child thread as a card under it, and each subagent as a small line at its thread.
3. Timeline shows one bar for each thread on a time axis, and a thin bar for each subagent.
4. Both views update live, work from the saved copy with no network, and work for a thread of another machine.
5. The sidebar has the setting "Child threads": "When they need you" (default), "Always", "Never".
6. Three or more finished children in an open list fold behind one quiet text button.
7. The agent has a rule for when to use a subagent and when to start a child thread.

## 2. Terms

| Term | Meaning |
|---|---|
| Child thread | A thread that another thread started with `thread.start`. The owner can open it, write to it and approve in it |
| Subagent | A helper that the agent starts with its own Agent tool inside one turn. It is steps in the log of its thread. The owner can read it, not write to it |
| Family | One parent, its child threads in the list, and the subagents of each |
| Finished child | A child with no turn (not `running`, not `waiting`) that did not fail and does not need the owner |

## 3. Facts

| Fact | Where |
|---|---|
| A child thread starts no child. Depth is 1 | `runner/tools/limits.ts:9` |
| One parent has at most 6 running children and 20 children that are not archived | `runner/tools/limits.ts:11`, `runner/tools/limits.ts:13` |
| A thread that `thread.start` makes with `top: true` has no parent. No field links it to the thread that made it | `runner/tools/thread.ts:140`, `runner/tools/thread.ts:167` |
| The summary of a thread has the title, the state, `needsYou`, `parent`, `firstAt`, `lastAt`, `stateSince`, `settled`, `snooze`, `archived` and `pullRequests` | `chat/protocol/thread.ts:368-486` |
| `lastAt` is the time of the last entry that counts as work | `chat/protocol/thread.ts:395-401` |
| A pull request of a summary has a number, a title and a state (`open`, `merged`, `closed`) | `chat/protocol/thread.ts:144-150` |
| The summary has no fact of a subagent. `tasks` holds only the live background tasks | `chat/protocol/thread.ts:441-445` |
| A subagent is an Agent tool call. Each step of the subagent has `parentToolUseId`, the id of that call | `chat/protocol/events.ts:78-101` |
| Only the Claude mapper writes `parentToolUseId`. No file under `runner/drivers/` names it | `chat/server/mapper.ts:51`, `chat/server/mapper.ts:138` |
| The title of a subagent is `description` of the input of its Agent call | `chat/protocol/summary-facts.ts:323-327` |
| A background Agent call ends at once, and its subagent works on. The mapper knows the live ones by id, but the stored event `background.agents` has only a count | `chat/server/mapper.ts:507-525`, `chat/protocol/schema.ts:412-415` |
| A new stream starts with no live background subagent | `chat/server/mapper.ts:226-232` |
| The summary facts are one fold. The runner, the fake source and the app share it | `chat/protocol/summary-facts.ts:1-4`, `chat/protocol/summary-facts.ts:536` |
| The runner folds each entry into the facts as it writes it, and spreads the facts into the summary | `runner/thread/host.ts:834`, `runner/thread/host.ts:4172`, `runner/core/core.ts:644-699` |
| The runner sets the whole summary in the list at each change of a thread | `runner/core/core.ts:866-880` |
| The page opens a thread with the tail of its log, not the whole log | `web/src/api/protocol-client.ts:144-148` |
| The saved copy keeps each summary row that the schema accepts. The schema is a loose object, so it keeps a new field | `chat/client/saved/store.ts:551-555`, `chat/protocol/thread.ts:368` |
| The list of the app joins the summaries of each machine by thread id | `chat/client/threads/join.ts:158-174` |
| The thread view reads the joined list already | `web/src/components/thread/thread-view.tsx:634` |
| The child threads of a thread are the summaries whose `parent` is it. `GET /v1/threads` has no filter by parent | `chat/client/thread-panel.ts:630-643` |
| The list tree puts a child under its parent, oldest start first. A child whose parent is not in the list sits at the top level | `chat/client/threads/tree.ts:1-5`, `chat/client/threads/tree.ts:41-70` |
| The sidebar hides the children of each parent that is not open, and keeps the open parents on the device | `web/src/components/thin-sidebar.tsx` |
| A closed parent row shows the most urgent mark of its children | `web/src/components/thin-sidebar.tsx` |
| The count on a parent row is a button that opens and closes the children | `web/src/components/sidebar-row.tsx` |
| The full list has no rows of its own. The thin sidebar draws them | `web/src/components/full-list.tsx:1-6` |
| The sidebar choices are one object on the device, read with a default for each part | `web/src/lib/sidebar-rows.ts` |
| The List options popover has the control "Needs you" | `web/src/components/sidebar-filter.tsx` |
| The tree lines of the sidebar have an opaque color, mixed with the sidebar background | `web/src/index.css` |
| The thread route keeps only `machine` in its search | `web/src/router.tsx:270-271` |
| The thread view can open at the entry of a `seq`, and loads history pages until that entry shows | `web/src/router.tsx:643-645`, `web/src/components/thread/thread-view.tsx:890-893` |
| The text that the agent gets for the thread tools is `toolInstructions.thread` | `runner/tools/index.ts:25-33` |
| The key table has no one-key key on `v` | `web/src/lib/keys.ts:49-250` |
| A Base UI segmented control exists | `web/src/components/ui/segmented-control.tsx` |
| The state mark of a child thread is one shared component | `web/src/components/thread/child-mark.tsx:1-4` |

## 4. The owner's decisions

These are closed. A task does not reopen them.

1. The header switch has Chat, Tree and Timeline. Tree is the main family view.
2. Tree goes from the top down. The parent card is on top. The child threads are cards on one row, and they wrap to more rows in a long run. Each row is the same level. The subagents of a thread are small lines under its card. The subagents of the parent are beside the parent card.
3. Timeline has one bar for each thread on a time axis, and a thin bar below for each subagent.
4. Both views have a summary line on top (needs you, working, failed, finished, and a toggle for the subagents) and a footer with the selected item and "Open thread" or "Show in its chat".
5. A child thread is a card. A subagent is a small line. The sidebar never shows a subagent.
6. The sidebar setting "Child threads" has "When they need you" (default), "Always" and "Never". It lives in the sidebar rows setting, and the List options popover sets it.
7. With 3 or more finished children in an open list, they fold behind a full-width quiet text button: "Show 4 finished" with a chevron, then "Hide finished". The button has no outline. It is not on the tree line. The tree line ends at the last real child.
8. A tree line has an opaque color, so two lines that overlap do not look brighter.
9. Depth stays at 1.
10. The agent gets this text: "Use your own subagent to search, read or review inside this turn. Start a child thread only when the work needs its own branch, must go on after your turn, or the owner asks for a thread."

## 5. Design

### 5.1 Where the data comes from

**The decision.** The summary of a thread gets one new optional field, `subagents`. The shared fold of the summary facts fills it. The family views read only the joined list of summaries. They open no log and call no new path of the runner.

```ts
subagents?: {
  /** Each Agent call of the main model in the log. */
  total: number
  /** The newest 30 by start, oldest first. */
  list: {
    /** The tool call id of the Agent call. */
    id: string
    /** `description` of the input, cut to 80 characters. Absent until the input comes. */
    title?: string
    /** The `seq` of the `step.start` of the call, so the chat can open there. */
    seq: number
    startedAt: number
    /** Absent while the subagent works. */
    endedAt?: number
    /** `error` or `stopped`. Absent for a subagent that works or ended well. */
    end?: string
  }[]
}
```

A thread with no Agent call leaves the field out.

**Why.** Each fact of a child thread is in its summary already (section 3). Only the subagents are missing. Three ways can add them:

| Way | Live | Saved copy, no network | Another machine | Cost |
|---|---|---|---|---|
| The page reads the logs | Needs an open stream for the parent and for each child, up to 21 | Needs the saved log of each child | Works | The page opens a thread with a tail only, so it must load the whole log of each thread |
| A new read of the runner for one family | Needs a second stream or a poll | Needs a new saved record and its own rules | Needs the path on each machine | A new path, a new cache, a new saved store |
| A field on the summary (the pick) | The list stream carries it | The saved copy keeps the row | The joined list carries it | More bytes in each summary of a thread that used subagents |

The summary reaches each place that the views need, with no new moving part. The runner folds each entry already, so the fold costs one map lookup for each step entry.

**What it costs.** One item is about 150 bytes of JSON: an id of about 30 characters, a title of at most 80, three numbers. With the cap of 30, the field is at most about 4.5 kB for one thread. This is a count of the field sizes, not a measurement. The runner sends the whole summary at each change of a thread, so a thread with 30 subagents sends those bytes each time. The first task measures the real size of a summary before and after on a log with 30 Agent calls, and names both numbers in its pull request.

**The cap.** `list` holds the newest 30 Agent calls by start. `total` counts each call. When `total` is above the length of `list`, the views show one quiet line, "12 earlier subagents", with no action. The constant is `SUBAGENTS_MAX` in the protocol.

**The fold rule.** A subagent is an Agent call of the main model: a `step.start` of kind `tool` with the tool name `Agent` and no `parentToolUseId`.

- It starts at the `at` of that entry.
- Its title comes from the `tool.input` of the call.
- A step with `parentToolUseId` makes no item. So a subagent of a subagent has no line of its own.
- A foreground call ends at the `step.end` of the call. The status `error` gives `end: "error"`. The status `stopped` or `dropped` gives `end: "stopped"`.
- A background call does not end at its `step.end`. The event `background.agents` gets a new optional field `ids`, the tool call ids of the live background subagents. A call that an event names is a background call. It ends at the first later `background.agents` event that does not name it. The optional field `end` of that event (`error` or `stopped`) says that it failed, or that a stop or the end of `claude` cut it.
- A `result` or a `run.cancel` of a turn ends each call of that turn that is still open, as `stopped`. A background subagent keeps its turn open, so a good end always comes before the `result`.
- A turn that a restart of the runner cut gets its `result` at the next start. Its calls end when the turn ended: at the stop of the runner, or at the last work of the turn after a crash (thread screens spec 5.9). So the Timeline does not count the time that the runner was off.
- A `run.start` ends each call that is still open, as `stopped`. A new stream has none from before.

A log from before the field `ids` has no way to name a background subagent. Its background calls end at the `step.end` of the call. The owner is the only user, so no code fixes old logs.

**What the views read for a child thread.**

| What | From the summary |
|---|---|
| Title | `title` |
| State | The existing child mark and the needs-you set of the list |
| Start | `firstAt` |
| End of the last work | `lastResult.cutAt`, when a restart of the runner cut the last turn, else `lastAt`. Now, while the thread has a turn |
| Failed | The state `failed` |
| Pull request | `pullRequests`: the newest that is not closed, else none |

**Limits of the data.**

- A thread of Codex or of an ACP agent has no subagent lines. Only the Claude mapper marks the steps of a subagent.
- The mock had a dashed card, "own thread, started from here". No field links a top-level thread to the thread that made it, so the build leaves it out.
- The time of a bar is the clock of the runner. The "now" of a live bar is the page clock that the rows of the sidebar use, so a row and a card change in the same frame.

### 5.2 The view switch and the address

- The switch shows in the header of a thread that has one child thread or more in the joined list. A thread with no child has no switch.
- It is the Base UI segmented control, with the three choices as radio items.
- The view is in the address: `?view=tree` or `?view=timeline` on the thread route. No `view` is Chat. Back and Forward walk through the views, and a link opens a view.
- A thread opens in Chat. The app keeps no last view.
- A `view` on a thread that has no child shows Chat, and the route drops the value with a replace.
- Tree and Timeline take the place of the turns and of the composer. The thread panel at the right stays as it is.
- The selected item is state of the view, not of the address. At the start it is the first child that needs the owner, else the parent.
- "Open thread" on a child goes to that thread. "Open thread" on the parent goes to Chat of this thread. "Show in its chat" on a subagent goes to Chat of its thread and opens at the `seq` of the item, through the path that a hit of the log search uses.
- While the list has not come yet and the address names a view, the page shows a skeleton in the shape of the view: the summary line, the parent card, one row of three cards, the footer. No text says that it loads. The footer has a fixed least height, so a new selection moves nothing.

### 5.3 Tree

- One pure function gives the place of each part from the width of the view, the count of children and the count of subagent lines of each. A resize observer of the view gives the width. No layout library: the depth is 1 and a parent has at most 20 children, so the layout is one row rule.
- The sizes come from the mock: the parent card is 52px high and at most 260px wide. A child card is 66px high, with a title of 2 lines at the most. A subagent line is 20px. The gap is 14px.
- All children are on one row when each card can be 140px or more. Else the row holds an even count of cards of 168px or more, and the rest wrap to the next rows. Each row is centered under the parent.
- The lines are one SVG path with one stroke of the foreground at 25%. One path paints each point once, so no place where two lines meet looks brighter.
- The subagents of the parent sit at the right of the parent card when 150px or more are free there. With less room the parent card names their count ("5 child threads, 2 subagents, 1h4m"), and Timeline and Chat show them.
- A child card shows the title, the state mark, and one of: its work time, "Needs you" or "Failed". The pull request shows as "#412" at the right, with the existing icon of its state.
- A card that needs the owner has the needs-you border color. A selected card has the accent background. Each card and each line has a hover state and the pointer of a button.
- The toggle "11 subagents" hides and shows each subagent line. The device keeps it. It does not show for a family with no subagent.

### 5.4 Timeline

- The first row is the parent. Then each child in start order, each with its subagents under it. The subagents of the parent come right under the parent row.
- The name column is 270px, and 158px in a view under 640px. The axis is sticky at the top.
- The axis goes from the earliest start of a child or a listed subagent to now. When nothing in the family has a turn, it ends at the last end. The bar of the parent is cut to this span. A parent can be days older than its first child, so the axis does not start at the start of the parent.
- The tick step is the smallest of 1m, 5m, 15m, 30m, 1h, 2h, 6h, 12h and 1d that gives 8 ticks or fewer, and 4 or fewer in a view under 640px. A longer family has steps of 2, 4 or more days.
- A bar is at least 3px wide. The work time stands at the right of the bar. A live family has a line at "now".
- The colors: live for a thread that works, the needs-you color for one that waits for the owner, the failure color for a failed one, a quiet grey for a finished one. The bar of the parent is thin and grey, because it spans the whole axis.

### 5.5 The summary line and the footer

- The counts are of the child threads: "1 needs you", "2 working", "1 failed", "1 finished". "Needs you" and "failed" show only above 0.
- The footer names the selected item, with one line: "Child thread, needs you: <the open card>", "Child thread, working for 34m", "Subagent of <title>, finished in 6m", "Parent thread".

### 5.6 Phone, keyboard and screen reader

- At phone width the switch is a full-width row under the phone header. It covers no icon.
- Tree uses the same function. At 390px it gives 2 cards in a row. Timeline halves the ticks and never scrolls sideways. The footer keeps the safe area at the bottom.
- The check of the phone layout is an automated run at 390px. No task gives the owner a phone pass.
- Each view is one tab stop with a moving focus. The arrow keys move the focus and the selection: left and right inside a row of cards, up and down between the parent, the rows and the subagent lines. In Timeline, up and down move by row. Enter does the action of the footer. Home goes to the parent.
- The order in the document is the parent, its subagents, then each child with its subagents. The view is a list with a nested list for each thread.
- Each item has a name that says its kind, title, state and time: "Child thread, Outbox for unsent messages, needs you, 50m". A state is never a color alone: each has its mark or its word.
- The summary line is a polite live region. The toggle has `aria-pressed`.
- With reduced motion, a live mark does not spin.

### 5.7 Commands and stable ids

| Id | Kind | What |
|---|---|---|
| `thread-view-next` | Key row, `v`, place `thread` | The next view of the switch, from Tree or Timeline. In the chat, V types in the field. Only on a thread with children |
| `thread-view-chat`, `thread-view-tree`, `thread-view-timeline` | Palette commands | Open that view of the open thread |
| `family-subagents` | Palette command | Show or hide the subagents |
| `thread-view-switch` | Control | The switch in the header |
| `family-tree`, `family-timeline` | Panels | The two views |
| `sidebar-child-threads` | Setting | The control in List options |
| `sidebar-finished-children` | Control | The button "Show 4 finished" |

The ids live in code as constants, in the form of `web/src/lib/keys.ts`.

### 5.8 The sidebar setting

`SidebarRows` gets `children: "needs" | "always" | "never"`, with the default `needs`. The List options popover gets the control "Child threads" under "Needs you". The first choice reads "Needs you" there, because "When they need you" is wider than the popover. Its tooltip has the full words.

One pure function, `treeRowOf` in `chat/client/threads/child-rows.ts`, gives the child rows of a parent. The sidebar, the keys for the next and the previous thread, and the mark of a hidden row all read it.

| Setting | The child rows | The count on the parent | The mark of the parent |
|---|---|---|---|
| When they need you | Closed: a row for each child that needs the owner. Open: each child | A button that opens and closes the rest | Its own |
| Always | Each child | Plain text, no button | Its own |
| Never | None | Plain text, no button | The most urgent mark of its children, as a closed parent has today |

- The open thread always has its row in "When they need you" and in "Always", also when it is a finished child. In "Never" the parent has the quiet mark that it has today for a hidden open thread.
- The device keeps the open parents, as today.
- The sidebar never shows a subagent.

**The finished fold.** In a list that shows each child (an open parent, or "Always"), with 3 or more finished children, those rows fold behind one button. The open thread never folds. The button is as high as a child row and as wide as the list. Its text starts where a child title starts. It has no outline and no mark on the tree line, and the tree line ends at the last child row above it. The fold is closed again after a reload: the page keeps it in memory only.

**Each list.**

| Place | What the setting does |
|---|---|
| The thin sidebar and the full list | The table above. Both draw the same rows |
| The filter "Needs you" | Nothing. A child that needs the owner is a row at the top level, as today |
| The cards of "Needs you" | Nothing. A child that needs the owner has its card under each setting, and the card takes the place of its row |
| A grouping that draws no tree today | Nothing |

**Settled, snoozed and archived children.** The rules of the thread sections spec stay. A child follows its parent, and has no settle or snooze of its own. The sidebar and the family views show the children that are in the joined list: not archived and not `ended`. The count of the parent card is that count. A settled or snoozed child has no mark of its own in the tree. A child whose parent is gone is a top-level thread with no switch.

### 5.9 The rule for the agent

`toolInstructions.thread` gets the text of decision 10 as its own line, right after the line that describes `start`.

## 6. Waves

The times are the wall-clock time of an agent, with review and CI. They are estimates. No earlier build was measured for them.

| Wave | Tasks | Why this order |
|---|---|---|
| 1 | [01](issues/01-subagents-in-the-summary.md) (about 45m), [02](issues/02-agent-rule.md) (about 10m), [03](issues/03-sidebar-child-threads.md) (about 60m) | No task needs another. They touch different files |
| 2 | [04](issues/04-view-switch-and-tree.md) (about 90m) | It shows the field of task 01 |
| 3 | [05](issues/05-timeline.md) (about 45m) | It fills the third choice of the switch of task 04 |

## 7. Done when

1. A thread with a child shows the switch. A thread with none does not.
2. `?view=tree` and `?view=timeline` open the views, and Back returns to the view before.
3. A subagent that starts in a child shows as a line under the card of the child with no reload, and its mark changes when it ends.
4. With the network off, a page from the saved copy shows the tree with the subagents of the last sync.
5. A family of 20 children at 390px and at 1600px has no card over another and no card out of the view.
6. Each setting of "Child threads" gives the rows of the table in section 5.8, and a child that needs the owner is never out of sight in "When they need you".
7. Four finished children under an open parent show as "Show 4 finished".
8. The whole of each view works with the keyboard alone.
9. `bun preflight` and `bun run test:desktop` pass.

## 8. Out of scope

- A second level of child threads.
- A link from a top-level thread to the thread that started it.
- Subagent lines for Codex and ACP threads.
- Archived children in the family views.
- A zoom, a pan or a broken axis in Timeline.
- Stop or approve from a card. The owner opens the thread for that.
- A fix of old logs for background subagents.
