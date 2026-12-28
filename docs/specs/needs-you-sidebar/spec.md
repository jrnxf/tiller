# Spec: the Needs you sidebar

Status: replaced by [the desktop shell spec](../desktop-shell/spec.md), section 5.15. The thin sidebar (its issue 05) took the place of this sidebar and removed its files, so the file names below are history.
Date: 2026-12-16.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

The thread panel of the sidebar lists threads newest first. It does not say which thread needs the owner, or why. This build turns the approved sidebar mock into the real thread panel, with real data and real actions.

The change is a success when all of these are true:

1. The threads that need the owner lead the list, with no header. Each row says what the thread needs: Answer, Offer, Failed or New host.
2. Every other thread is in one of three groups: Working, Snoozed or Settled.
3. One rule in the service puts each thread in exactly one section. Every list, count and page reads that rule.
4. The owner can order the rows, stack repeats, snooze, dismiss, rename and copy a link from the row.
5. A hover card shows what a row cannot hold: the agent's words in full.
6. A row names its repository with a mark, and a generated title says what the thread is about.

## 2. Facts

| Fact | Where |
|---|---|
| The sidebar has a brand row, a Search row and a "New thread" row. The `N` key and `⌘K` work | `web/src/components/shell.tsx`, `web/src/components/sidebar-panels.tsx` |
| The thread panel has a "Needs you" group with a header. The browser works out the reason from two reads: Waits, Failed and "Offers a handoff" | `sidebar-panels.tsx` |
| A failed row stays in place while it is open, so the list does not move under the pointer | `useKeptFailedRow` in `sidebar-panels.tsx` |
| A failed run clears when the owner opens the thread: the app writes `thread_views.seen_at` | `platform/db/schema.ts` (`threadViews`) |
| An offer clears when the owner says no to it: the app writes `runs.handoff_dismissed_at` (migration 0071) | `platform/db/schema.ts`, `platform/db/handoffs.ts` |
| An agent definition names one handoff target and one button label, such as "Fix it". The data has no kind of offer | `platform/define/agent.ts` (`HandoffDefinition`) |
| A question that waits for the owner is stored in `approvals.question` | `platform/db/schema.ts`, `platform/db/approvals.ts` |
| A thread names a repository only through its pull request. `workspaces` has one row for each run that works in a git checkout: repository, branch and pull request. A scheduled or webhook agent has runs and no workspace | `platform/db/threads.ts`, `platform/db/schema.ts` |
| `runs.agent_id` and `runs.trigger_kind` are both `NOT NULL`, so every thread can name its agent and how its run started | `platform/db/schema.ts` |
| A webhook `select` can return a group key with `withGroupKey`. Only the issue label trigger sets a repository on it | `platform/define/triggers.ts` (`GroupedInput`) |
| The title is a template: `agent.title()` writes it once on the first run. No rename exists | `platform/define/agent.ts` (`TitleContext`) |
| The model pick makes one-shot model calls on the host: no tools, a JSON schema for the answer | `platform/model-pick/sdk-call.ts` |
| The feed groups with `groupBy(sql\`1\`)`, by column position. A bound value in a `GROUP BY` once gave Postgres error 42803 | `platform/db/threads.ts` (`groupThreads`) |
| Base UI parts exist for a hover card and a dropdown menu. No context menu part exists | `web/src/components/ui/hover-card.tsx`, `web/src/components/ui/dropdown-menu.tsx` |
| A new cold-load read must be named in the preload list, or `bun preflight` fails | `platform/http/page-reads.ts` |
| The GitHub App client of the service can read a file of a repository (`request`, contents read) | `platform/github/app.ts` |
| The last migration on `main` is 0073 | `platform/db/migrations/` |

## 3. Rules

1. Base UI for each primitive. No new dependency.
2. Drizzle for each query (`db.orm`, awaited through `run()`), in `platform/db/`.
3. No "Loading..." text. A list that loads shows skeleton rows in the shape of the final rows, with no layout shift.
4. An age in the UI has no space (`2m`, `3h`, `1d`).
5. Color on the state words only: Answer in the attention color, Failed in the destructive color. The title line has no color.
6. No feature flag and no new environment variable. The title model is a constant in code.
7. Each slice is one pull request, and each ships alone.
8. Migrations: take the next free number on `main` at merge time. A branch that merges second renumbers.

## 4. Design

### 4.1 The thread panel, from top to bottom

1. **Top row.** Search (`⌘K`), the order menu, and "New thread" as an icon button. The `N` key stays. The brand row is gone. The order menu hides in the Dashboard view.
2. **Needs you rows, no header.** Line 1: the repository mark, the repository and the branch or pull request in grey, then the state word, its icon and its age. Line 2: the title.
3. **Stacks.** Repeats on one repository, branch and state show as one row with a count.
4. **Overflow.** Six rows, then "Show N more".
5. **Working.** Live runs with a spinner: "Working 1h", "Queued 3m".
6. **Snoozed.** Each row shows the time left.
7. **Settled.** The first 5, then "Show N more".
8. **Foot.** Dashboard and Settings stay where they are.

The row under the pointer shows a ⋯ button in the place of the state.

### 4.2 The sections

Each thread is in exactly one section. The rule, in order:

1. **Working** when the newest run runs or is queued.
2. Else **Snoozed** when `snoozed_until` is in the future.
3. Else **Needs you** when the newest run waits, or it failed and the owner did not see it, or a run of the thread met a new host that the owner did not see, or a run of the thread has an open offer.
4. Else **Settled**.

The need of a Needs you thread is one of four. The first that holds wins, in the order of the table:

| Need | State word | When |
|---|---|---|
| answer | Answer | The newest run waits for the owner |
| failed | Failed | The newest run failed, and `thread_views.seen_at` is older than its end |
| host | New host | The sandbox refused a run of the thread a host (`network_refused` in `blocked_attempts`) that no earlier run was refused, and `thread_views.seen_at` is older than that refusal |
| offer | Offer | A run passed and offers a next step, not dismissed, at most 7d old |

The "What you do" order sorts Answer, then Offer, then Failed, then New host. Failed comes before New host, as the run ended badly, while a refused host often did not stop the run.

The moves between sections:

- A run waits, fails, or passes with an offer: Working to Needs you.
- The owner answers: Needs you to Working.
- A run passes with no offer, or the owner cancels it: Working to Settled.
- The owner snoozes the thread: to Snoozed.
- The snooze time ends: back to the section that the facts give.
- The owner dismisses it, a run takes the offer, the offer is older than 7d, or the owner opens a failed thread or a thread with a new host: Needs you to Settled.
- A follow-up, a retry or a new run of the thread starts: to Working. This ends a snooze.

Settled is derived. It has no stored flag (decision 1).

#### The new host need

Added on 2026-12-17, after the build. A coding run at `limited` reaches only the hosts on its list. A refused host went only into the blocked attempts record, and only `tiller blocked` read it. The new host need tells the owner, through the same rule and the same rows.

- The need is a query over `blocked_attempts`, in `needKindOf` (`platform/db/threads.ts`). It adds no table and no migration.
- A refusal is new when no other run was refused the same `host:port` before it. Equal times order by the run id, so two runs at one instant give one item.
- So each new host gives one item, on the thread of the first run that met it. A later refusal of the same host, in any thread, gives none.
- Opening the thread writes `thread_views.seen_at`, as for a failure, so the need clears. Dismiss does the same write.
- The row shows "New host" with a globe and lock icon, in the grey of an offer. The hover card shows the run's refused `host:port` and the Envoy detail.
- The service sends no push for it. The sidebar is the one channel.

### 4.3 Where a row says it is

The first line of a row names its place. The service fills a `where` field from the first source that has one:

1. The workspace of the newest run: repository, branch, pull request.
2. The subject that a webhook `select` returned for the run (decision 4).
3. The repository of an open offer.
4. None: the row shows the agent and how its run started, such as "nightly on schedule", "webhook" or "manual".

### 4.4 The data flow

- **Read.** `GET /api/threads/sidebar` gives the Needs you rows, the Working rows, the Snoozed rows, the first 5 Settled rows and each total. `GET /api/threads?section=settled` pages the rest. Both are Drizzle queries in `platform/db/threads.ts`.
- **One rule.** `sectionOf()` holds the rule of 4.2 as one Drizzle expression. Every read and every count imports it. No query writes the rule again (risk 1).
- **View model.** `web/src/api/sidebar-view.ts` orders, stacks and caps the loaded rows, and works out the ages. It is pure.
- **Writes.** Snooze, settle, rename, a new title and a mark upload. Each write ends with a thread frame on `/api/events`, so each open tab reads the sidebar again.
- **Actions.** One action list feeds the ⋯ menu and the right-click menu.

### 4.5 The hover card and the menus

The card shows info only. Every action lives in the menus. Issue 04 holds the full behavior.

- One card for the whole sidebar. It opens after the pointer rests on a row for 450ms. While it is open, it moves to the next row at once.
- The card shows the state and its age, the title, the agent's last words (clamped to 4 lines), and one line of facts.
- The ⋯ menu and the right-click menu hold the same items. A key runs an item only while the menu is open.
- A row that the owner snoozes or dismisses stays, marked, until the pointer leaves the list.
- A device with no hover gets no card. The narrow sheet gets no card.

### 4.6 Titles

- At the start: the template of `agent.title()`, as today.
- About 5s later: a title from the task, by one small model call.
- When the run ends: a title from the task and the result.
- A rename by the owner locks the title. Later writes skip it. "Generate a new title" runs the same call on demand and removes the lock.

One function writes all three. It follows `platform/model-pick/sdk-call.ts`: one call on the host, no tools, a JSON schema for the answer, a 15s limit. The answer is one title of at most 60 characters. The model is Haiku. The call never blocks a run. The task text is data, and the schema allows only a title.

### 4.7 Repository marks

The mark is a fixed 16px box. Its source, in order:

1. An upload: a PNG, JPEG or WebP of at most 256KB. It wins.
2. A file in the repository, read by a runner in the checkout of a thread ([thread protocol](../thread-protocol/spec.md) 5.29). It ranks each image by its name (`favicon.svg`, then `icon.svg` or `app-icon.svg`, then `logo.svg`, then a PNG or an ICO), then by the fewest folders. It skips test, fixture and vendor folders.
3. Two letters on a color from a hash of the name. The browser draws them, with no request.

The letters show until the image has loaded, so the row does not shift.

## 5. The owner's decisions

Decided in the plan review and two rallies on 2026-12-16. Each one is the recommended option.

1. **Settled is derived, with no flag.** Every thread with no live run, no need and no snooze is settled. Dismiss does the write that fits the row: `thread_views.seen_at` for a failure, `runs.handoff_dismissed_at` for an offer. A stored flag would be a third way to clear a thread, and it could disagree with the other two.
2. **An offer has no kind.** Every offer shows one state, "Offer". The agent's own button label says the step: the main menu item reads "Fix it". No agent definition changes.
3. **"Fix it" opens the start form**, with the task filled in, as today. A one-click start can follow later as its own change.
4. **A webhook `select` may return an optional subject**: repository, branch and pull request number. The service stores it on the run, and the row shows it. A thread with no repository still shows the agent and how its run started.
5. **A new run ends a snooze.** A snooze says "not now" about what the thread showed then. A new run is new information.
6. **The service writes the end title**, with the same call as at the start. It works for every agent with no change to any agent.
7. **The icon upload is in Settings**, in a Repositories row.
8. **Opening a failed thread still clears it**, as today. Dismiss does the same write.
9. **The Needs you count leaves out snoozed threads.** The count and the rows read one rule.
10. **The hover card shows info only**: the state, the title, the agent's last words clamped to 4 lines, and one meta line. It has no buttons.
11. **Every action lives in the row ⋯ menu and the right-click menu.** The keys work only while that menu is open. Answer opens the thread.
12. **The card opens after a 450ms rest**, then follows the pointer from row to row.
13. **A row that leaves stays until the pointer leaves the list.**

## 6. Waves

The issue numbers give the owner's order. Times are agent wall-clock estimates for the code, a review of the diff, `bun preflight`, the Check run on the pull request and the one on `main`. A Check run takes about 8m (measured: 7m 57s, 8m 28s and 8m 18s on 2026-12-16). The writing times are not measured.

| Wave | Issues | Time |
|---|---|---|
| 1 | 01 the rows and the top row | 1h30m |
| 2 | 03 the thread states and the snooze. Beside it: 02 the order menu and the stack, then 06 the repository marks | 2h |
| 3 | 04 the hover card and the menus. Beside it: 06 if it is not done | 1h30m |
| 4 | 05 the titles | 2h |

The longest chain is 01, 03, 04, 05: about 7h. The total in series is about 9h45m.

## 7. Done when

1. The Needs you rows lead the thread panel with no header, each with its state word, its icon and its age.
2. Each thread shows in exactly one section, and the database test of risk 1 passes.
3. The Dashboard swap row count and the Needs you rows agree, and neither counts a snoozed thread.
4. Snooze, Dismiss, Rename, "Generate a new title", Copy link and Open pull request work end to end from both menus.
5. A recording at full speed of the pointer down the list shows no flicker of the card, and no row moves under the pointer.
6. A row with a repository shows its mark. A row with no repository shows the agent and how its run started.
7. No "Loading..." text shows. Each group loads with skeleton rows and no layout shift, in the light and the dark theme, at the desktop width and in the narrow sheet.
8. `bun preflight` passes.

## 8. Tests

Each test names the bug it catches, as [the test bar](../../testing.md) asks. The build adds nine tests and no browser test.

| The bug | Level | Issue |
|---|---|---|
| A thread with an open offer and a failed newer run shows the wrong state word | Database, `platform/db/threads.test.ts` | 01 |
| A webhook run whose `select` named a pull request shows no branch in its row | Database | 01 |
| Two failures on different branches stack into one row | Unit, `web/src/api/sidebar-view.test.ts` | 02 |
| A snoozed thread still shows under Needs you | Database | 03 |
| A thread shows in two sections, or in none, or the sidebar and the count disagree | Database: one thread in each state, read by every read | 03 |
| A generated title replaces the name that the owner typed | Unit, fake model call | 05 |
| A title call that fails stops the run | Unit, fake model call | 05 |
| An SVG from a repository runs a script in the app | HTTP: the headers of the image route | 06 |
| An icon file in the repository wins over an upload | HTTP | 06 |

Why no browser test. Each candidate scores under 60 by the rules of the test bar. The hover card and the ⋯ menu: 40, a detail of one screen. The snooze flow in the browser: 50, since the database test proves the rule. The row shape: 20, a layout. The page-reads browser test that exists already guards the new read.

## 9. Risks

1. **Two copies of the section rule (low).** The rule drives the rows, the paging and the counts. A second copy would let the sidebar, the badge and the Overview disagree. Plan: one `sectionOf()` Drizzle expression that every read imports. Group by column position, as `groupThreads` does, so 42803 cannot come back. Drizzle has no `CASE` builder, so one `sql` fragment stays, in that one place. One database test checks that every read puts each thread in the same section.
2. **A thread with no repository (medium).** A scheduled or manual agent with no workspace has no repository. Plan: the row shows the agent and how its run started, so each row keeps two lines and the list does not shift. No data exists on how many threads have no repository.
3. **The hover card gets in the way (low).** The list under the pointer changes when a row leaves. Plan: the card holds info only, and a row that leaves stays until the pointer leaves the list. Record a pointer pass at full speed in issue 04. No data exists on how often a card opens by chance.
4. **The title call costs money and time (medium).** About $0.003 and two calls of about 5s for each thread, from the model pick measurements (Haiku, 14 tasks, about 5.2s and $0.0015 a call). A paused credential pool makes the call fail. Plan: the call is off the path of the run, has a 15s limit and keeps the title that is there.
5. **A new cold-load read is not in the preload list (medium).** This has happened before on this sidebar. Plan: change `platform/http/page-reads.ts` in the same pull request as the read.
6. **Migration numbers (low).** Issues 01, 03, 05 and 06 each add one migration. Plan: pick the number at merge time.

## 10. What is not measured

- The writing time of each slice: an estimate.
- How many threads need the owner at once, and how many repeat on one branch: no data. The cap of six and the stack come from the owner's picks.
- The title call: the model pick numbers are an upper guide, since the title prompt is shorter.

## 11. Out of scope

- A push message when a snooze ends.
- Kinds of offer (fix, handoff and the like): see decision 2.
- A one-click start of an offer: see decision 3.
- Any change to the Runs screen, the Overview or the Dashboard view of the sidebar, beyond the shared top row.
