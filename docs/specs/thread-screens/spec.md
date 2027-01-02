# Spec: the screens of a thread

Status: a draft that carries the owner's answers of 2026-12-20. Section 6 holds the decisions that are made. Section 7 holds the questions, and the owner settled each one. The issue files in `issues/` build the spec. Each issue file names its pull request when it lands.
Date: 2026-12-20.

This spec covers everything inside one thread, on the desktop and on the phone. It builds on [the thread protocol](../thread-protocol/spec.md) and [the runner](../runner/spec.md). The window, the sidebar, the Workspace row with its quota bar, and the Workspace screens belong to [the spec of the desktop shell](../desktop-shell/spec.md). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

This spec also owns two things that the desktop shell reads: the owner label table (section 5.8, issue 04) and the phone screens of the web app (section 5.12). The phone screens are input to the later spec of the phone app (decision [0014](../../decisions/0014-thread-system-plan.md), item 1), which owns the shell of the phone app itself.

## 1. Objective

Round 12 of the mocks settled the look of the app (decision record in section 6). Decision [0014](../../decisions/0014-thread-system-plan.md), item 5, froze the wire and left the screens free. This spec turns the round 12 thread screens into parts that an agent can build: what each part shows, where its data comes from on the wire, and what the wire does not carry yet.

The spec is a success when all of these are true:

1. A thread of the runner shows in the thread view: its turns, a fold for the steps of each finished turn, the live step of a running turn, and the answer of each turn.
2. The owner can send a message, steer a running turn, change the mode and the model, attach a file, and answer an approval in place, all through commands of the protocol.
3. One pure function gives the owner label of a thread ("Needs you", "Agent fixing", "Waiting for CI", "Ready for you" and the rest). The thread panel, the phone and the rows of the desktop shell read it.
4. The owner can start a thread: pick a repository, pass the trust step in a new folder, and get the mode that the repository sets.
5. The phone shows the home list and the thread screen of round 12, on the installed web app (decision [0009](../../decisions/0009-the-phone-app.md)).
6. Each part of a screen maps to an event, a frame or a command of the protocol, or it is in the list of gaps (section 5.14).

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| The chat parts take the state of the chat client as props. A host gives one `SessionSource` | Decision [0005](../../decisions/0005-chat-registry-items.md), `chat/protocol/session.ts` |
| The run view already folds the work of a finished reply into one line: "Worked for 11s · 5 steps". Live, it shows "Working for 3s" and what the run does now | `web/src/components/chat/agent-message.tsx` (`WorkHeader`) |
| The work time of a reply does not count the waits for the owner | `web/src/components/chat/work-time.ts`, `chat/client/turns.ts` |
| The client groups steps into model turns and tool calls, with no React and no DOM | `chat/client/turns.ts`, `chat/client/outline.ts` |
| The client knows the `TodoWrite` tool of Claude as a task step. It also reads the task list of `TaskCreate` and `TaskUpdate`, which newer Claude Code uses for its plan (`taskList`) | `chat/client/outline.ts` |
| An approval card exists. The `approval` event holds the question, the effect, the fields, a body, the pull request of a `pr.open` card, the size of the changes, and an optional list of options. Its states are `pending`, `approved`, `denied`, `not_used` (approved, but the model did not make the call again) and `cancelled` (the run ended before the answer) | `web/src/components/chat/approval-card.tsx`, `chat/protocol/events.ts` (`ApprovalEvent`, `ApprovalState`) |
| The Claude driver fills an approval with a `question` (the title from the SDK, else "Claude wants to use <tool>.") and an `effect` (the description from the SDK, else empty). It fills no fields, no body, no pull request, and no size of the changes. A plain Bash command also gets options: "Approve", a lasting grant that names what it allows ("Always allow `git push` here"), and "Deny". A push that ends in exactly ` 2>&1` counts as the same push, and no other redirect gets the grant. The grant holds for one thread and one folder, and ends with the thread or when the runner restarts: a stop, another model and a new session keep it. The card says this in one line, and names the folder when it is not the folder of the thread. A folder that the card cannot show whole gets no lasting grant. An automation or another agent that writes into the thread uses it too | `runner/drivers/claude/driver.ts` (`canUseTool`) |
| A deny goes to the SDK as `behavior: "deny"` with no `interrupt`, so the turn continues after a deny | `runner/drivers/claude/driver.ts` (`permission`), the Agent SDK `PermissionResult` type |
| A composer and a queue list exist for the run page | `web/src/components/chat/composer.tsx`, `web/src/components/chat/composer-queue.tsx` |
| The `session` frame gives the state name, what the thread can do now (`can`), its options and its queue | `chat/protocol/session.ts` (`SessionInfo`) |
| `can.send.whileBusy` is `none`, `queue` or `steer`, and `can.send.interrupt` says if a message can cut the turn. `can.attachments` gives the kinds and the size limit | `chat/protocol/session.ts` (`Capabilities`) |
| An option has an id, a label, a value and its choices. `option.set` changes it. The runner writes `thread.update` for it | `chat/protocol/session.ts` (`SessionOption`), runner spec section 5.4 |
| The `session` frame names the state of a thread: `idle`, `running`, `waiting`, `ended` or `failed` | `chat/protocol/session.ts` (`SessionState`) |
| The thread host of the runner sets `idle`, `waiting`, `running` or `failed`. It sets `failed` when no turn runs and the last turn failed by the rule of section 5.8. A stopped turn, a turn that a limit stopped, a turn with a denied card and a cut turn that waits end as `idle`. The next message or `turn.retry` leaves `failed`. The runner spec names no rule for `ended` | `runner/thread/host.ts` (`state`), `chat/protocol/failed-turn.ts` (`turnFailed`) |
| The thread host gives `can.send` with `interrupt: true` and `whileBusy: "steer"`, or `whileBusy: "queue"` for a driver that cannot steer (ACP). It never gives `false`. It gives `can.cancel: turn !== null`, so `can.cancel` is `false` each time no turn runs. An interrupt stops the turn and writes `run.cancel` with `from: "running"`, then the `user.message` that starts the next turn, with no `queuedId`, in one write. A `turn.cancel` writes the `run.cancel`, and then the `user.message` of the first queued message, with its `queuedId`, when the queue holds one. The runner writes `steer.read` when the agent read a steer, and `steer.drop` when the turn ended first. It writes none of `steer.remove`, `steer.now` or `note`: only the host writes them | `runner/thread/host.ts` (`state`), `runner/queue/queue.ts` (`cut`, `start`), `platform/runtime/` |
| A stopped turn (a turn that a stop or "Send now" of the owner ended with a `run.cancel`) ends after the next turn starts: its `approval.update` and its `result` come after the `user.message` of the next turn, with the `turn` id of the stopped turn. The driver ends the old turn through the serial chain of the host, behind the command that stopped it. Each entry names its turn in `turn` | `runner/queue/queue.ts` (`cut`, `start`), `runner/thread/host.ts` (`serial`, `endTurn`), protocol spec section 5.1 |
| The thread host gives two options: `permissionMode`, with the modes of the driver, and `model`, with the models of the driver. Each choice has a label for the owner. The Claude driver gives `default` (Ask), `acceptEdits` (Accept edits), `plan` (Plan), `auto` (Auto), `dontAsk` (Don't ask) and `bypassPermissions` (Bypass permissions), and the models `""` (Default: no model, so Claude Code picks), Opus 5.5, Fable 5.2, Sonnet 5.5 and Haiku 5.5 (`runner/drivers/claude/choices.ts`). The fake driver gives the same lists. A value that the driver does not list comes first, with the value as its label. `option.set` takes only these two ids. It takes a mode of the list, and a model of the list (`""` among them) or any model string that is not blank. The host gives no effort option, and it always sends `can.attachments: false` | `runner/thread/host.ts` (`state`, `option.set`) |
| The `cost` event gives the cost of one query (`queryCostUsd`) and the running total of the session (`totalCostUsd`). The `totalCostUsd` of a `result` is the same running total, so a sum of it counts a cost more than once | `chat/protocol/events.ts` (`CostEvent`), `chat/server/mapper.ts` (`emitCost`) |
| The mapper gives the input and cache tokens of a model call only to the first step of the call. Each other step of the call gets 0 | `chat/server/mapper.ts` (`onCallUsage`) |
| The runner emits `rate_limit.sample` with the window, the utilization, the reset time and the status of each limit window. Its mapper is trusted by default | `chat/server/mapper.ts` (`onRateLimit`), `runner/drivers/claude/driver.ts` |
| `thread.start` holds the title, the runner, the place (repository, branch, folder), the provider, the model, the permission mode and the parent. `thread.update` holds the fields that changed, of four: the title, the model, the permission mode and the archived mark. It has no effort | `chat/protocol/schema.ts` |
| `thread.create` requires the runner, the place, the provider, the model, the permission mode and the first message. It has no effort field and no title field | `chat/protocol/commands.ts` (`threadCreateSchema`) |
| The create path writes no title to the log, so the log of a thread that the app makes holds none. The thread host still gives its summary a title: the newest title of `thread.start` and `thread.update`, else the title that the agent wrote after the first good turn (section 5.2), else the first line of the first `user.message` by the rule of the top bar (section 5.2). A title that the owner or an agent sets wins, and an empty one gives the written title or the first line back | `runner/thread/host.ts` (`observe`, `facts`), `runner/thread/title.ts`, `chat/protocol/title.ts` (`firstLine`) |
| The Claude driver gives the note of a deny to the agent as the message of the deny. It gives the note of an approve to no agent: the allow result of the SDK has no message. The runner keeps the note in `approval.update` | `runner/drivers/claude/driver.ts` (`permission`), `chat/protocol/events.ts` (`ApprovalUpdateEvent`) |
| `can.send` is `false` or the `whileBusy` and `interrupt` pair. `can.cancel` is a boolean. The `reason` of the `session` frame says why a control is off now | `chat/protocol/session.ts` (`Capabilities`, `SessionInfo`) |
| `GET /v1/info` gives the kind, the id, the name and the versions of the source. Through the hub, the source is the hub. The owner of a thread in the state of the hub holds only the id of the runner, whether its line is open, and when the hub last heard from it | `chat/protocol/version.ts`, `chat/protocol/thread.ts` (`threadOwnerSchema`) |
| The permission mode is a free string on the wire. A driver lists the modes of its provider and its default | `chat/protocol/schema.ts`, runner spec section 5.3 |
| `step.usage` gives the tokens of one step: input, output, cache read and cache creation | `chat/protocol/events.ts` (`StepUsageEvent`) |
| No event carries the checks of GitHub or the state of a pull request | `chat/protocol/events.ts` |
| A turn cut by a restart of the runner ends with a `result` of status `error` and terminal reason `runner_restart`. Its subtype says why: `runner_restart_resume`, `_cancel`, `_approval`, `_limit`, `_setting` or `_no_session` | Runner spec section 5.5, `runner/restart/` (PR 438) |
| The hub serves the state of a thread with `mailbox`. A command in the mailbox is `waiting`, `sent`, `accepted`, `refused` or `taken_back`. The list of the hub holds only `waiting`, `sent` and `refused`: an `accepted` or a `taken_back` command leaves it. The hub refuses to take back a command that it sent | `chat/protocol/thread.ts` (`threadStateSchema`), `chat/protocol/mailbox.ts` |
| A command with an id that the runner knows gets its first receipt again and has no second effect | Protocol rule 6, `chat/protocol/commands.ts` |
| A summary of a thread holds the id, the runner, the title, the state name, a "needs you" mark, the place, the provider, the model, the parent, the times of the first and the last entry, the last `seq` and the archived mark. The protocol does not say when the "needs you" mark is set | Protocol spec section 5.8. No schema exists for it yet |
| An SDK session of Claude shows no trust dialog, so the hooks and the MCP servers of a repository run on its first turn. The runner closes this gap at `thread.create` with its trust mark. This spec adds the dialog | Runner spec sections 2, 5.3 and 5.11 |
| The web app installs to the Home Screen. Until the Expo app exists, the phone shows the web UI | Decision 0009 |
| "Until the hub copy is built, a thread on the Mac shows only in the app on that Mac." The host runner moves to the protocol last, in a spec of its own | Decision 0014, its consequences and item 4 |

### 2.2 The products

The owner's rule for a choice of product behavior: do what most comparable products do. The behavior of the tiller app of today is not a reason. The facts below were read on 2026-12-20. Section 6.3 uses them.

| Product | Fact | Source |
|---|---|---|
| Claude Code | `Ctrl+T` shows or hides the to-do checklist of Claude "in the status area" | [Interactive mode](https://code.claude.com/docs/en/interactive-mode) |
| Claude desktop | The Code tab has a side panel with a "Plan" pane and a "Background tasks" pane | [Desktop](https://code.claude.com/docs/en/desktop) |
| Cursor | The agent shows its to-do list "in chat" (changelog 1.2). The docs do not say where in the chat | [Changelog 1.2](https://cursor.com/changelog/1-2) |
| Claude Code | It shows a trust dialog when it starts in a folder that the owner has not trusted. The trust is kept for each folder. A `-p` session, as an SDK session, shows no dialog | [Security](https://code.claude.com/docs/en/security) |
| VS Code | Trust is kept for each folder. The owner can trust a parent folder, which trusts each folder inside it | [Workspace trust](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust) |
| Codex CLI | Codex can start read-only until the owner trusts the folder | [Approvals and security](https://learn.chatgpt.com/docs/agent-approvals-security.md) |
| Claude Code in VS Code | After a reload cut a step in the last hour, Claude continues that step by default (`continueAfterReload`) | [VS Code guide](https://code.claude.com/docs/en/vs-code-guide.md) |
| Claude Agent SDK | An opt-in `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` resumes a session that ended mid-turn | [Environment variables](https://code.claude.com/docs/en/env-vars) |
| T3 Code | After a restart, it sends the prompt of a cut turn again by itself, up to 3 times (`MAX_RESENDS = 3`) | Runner spec section 2, [t3code `ProviderRuntimeRecoveryService.ts`, line 63](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L63) |
| Claude Code | `--continue` and `--resume` open a past session. The page names no message that the CLI sends. The owner types the next one | [Sessions](https://code.claude.com/docs/en/sessions) |
| Codex CLI | `codex resume` opens a past session by its id, or the last one with `--last`. The owner types the next message. The reference lists no control for a cut turn | [Developer commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli) |
| Cursor | After the agent stopped on a dropped connection, "Retry" on the message, or Review and then "Resume", "continues from the last saved state". This is a staff reply on its forum, not its docs | [Forum, post 10](https://forum.cursor.com/t/bug-agent-stopped-retrying-repeatedly-on-windows-standalone-desktop-app/169376/10) |
| ChatGPT | When an answer hangs, the owner clicks "Stop generating" and then "Regenerate", which writes the answer again | [Troubleshooting error messages](https://help.openai.com/en/articles/7996703) |
| Claude Code | A background session stops at a shutdown. It starts again from its saved conversation when the owner replies | [Agent view](https://code.claude.com/docs/en/agent-view) |
| Claude | The limit warnings are "Approaching session limit", "Approaching weekly limit" and "5-hour limit reached - resets [time]". The usage is in Settings > Usage | [Error messages](https://support.claude.com/en/articles/12466728), [Usage](https://support.claude.com/en/articles/11647753) |
| ChatGPT | The usage is in Settings > Usage. At a limit, a notice says so, with the reset time | [Choosing a model in ChatGPT](https://help.openai.com/en/articles/11909943-gpt-5-5-in-chatgpt) |
| Codex CLI | It warns in the chat at 50%, 75%, 90% and 95% of a limit: "Heads up, you have less than 25% of your 5h limit left." | [codex `tui/src/chatwidget/rate_limits.rs`](https://github.com/openai/codex/blob/ad29dc197acc3e38c27f01969b6826214825e188/codex-rs/tui/src/chatwidget/rate_limits.rs#L21): the thresholds at line 21, and the template at lines 70 and 96, with the value at 75% |
| Claude desktop | A usage ring sits "under the prompt box or next to your name at the bottom of the sidebar". A click shows the use of the plan | [Desktop](https://code.claude.com/docs/en/desktop) |
| Codex app | A review pane shows what changed, takes a note on a line, and stages or reverts | [Code review](https://learn.chatgpt.com/docs/code-review.md?surface=app) |
| Claude desktop | A diff view shows the changes file by file before a pull request. The "Changes" card opens it | [Desktop](https://code.claude.com/docs/en/desktop) |
| Claude Code in VS Code | "Review Session Changes" opens a read-only diff tab | [VS Code guide](https://code.claude.com/docs/en/vs-code-guide.md) |
| GitHub Desktop | The app shows the diff of each change before a commit | [Committing and reviewing changes](https://docs.github.com/en/desktop/making-changes-in-a-branch/committing-and-reviewing-changes-to-your-project-in-github-desktop) |
| Claude desktop | The mode selector sits in the row under the prompt box | [Desktop](https://code.claude.com/docs/en/desktop) |
| Claude Code in VS Code | The name of the mode is at the bottom of the prompt box. A click picks another mode | [VS Code guide](https://code.claude.com/docs/en/vs-code-guide.md) |
| Claude Agent SDK | `AskUserQuestion` gives 2 to 4 options for each question. The host app adds an "Other" choice that takes text | [User input](https://code.claude.com/docs/en/agent-sdk/user-input) |

No primary source was found for these:

- The place of the plan in Codex.
- The "Continue generating" of ChatGPT, the retry of the Claude apps, and what the Retry and Resume of Cursor send to the model.
- Where the phone apps of Claude, ChatGPT and Codex show a limit.
- The review of Cursor, and the mode pick of Cursor and of the Codex app.
- These picks of this spec:
  - The first `allow_once` option is the primary answer (section 5.4).
  - The last repository comes first (section 5.13).
  - The usage line starts at 80% (section 5.12).
  - Enter sends (section 5.6).
  - The phone field shows the agent, the mode and the model, and a tap opens that list in a sheet (section 5.12). Round 12 shows a plus button with no action.

The docs of Cursor now redirect to another domain, so its facts above come from its changelog only.

## 3. Terms

The terms of the protocol spec (section 3) and the runner spec (section 3) hold. This spec adds:

| Term | Meaning |
|---|---|
| Thread view | The main area of the desktop window for one thread: the top bar, the conversation, the composer and the thread panel |
| Conversation | The turns of a thread, from the first to the last, in one column |
| Turn | The entries with one `turn` id: the message of the owner and the work of the agent on it, up to its `result`. Its view model type is `ThreadTurn`. It is not the `Turn` type of `chat/client/turns.ts`, which is one model turn |
| Fold | The one line at the top of the work of a turn that holds its steps: "Working 12s" while the turn runs, then "Worked for 3m 40s" in the same place |
| Live step | The one row at the bottom of a running turn: the call that runs now, or "Thinking" while the model thinks, with a shimmering verb. A streaming text takes its place. It opens in 220ms, as in the picked mock `m-think-real` |
| Answer | The text that ends a turn |
| Card | A block in the conversation that asks the owner for an answer: an approval card or a question card |
| Agent's plan | The todo list that the agent keeps for itself, from its own tool calls |
| Thread panel | The right column of the thread view: pull requests, changes and child threads |
| Owner label | Who owns the next step of a thread, in a few words: "Needs you", "Agent fixing", "Waiting for CI", "Ready for you" |
| Delivery line | The line under a message that another device sent, which says where the message is |
| Trust step | The check before the first thread in a folder that the owner has not trusted |
| Home list | The first screen of the phone: the threads in three groups |

## 4. Rules

1. **The wire is frozen.** The screens use only the events, frames and commands of the protocol and the runner. A part that needs more data is a gap (section 5.14). This spec changes no wire spec.
2. **Base UI for each primitive.** No Radix. The chat parts stay registry items that take props (decision 0005).
3. **No "Loading..." text.** A part that loads shows a skeleton in the shape of the final part, with no layout shift.
4. **Time text has no space.** An age or a length is `12s`, `18m`, `3m 40s`, `2d`.
5. **One rule for the owner label.** One pure function in `chat/client` gives it. Each screen reads it, so the thread panel, the phone rows and the rows of the shell never disagree.
6. **The stream is the truth.** A part changes when an event or a frame says so, not when the owner clicks. A click sends a command, and a pending part shows until the stream answers (protocol rule 3).
7. **One UI for now.** The desktop and the phone are the same web UI. The phone screens are layouts of the same parts at phone width (decisions [0008](../../decisions/0008-two-uis-on-one-core.md) and 0009).
8. **The look of round 12.** The Graphite look, conversation classic, plain. No turn map and no live dock.

## 5. Design

### 5.1 The parts

```text
┌ top bar: repo mark name / title ·· agent · state · card, panel toggles ─┐
├──────────────────────────────────────────────┬─────────────────────────┤
│ conversation                                  │ thread panel            │
│  ┌ you: the message ┐                         │  Pull requests (n)      │
│  ▸ Worked for 3m 40s                          │   one open card         │
│  The text of the turn, then the answer.       │   rows, merged folded   │
│                                               │  Changes  +n −n Open PR │
│  ┌ approval or question card ┐                │  Child threads (n)      │
│  ┌ Agent's plan · 3 of 7 ┐                    │                         │
│  composer: message · + · mode · model · send  │                         │
└──────────────────────────────────────────────┴─────────────────────────┘
```

The phone has two screens of its own (section 5.12): the home list and the thread screen. The thread screen holds the conversation and the composer. It has no thread panel.

A thread with child threads has two more views, "Tree" and "Timeline". Each takes the place of the conversation, the cards, the plan and the composer. The thread panel and the terminal drawer stay. The [thread family](../thread-family/spec.md) spec describes them (sections 5.2 to 5.6). The address holds the view (`?view=tree`, `?view=timeline`), so Back returns to the conversation, at the turn that the owner read. The composer keeps its draft.

### 5.2 The top bar

From left to right, as round 12 shows it:

- The repository mark, the short name of the repository, a slash, and the title of the thread. The short name is the one of the sidebar: the owner shows only when two projects share a name. A bar narrower than 48rem shows only the mark and the title. The mark shows the `repository` of the place of the thread, else the last part of its `folder` path: a thread that "Choose a folder" started has no repository (section 5.13). The mark image comes from the host API, so a Mac thread with no hub shows the two letters (desktop shell spec, section 5.24, row "The mark image of a repository on a runner"). This label rule sits in one function of the view model in `chat/client` (issue 01). The phone header, the rows of the phone home list and the repository menu of a new thread read it too. The title comes from `thread.start` and `thread.update`. The log of a thread that the app makes holds no title (section 2.1), so the view shows the title of the summary when the title of the log is empty, and the first line of the first `user.message` until the summary is there. The rule sits in one function of the view model in `chat/client` (issue 01). The top bar and the phone header read it. A row of the phone home list or of the shell has only a summary, which holds no message. The runner gives that summary its title (section 2.1), so the row and the top bar show the same words. A summary with no title shows "New thread".
- **The title that the agent writes** (`runner/thread/title.ts`). The first message shows until the first turn that succeeds ends. A turn that failed or was stopped asks for no title. A session command such as `/model haiku`, `/clear` or `/compact` (`isSessionCommand` in `chat/protocol/title.ts`) is no such message and starts no such turn: its text is the title only until another message comes. A command that starts work, such as `/review the login form`, is a message as each other. Then the runner asks the small model of the provider of the thread for a title of 3 to 6 words, one time for each thread. The model reads the first message (at most 4,000 characters) and the answer (at most 2,000).
  - The call is the one outside a thread (`Ask`, automations spec 5.13): no tool, no saved session, and a 15s limit. A delete of the thread ends it. Claude uses Haiku 5.5. Codex uses the newest model of its list whose name ends in `-luna`, and needs Codex CLI 0.179.0 or later. An ACP agent has no such call, so the runner takes the title of its first `session_info_update`.
  - The runner keeps the title in the store (`threads.written_title`), not in the log. So a title is no turn and no news: the thread keeps its place, its seen mark and its snooze.
  - The runner decides at the write. A thread that has a name by then keeps it, from the owner, from an agent or from an automation.
  - A failed, late or unusable answer keeps the first message, with one line in the log of the runner that holds no text of the thread. There is no second try, also after a restart. A thread from before this rule keeps its first message.
- The agent pill, for a thread that an agent started. It opens the page of the agent in Agents, a Workspace screen of the shell spec. No event or summary names the agent of a thread, so the pill waits on a gap (section 5.14). Until it closes, the pill does not show.
- The switch "Chat", "Tree" and "Timeline", for a thread with one child thread or more. The key `v` goes to the next view.
- The setup pill, only while the setup of a worktree runs ("Setting up") or after it failed ("Setup failed", in the attention color). The machine of the thread is a line of the details card (section 5.18), not a pill.
- The state pill: "Working 4m" with a spinner, "Approval" or "Question" in the attention color, else the last state word ("Done", "Stopped", "Failed", "Cut" for a cut turn that waits for the owner, section 5.9, or "Limit" while a usage limit that stopped the turn holds, section 5.8). Each place that says "Done" reads one rule (`restOf` in `chat/client/owner-label.ts`). Round 12 also shows "Ready to merge" and "Merged". Those two words need the data of a pull request, so they wait on the pull request gap (section 5.14).
- The toggle of the details card (section 5.18), then the toggle of the thread panel.

### 5.3 The conversation

Classic: one column, the newest turn at the bottom. A thread opens scrolled to its end. The scroll stays at the end while the owner is there, and stays put when the owner scrolled up. A send scrolls to the end again, so the new message shows, also after the owner scrolled up: a send from the composer, its Retry, and "Ask to fix" in the panel. When a reply grows, the view keeps the end in view in the same painted frame, as the run page does (live run stability spec, 4.2.1).

**A turn** has these parts, in order:

1. **The message of the owner**, in a bubble: its text, its attachments and its notes (the notes spec gives the shape of a note).
2. **The delivery line**, when another device sent the message (section 5.10).
3. **The steps.**
   - The fold is the first line of the work of a turn, from the send ([issue 36](issues/36-live-mark-from-the-send.md)). While the turn runs it says "Working 12s", with a shimmer on "Working" and the live work time. When the turn ends, the same line says "Worked for 3m 40s", so nothing moves. T3 Code does the same (its run fold row). Codex, Claude Code and T3 Code write "Worked for". The time is the work time of the turn, with no waits for the owner, as `work-time.ts` counts it. While an approval or a question card waits for the owner, the line says "Waiting for you" with no shimmer, and its time holds, as Codex CLI pauses its timer and Gemini CLI holds a still glyph and the time. When the owner answers, "Working", the shimmer and the count come back. Screen readers hear each change once ([issue 25](issues/25-work-line-shimmers-while-an-approval-waits.md)). It shows no step count. When the turn started child threads, the line adds "· 1 child thread". A click opens the steps in place. Before its first step the line says "Working" with the time from the send, and the first step takes the line in place. A turn of text alone loses the line at its first word, as the text takes its place, so it has no fold once it ends. The time of a turn counts from the message that started it, as Claude Code and Codex count from the send, not from the `run.start` of the agent, which comes up to about 3s later with Claude.
   - The text that the agent writes between calls stays in view under the fold, in the normal style. Only the calls and the thinking fold away. So no text jumps away when the turn ends. An open fold of an ended turn shows the calls and the texts in time order, with the messages that the owner sent into the turn between them. The answer stays under the fold. A fold that the owner opened while the turn ran keeps its order until it opens again, so nothing moves at the end.
   - A running turn shows one live step at the bottom: the verb with a shimmer and no icon, the argument ("Run `bun test split-timer`"), and the time of that step from its own start. The fold line has the time of the turn. It is the call that runs with its input, or "Thinking" while a thinking step streams. Claude Code runs the commands of one message in turn, so the row shows the one that began (`tool.start`), and its time leaves out the wait. With several that run at once, it shows the newest of those. An agent that sends no `tool.start` gets the newest call with its input. "Thinking" never shows from the send and never fills a gap (round 11 of the live row review). The fold line above gives the live mark from the send instead: "Working" with a shimmer and the time (issue 36). A thought under 300ms never shows "Thinking". A text takes the place of the row in one frame, at its first word, so text is never under a shimmer. A gap after a call or a thought, with no step that streams, keeps the step that ended in its slot, with no shimmer and no time, as Codex keeps a call that ran, so the next word, call or thought takes the slot with no move. Before, the slot stood empty for the whole gap (2.9s in a real Claude turn). A gap after a text, or before the first step, has no row. The row opens in 220ms at the first thought or call of the turn, as in the picked mock `m-think-real`, and when it comes back after a text or a card. In a thread that opens while a label is up, the row shows at once. When the turn ends with no text after its last call or thought, the row closes in 220ms. When the turn ends with a line (the cut line, a system line that comes with the end, the failed line), the line takes the place of the row in one frame. In the last turn, the line that ends the turn (the stop, limit, cut or failed line) has the 22px box of the row, so the turn does not move when the line takes the row's place: a one-row 16px line sits in the middle. A cut line comes with a limit line when a usage limit and then a runner restart end the turn, but never with a stop line, as a turn with a stop in its log gets no cut line: with a cut line and a limit line, neither line has the box, and the turn grows by the second line, 18px, or 24px when the cut line has Retry. At the reset time the limit line goes (section 5.3), and the end line that stays takes the 22px box: the turn gets 18px shorter, or 24px when the cut line has Retry or the other line is the stop line, and the transcript above it moves down by that much. A limit line alone gives its 22px box to the failed line, so that turn keeps its height. A system line from earlier in the turn does not change this, and the box is the same after you leave the thread and come back, as the turn knows from its log which line came with its end. A one-row line with Retry is 22px wherever it shows, as the button reaches 1px into the gap above and below it. Retry shows only in the last turn, so in an older turn the line keeps its 16px. Before, the turn moved 6px at the stop line, 2px at a line with Retry, and 6px at a stop, limit or cut line after a system line from earlier in the turn, and after you left the thread and came back, a stop or limit line had a 16px box. The turn still moves when the end line wraps to two rows (10px for the cut line with Retry at a 390px width). A system line from earlier in the turn moves up 30px into the place of the row when a stop, limit or failed line comes below it. The cut line shows above it, so it stays. When the next turn shows, the box of the old last turn goes back to 16px in the same frame. When the turn ends with no end line, a system line from earlier in the turn stays, and the row closes in 220ms. The slot and the close keep the time of the last live frame. With reduced motion, the row opens and closes at once.
   - The live step keeps the timing of the run page (live run stability spec, 4.1 and 4.3): a label or a gap shows once the row wanted to leave the shown state for 300ms, and a label then stays at least 600ms. So a gap under 300ms keeps the row. A call shows only with its input, as its verb and argument come from it. With the Claude driver the model writes the input after the call opens (444ms to 6.9s in a stored run). In that time the row stays as it was: the slot of the call before, "Thinking", or no row. So after a text, a call shows no live mark for 444ms to 6.9s. The 300ms of the call count from when the row saw it open, so a call shows as its input comes once it opened 300ms ago. A call that ends within 300ms of its open never shows. The one exception to the 600ms hold: a "Thinking" that stands for a call that waits for its input gives way to that call after 200ms, one eye fixation. A call that lasted its 300ms from its open but ended within those 200ms still shows when they are over, for 600ms, unless the turn ends or a text starts to stream first. So no call that lasts 300ms is lost when the turn does not end within 200ms after the call, and no text starts in that time. No label shows for less than 200ms. With the 600ms hold, a call whose input came 1.3s to 2.7s after its open and that ran 33ms to 354ms never showed. In a real turn of seven calls, a Read whose input came 392ms after its open and ended 97ms later was lost in 3 of 3 runs. A call that runs with its input keeps the row while a newer call writes its input. A thread that opens or reloads while the input streams starts with no word, and the 300ms count from then. The Codex driver sends a call with its input, and the Codex TUI draws a command only with its begin event, which carries the command. In a burst of short calls, the newest call shows after 300ms. A label that holds stays up to 600ms after the turn ends or a card shows. Until it goes, the fold says "Working", and the end lines wait. A label never holds under a text: the first word takes its place, as the reply empties the slot on the run page (that spec, 4.2). Before, the row held its label up to 600ms under a text, so the text grew above it and then the row left, and the turn moved by a line two times.
   - Text streams in with a word fade of 300ms from 40% opacity, and no caret. The start at 40% keeps the line readable when a text takes the place of the live step. The agent's blocks sit 8px apart, as T3 Code spaces its rows. A table holds back its rows until each row is whole, and holds its header until the divider row comes, so raw pipes never show.
   - A running turn that waits on a card (an approval or a question of the turn) shows no live step: the card shows the call. A label that already showed can stay up to 600ms after the card shows (the live step item above), and then the row closes in 220ms. It shows its fold and its last text, as round 12 and the question card mock draw it. That text is in the normal style, as it is no final answer. For an approval, the gated call stays a step of the fold, and the text before it shows. A text that says the question of the card again stays in the fold: a text that holds the question and at most 40 more characters. A question under 12 characters hides no text. A tool that runs in parallel while the card waits shows as a step of the fold, not as a live step.
   - The `AskUserQuestion` call of a question shows in no step row, live or in the fold: the card, then the answered question, stand for it.
4. **The answer.** The last text step of the turn, in the normal style, as the text before it. The fold above already sets the steps apart from it: the streaming survey found 0 of 10 products that set a final answer apart in style. The answer stays outside the fold.
5. **A card**, when the turn waits for the owner (section 5.4).

**System lines.** Some lines in the conversation are not turns:

- "You approved `pr.open`. It runs now." and "You denied this step." after the answer to a card. Once the step of the approved call ends, or the turn ends, the line is "You approved `pr.open`.". A deny does not end the turn: the Claude driver sends it with no `interrupt`, so the agent continues (section 2.1). The line, and the card of an answered question, stand where the answer came: after the text before it, and before the text that follows, live and after a reload.
- The line of a cut turn (section 5.9). A cut turn that waits for the owner has no button: the composer takes focus.
- "You stopped this turn." after a `turn.cancel` of the owner. On a runner thread, "Send now" also cuts the turn with a `run.cancel`, and the queue writes the `user.message` of the interrupt right after it, in the same write (section 2.1). A stop writes no such message: the entry after its `run.cancel` is another entry, or the `user.message` of the first queued message, which has a `queuedId`. So the line shows only when the entry right after the `run.cancel` is not a `user.message` with no `queuedId`. This rule has a race: a `message.send` that comes in while a stop waits for the driver to end the turn can write such a `user.message` right after the `run.cancel`. Then the stop reads as "Send now", and the line does not show. The owner label is the same in both cases: a turn with a `run.cancel` did not fail, and the next turn runs ("Agent working"). The gap of the cause of a `run.cancel` closes the race (section 5.14). Round 12 says "You stopped the fix of #214." when the turn was the fix of a pull request. That line needs the pull request of the fix, which waits on the pull request gap (section 5.14). Until it closes, the line is "You stopped this turn."
- "You hit the 5h limit. It resets 6:00 PM." when a limit stopped the turn. The line reads the last `rate_limit.sample` with the status `rejected` before the `result` of the turn. A turn with the status `success` has no such line (section 5.8). It names the window of the sample ("5h" for `five_hour`, "weekly" for a window whose name starts with `seven_day`, else the raw name) and gives the reset time from `resetsAt`, with its day when that is not today: "It resets tomorrow at 6:00 PM." or "It resets Mon 6:00 PM." The `window` of a sample can be null (`chat/protocol/events.ts`, `RateLimitSampleEvent`). Then the line names no window: "You hit a usage limit. It resets 6:00 PM." The owner settled this place on 2026-12-20 (question 7.1). The line shows only while the time now is before `resetsAt`. After the reset, "It resets" is false, so the turn reads as if no limit came and ends with its own line: the cut line, the stop line or the failed line. An open thread draws the change at the reset time. The thread does not need to mount again. A sample with no `resetsAt` keeps the line.
- The line of a failed turn, at the end of the turn: what failed, in the words of the runner. A turn failed by the rule of section 5.8 (`turnFailed`): its `result` has the status `error`, and it is no stop, no deny, no limit before its reset time and no cut turn. The text is the first line of the first entry of `errors` of the `result` (the runner writes "Steer d2 got no answer from Claude Code." or "The Claude Code process ended with no result.", and when Claude Code failed, its cause comes first, as "Claude Code returned an error result: Invalid proxy URL in HTTPS_PROXY: …"), else the first line of its `text` (Claude Code gives an API error such as "API Error: 529 Overloaded" there), else "The turn failed.". Only the first line shows, at most 280 characters, so no stack shows. The line has the destructive color. On the last turn, while no turn runs, it has "Retry", the action of the owner label (section 5.8). An older failed turn keeps its line with no button. A cut turn has its own line (section 5.9), and a refusal of the model proxy has its line below, so neither gets this line too. Claude Code prints the error of a failed request in its transcript, and ChatGPT shows an error with "Retry" at the end of the turn.
- "Context cleared · 5:02 AM", a thin line across the thread, for a `context.clear`: the agent does not know the messages above it. It stands where the clear took effect, under the `/clear` of the owner. A clear that failed writes no entry, so it has no line, and a log from before this entry has none. `/compact` has no such line.
- "The model proxy refused a request: <message>." for a `model.refusal`, because the turn then ends with no answer. Host only: only the model proxy of the host writes this event (`platform/model-proxy/proxy.ts`), and a runner thread has no model proxy. The line is built for the day the host runner moves to the protocol (decision 0014, item 4).
- A line that the runner wrote into the turn, such as "Codex takes no note with an answer.". Its words come from the driver. The log stores it as a tool step that failed, whose id says that the runner wrote it (`isRunnerLineId` in `chat/protocol/quiet-run.ts`). So the line stands at its place in the turn, as the line of an answered card does, and it is no step of the fold. An older log has the same ids, so its lines show too. A call of an agent never has such an id: the drivers change one that does (`runner/drivers/agent-calls.ts`), so a command that ran always shows its row.

Section 5.14 says how each other event of a turn shows, or why it does not.

**The message rail.** A column of dashes at the left of the conversation, as in T3 Code: one dash for each turn with a message of the owner. It shows from two messages, and not on a phone or a touch screen.

- The dashes of the turns in view are bright. In a long thread, neighbours share a dash.
- A hover shows a card with the message and the first lines of the answer. A click puts the message at the top of the view. Two arrows over and under the rail go to the message before and after.
- With focus on the rail, ↑, ↓, Home and End pick a message, Enter goes to it, and Esc closes the card.
- The view loads only the last turns (thread protocol spec). The turns before them have dashes too. A hover or a click on one loads the pages up to it, and the card shows a skeleton until then.
- No page of earlier turns loads while a smooth jump runs, because it would move the message away from the place that the browser scrolls to.
- A chat with less than 46px at the left of its text has no room for the rail. The rail then shows only while the pointer or the focus is on the left edge of the chat. The owner picked this on 2026-12-27.

### 5.4 Approval and question cards

A card shows at the end of the conversation while its turn waits. It answers in place: the owner does not open a dialog.

**The approval card** (round 12: "Wants to run `pr.open`"):

- The head: a shield mark and "Wants to run" with the tool name. A tool of an MCP server reads "Wants to use send (mail)", for each agent (a name with more than one `__` after the first shows as it is, as the server is not sure), and a request for more permissions "Wants more permissions" (`chat/protocol/ask-words.ts`). The push says the same.
- The body: the `question` and the `effect` of the `approval` event, its fields, and for a `pr.open` card the pull request and the size of the changes. Each part shows only when the event fills it. An approval of a Claude tool from the runner fills only the `question` and the `effect`, and its `effect` can be empty (section 2.1). The fields, the pull request and the size of the changes come from a `pr.open` card of the host. The tools for threads spec can bring them to the runner.
- The answers: with no `options`, "Approve" (primary) and "Deny". With `options`, one button for each option, in the order of the list. The first `allow_once` option is primary. No primary source backs this pick (section 2.2).
- A note field opens from the card. The note goes with the answer in `approval.answer`, and the runner keeps it in `approval.update`. The Claude driver gives the note of a deny to the agent as the message of the deny. It gives the note of an approve to no agent yet (section 2.1). The card offers the note for both answers, so the note of an approve reaches the agent when that gap closes (section 5.14).
- A click sends `approval.answer` with the id of the approval. The buttons show as pending until `approval.update` comes. Then the card becomes a system line.
- An `approval.update` in the state `cancelled` turns the card into the line "The turn ended before you answered."
- An `approval.update` in the state `not_used` turns the card into the line "You approved `pr.open`. The agent did not use it."

**The question card** (round 12, then the question card mocks: the card takes the place of the composer, tabs for many questions, and the answer under its question):

- The `question` event opens the card. It holds 1 to 4 questions, and each question holds 0 to 4 options with a label and a description, and `multiSelect`. The open card view model (`openCardOf`) reads it, so the owner label, the thread state and the card agree.
- The card takes the place of the composer while it is open. The composer keeps its draft and comes back with focus when the question closes. Claude Code does the same in the terminal.
- The head: an amber question mark, "Question" (or "3 questions"), the question, and "Esc to skip" on the right. A `multiSelect` question adds "Pick any."
- A question with no options shows only its text field below the question. Number keys have no shortcut. Enter sends a single answer or moves to the next tab.
- With options: one row for each option, with its number, its label and its description. A `multiSelect` question shows a checkbox in place of the number. The last row is "Something else…", a text field for an answer of the owner's own. The number keys pick a row, and the last number opens the text field. A pick clears the text, and a text clears the picks, because a reply on the wire holds labels or text.
- One question with one choice: a pick sends the answer. A `multiSelect` question sends with "Send answer" or Enter.
- More than one question: one tab for each question (its `header`) and a Review tab. A pick of one choice moves to the next tab. The left and right arrows move between the tabs. Back and Next move too, and Enter goes to the next tab. The Review tab lists each answer and sends them all with "Send answers", one reply for each question.
- Under the card: "Pick an option, or type your own answer." and a "Skip and write a message" button. Esc and the button send the skip. The composer comes back with focus, and the turn shows "You skipped the question: <question>" ("You skipped 3 questions." for many).
- A send is `question.answer` with the id of the question and `{answers}` or `"skip"`. The card shows as pending until `question.update` comes. A refusal (`question_closed`, `answer_invalid`) shows under the card, and the card stays open.
- An answered question leaves a card in its turn: a green tick, "You answered" (or "You answered 3 questions"), then each question with its answer. The answer of one pick also shows the description of the option after a corner arrow. A reply `{ skipped: true }` of one question shows "Skipped" in the muted color, with no tick. The card does not send one: it asks for an answer to each question, or a skip of all. An update in a state that this reader does not know closes the card with the line "The question closed."
- A `question.update` in the state `cancelled` turns the card into the line "The turn ended before you answered.", as an approval does.

The owner can also answer a question card from the phone home list and from the rows of the shell. The same command answers it. The card in the thread follows the stream, so it changes on every device.

### 5.5 The agent's plan

The agent's plan is the todo list that the agent keeps for itself. Round 12 keeps it in the thread and gives it no column of its own (Codex's view, section 6.1). The label "Agent's plan" is not in the code of the round 12 mock. It comes from the pick list of round 12, which says: "Keep the agent's todo list inside the thread, labelled 'Agent's plan'."

- The source is the last plan of the thread, from either tool of Claude: the last `TodoWrite` call (`tool.input` with its `todos`), or the task list of the `TaskCreate` and `TaskUpdate` calls, which newer Claude Code uses. The view model reuses `taskList` of `chat/client/outline.ts` for the task list. The drivers spec maps the plan of Codex to the same view.
- The plan is pinned above the composer as one folded line: "Agent's plan · 3 of 7", with the item that runs now. A click opens the list in place: each item with its state (done, running, waiting).
- The plan hides when the thread has no plan, and when each item is done and the turn ended.
- The steps of the turn still show each `TodoWrite`, `TaskCreate` and `TaskUpdate` call as a step in the fold.

The owner settled the place of the plan in the owner's answers of 2026-12-20 (question 7.5).

### 5.6 The composer

Round 12: a text field, then one row of controls under it.

- **The field.** The placeholder: "Message, or select text in an answer to add a note". Enter sends. Shift and Enter make a new line. No primary source backs "Enter sends" (section 2.2). The draft stays when the owner leaves the thread and comes back.
- **The slash menu.** A `/` at the start of the draft opens a menu of the `commands` of the `session` frame (thread protocol section 5.3). Each row shows `/name`, the hint, the description and the source. Typing filters by name: the names that start with the text come first. Up and Down move, Enter or Tab picks, and Escape closes. A pick puts `/name ` in the field and sends nothing. A thread with no list shows no menu. Issue 14.
- **The plus button.** It attaches a file or an image. It shows only when `can.attachments` is set, and it checks the kinds and the size limit there. The file goes up with `POST /v1/attachments`, and the draft holds its reference.
- **The mode pick** ("Ask" with a shield in round 12). It reads the option `permissionMode` of the `session` frame: the modes that the driver of the thread gives. The runner adds no mode of its own (runner rule 5). The runner gives a label for each choice, and the pick shows it. A mode can also have a `line` from its driver, which says what the mode does. The menu shows it under the name, and shows nothing there for a mode with no line. The same names are in a table in `chat/client`, beside the fixed provider list of section 5.13, for the new thread page, which has no thread yet: `default` is "Ask", as round 12 shows it. `acceptEdits` is "Accept edits", `plan` is "Plan", `auto` is "Auto" and `bypassPermissions` is "Bypass permissions", as the mode selector of Claude desktop names them ([Desktop](https://code.claude.com/docs/en/desktop)). `dontAsk` is "Don't ask": no source names it. A mode that the table does not know shows its raw string. A runner test keeps the labels of the runner and the table in step. A change sends `option.set` with `permissionMode`.
- **The model pick** ("Opus 5.5 · High" in round 12). It reads the option `model` of the `session` frame. The runner lists "Default" (`""`: no model, so Claude Code picks) and the models of the driver, each with a label (section 2.1). It gives no effort option (section 5.14). The pick also holds the models of the fixed Claude list of section 5.13, and a change sends `option.set` with `model`. The host takes a model of its list, `""` among them, or any model string that is not blank. The pick shows no effort ("Opus 5.5").
- **What each pick shows.** Each pick shows the `value` of its option in the latest `session` frame. That frame carries the mode and the model. `thread.update` has no effort, so the picks do not read it. The top bar reads `thread.update` only for the title.
- **The send button.** It sends `message.send` with a draft id that the app makes.

**While a turn runs**, the composer follows `can.send`:

- `whileBusy` is `queue`: the message goes to the queue. The queue list sits above the field, each message with a remove button (`queue.remove`).
- `whileBusy` is `steer`: the send button says "Steer", and the message goes into the live turn (`how: "steer"`). "Queue" beside it, or Cmd+Enter (Ctrl+Enter), sends `how: "auto"`, so the message waits for the next turn. A queued message of the owner has a "Steer" button (`queue.steer`). The message shows in the turn from the send. Until the agent reads it, it is faded with a clock beside it, after the last text of the turn. Then it stays where the agent read it.
- A queued message of the owner has a pencil too. It sends `queue.remove`, and the message comes to the field with its files and its notes, before the draft that stands there. Before the command goes, the page keeps the message and the command in the storage of the window. When no answer comes, the page sends the same command again until one does. When the page reloads or closes, the next composer of the thread does that. An open one in another tab waits until then, so the message never comes to a tab that did not ask for it. When the message started in the meantime, it stays in the thread. When the browser cannot keep the message, it stays in the queue, and a line says so.
- `whileBusy` is `none`: send is off while a turn runs. With `interrupt` true, only "Send now" shows.
- On a phone, "Queue" and "Send now" have a row of their own over the foot. The mode and the model keep their place and their names when the owner types, and no button that sends or stops comes under them.
- `interrupt` is true: a second action, "Send now", cuts the turn and sends (`how: "interrupt"`). On a runner thread, this writes `run.cancel` and then the `user.message` of the interrupt, which starts the next turn (section 2.1). The old turn keeps its fold, and no "You stopped this turn." line shows (section 5.3).
- The stop button replaces the send button while the field is empty. It sends `turn.cancel` with the id of the turn.

**When a control is off** (section 2.1):

- `can.send` is `false`: the field and the send button are disabled, at any state. The field shows the `reason` of the `session` frame when the frame sets one. The draft stays.
- `can.cancel` is `false`: the stop button hides.

The runner never sends `can.send: false`. It sends `can.cancel: false` only while no turn runs, when the stop button does not show. Another driver can send both.

A sent message shows in its final place from the send ([issue 37](issues/37-a-sent-message-shows-as-its-turn.md)). With no turn, or with "Send now", it is the last turn, with "Working 0s" and the stop button. While a turn runs, it is a row of the queue, and its controls wait. The stream then returns it (as a `user.message` with its draft id, or in the queue), and nothing moves. A message that the runner refused, or that the hub holds for a Mac that is away, shows over the composer. A command that the runner refused shows its reason under the message, with a retry. A retry sends a new command with a new id: the same id gets the same refusal again (protocol rule 6).

### 5.7 The thread panel

The right column. The toggle in the top bar shows or hides it. The owner's pick of each thread wins. With no pick, the panel stays closed until a turn ends with a file it changed or a pull request, then it opens once. It never opens while a turn runs, so the reply does not get narrower as it streams. A new thread opens with no panel, as T3 Code, Cursor and Zed open with no changes view, and as Claude.ai and ChatGPT open a side panel only for an artifact or a canvas. The app stores that a thread has such work, so the skeleton of a later visit opens the panel at once.

The panel is 300px wide at first. The owner drags its left edge, from 260px to 560px, and the chat keeps 400px. When the window or a wide sidebar leaves less room, the panel gets narrower, down to 300px. A drag to less than 65px from the side of the window closes the panel, as a drag closes the sidebar. The toggle opens it again at the width it had before the drag. A double-click sets 300px again, and the arrow keys move a focused edge by 16px. This device keeps one width for all threads.

From top to bottom:

**Pull requests (n).** Round 12 answers "what if there are many PRs in the thread" with a list:

- A head: "Pull requests" with the count, and at its end a short sum: "1 failing · 1 checking · 1 ready".
- One open card: the pull request that needs a step. The order that picks it: a failed check that waits on the owner, then a failed check that the agent fixes, then one that is ready to merge, then one whose checks run. The owner can open another one with a click.
- The open card: the mark, the number and the state ("e2e failed", "Checks run", "Ready"), a link to GitHub, the title, a bar with one cell for each check, a line that sums the checks ("e2e failed · 3 of 4 pass") which opens the list of checks with their times, then who owns it:
  - The agent fixes it: "The agent fixes it now. Try 2 of 3. You can leave it." and a "Stop the fix" button.
  - It waits on the owner: "It waits on you. The agent stopped after 3 tries." and an "Ask to fix #33" button. When no agent tried a fix, the text is "It waits on you. No agent fixes it.", as the round 12 mock writes it.
  - Its checks run: "Merge when green", which becomes "Merges when green" when set. The round 12 mock says "Merge when checks pass" on this card and "Merge when green" on a row. This spec uses one name for one action: the shorter one of the owner label (section 5.8).
  - It is ready: "Merge #421".
- The other open pull requests: one compact row each, with the mark, the number, the title and a short state ("Agent fixing", "Waits on you", "Checks run", "Ready").
- The merged pull requests fold into one row: "2 merged". A click opens them. A thread whose pull requests are all merged shows them open.
- A thread with no pull request shows one quiet card: "No pull request yet", with why ("The agent opens one when the work is done.", "Waits for your approval to open one."). A thread in no repository, such as a thread with no project, hides this card and the Changes section.

**Changes.** A head with the count of lines added and removed, and the Review entry, "Open PR" (section 5.11).

Under the head, the branch: its name, and a press copies it. Then one line, "2 commits ahead of main · in the checkout", or "in a worktree" for a linked git worktree. The count holds each commit since the branch left its base, pushed or not. On `main` itself the base shows as `origin/main`. A detached `HEAD` shows "No branch checked out" with nothing to copy, and a rebase that stops shows "Rebasing feat/x". A branch with no commit shows "No commits yet". With no base branch, or from a runner before the count, the line says only where the thread works. Until the first read, the name comes from the place of the thread. A folder with no git shows no branch. The details card shows the same name (section 5.18).

Then a "Branch / Uncommitted" switch. "Branch" is the default and shows each change since the branch left its base. "Uncommitted" shows each change against `HEAD`. With no base branch, the panel shows the uncommitted changes and hides the switch. Then one row for each changed file: the name, a "quoted name" mark for a name that is not valid UTF-8, starts with a quote or holds a control character (shown as git quotes it, as `git status` prints it; in a row with no room for the words, a 24px quote pill with the same name and popover, never a cut word; at that width the "new" or "deleted" mark of the row is a 24px plus or minus pill with the same word as its name, so the name keeps 40px while the row has room for it; under that, wide counts or "folder not readable" win, and the name gives way; the marks stay off the next part while the name box holds them: 30px plain, 42px with the dot, 60px with a "new" or "deleted" pill, 72px with both, and every row that the runner makes has that room in a 195px panel), a "new" or "deleted" mark, the folder, and its counts, with a side that is zero left out ("binary" in place of the counts for a binary file, "not counted" for a file whose lines the runner did not count, new or not, "folder not readable" for a file in a folder that the runner cannot search). In the branch view, a grey dot marks a file that is not committed. A row in a folder that the runner cannot search gets no dot: the runner cannot tell whether the file changed. One exception: a staged change (a staged removal, or a staged edit that `git add` put in the index) keeps the dot, as the next commit changes the file. In the shell, "Open in the editor" shows on hover for each row but a deleted file, a quoted name and a file in a folder that the runner cannot search. Those rows keep an empty slot of the same size, so the counts stay in place. A list shows at most 200 files, then "n more files". With no change: "No changes yet.", or "Each change is committed." in the uncommitted view when the branch view has changes. Before the first read of the place (protocol spec 5.3, `"reading"`), the section shows a skeleton of the switch and three rows, never the empty text. When a read fails (protocol spec 5.3, `changesError`), the section says so. A failed first read shows "Can’t read changes.", the reason that the runner gives, such as "A filter driver name in the git config is not UTF-8.", and "Tries again in 10s", in the room of the skeleton (118px), so nothing below moves. The reason shows at most three lines. A tap, a hover or Enter on it opens the full text in a popover, as the quoted-name pill does. A reconnect that clears the reason shows the skeleton again. A read that fails after a good one keeps the rows under one line, "Could not read the changes. The list may be old.", in 11px so it is one line of 28px in the panel and two tight lines of 28px in a 195px phone sheet. A tap, a hover or Enter on the line opens the reason in the same popover. The rows move down 28px once, when the error comes, and never again while it stays. The next successful read removes the line. When focus was on the reason or in its popover, it moves to the Changes section, not to the page body. A runner from before `changesError` sends no reason: after 15s in `"reading"`, "Couldn’t read changes yet." takes the place of the switch placeholder at the same height. The three rows stay in place until the first successful read.

The next git step of the thread, "Commit", "Push" or "Create PR", sits in the end slot of the Changes head. The [owner's git buttons spec](../owner-git/spec.md) holds its design.

**Child threads (n).** One row for each child thread: a state mark, the title, the model when it differs, and its age. A click opens the child thread. `GET /v1/threads` has no filter by parent. The panel reads the joined list of summaries that the desktop shell keeps (it reads each page, then follows `GET /v1/threads/events`), and takes the summaries whose `parent` is this thread.

**Details.** Only in the sheet of the phone, which has no details card (section 5.18). One row each:

- Runs on: "This Mac" or "Host", with the same data and the same fallback as the machine line of the details card (section 5.18).
- Model: the model, from the option `model` of the `session` frame. The effort waits on the gap of the effort option (section 5.14).
- Spent: the cost and the count of steps of the whole thread. A thread can span many turns and sessions, so the cost is the sum of `cost.queryCostUsd` over the thread. The `totalCostUsd` of a `result` is a running total of the session, so a sum of it counts a cost more than once (section 2.1). The panel reads it from the `spent` of the summary (thread protocol spec section 5.17), so a view that holds a tail shows the spend of the whole thread.
- Context: a bar and "412k / 1M". The bar turns to the warning color at 80% or more. The used count is the input, cache read and cache creation tokens of the last `step.usage` whose input or cache tokens are above 0, in the main thread of the turn (a `step.usage` whose `step.start` has no `parentToolUseId`). The mapper gives these tokens only to the first step of a model call (section 2.1), so the last step of a call can show 0, and a step of a subagent reads another context. Round 12 puts the context use here, and the weekly quota in the quota bar of the Workspace row of the shell (Codex's view, section 6.1).
- Started by: the agent, for a thread that an agent started. It waits on the same gap as the agent pill (section 5.2). Until it closes, the row does not show.

### 5.8 The owner label

The owner label says who owns the next step of a thread. Codex named "a failed check that the agent is already fixing, against a failed check that waits on the owner" as the most valuable split (section 6.1). Round 12 builds it in `nextOf`.

This section is the one source of the owner label: its cases, its texts and its actions. The rows of the desktop shell link to this table and import the same function (desktop shell spec, section 5.9 and its issue 04). The texts and the actions follow `nextOf` and `needFix` of the round 12 mock.

One pure function, `ownerOf(input)`, in `chat/client` (issue 04). Its input:

- the state of the session (`idle`, `running`, `waiting`, `ended` or `failed`)
- whether the thread has entries past the seen mark (protocol section 5.8): its last `seq` is larger than the seen mark
- its open card, from the open card view model of issue 04
- its last `result`, and whether the turn of that `result` has a `run.cancel`
- the last `rate_limit.sample` with the status `rejected` before the last `result`, in the turn of that `result`, when that `result` has no status `success`
- the last answer of the owner to a card in the turn of the last `result`, if one came
- its open pull requests, each with its checks, who fixes a failed check, and the try count

Each input but the state is optional. Its output: who (`you`, `agent`, `ci`, `ready` or `none`), the label, one line of text, and the actions.

**A failed turn and a cut turn.** The runner sets the state `failed` for a failed turn (section 2.1), with the rule `turnFailed` of `chat/protocol`. `ownerOf` uses the same rule on its input "the last `result`", for a source that sets no `failed` (an older runner):

- The turn failed when the session state is `failed`, or when no turn runs and the last `result` has the status `error` and is not a cut turn with the subtype `runner_restart_resume`, `_cancel`, `_approval`, `_limit` or `_setting`, and not a turn that a limit stopped before the reset time of the limit. A cut turn with `_no_session` counts as failed. Its line in the thread and its owner label both give Retry (section 5.9).
- A turn with a `run.cancel` entry did not fail: the owner stopped it, or "Send now" cut it. Match the `run.cancel` by the `turn` id of the `result`. A stop always ends with the status `error`: the Claude driver ends the turn with the subtype `driver_stopped` (`runner/drivers/claude/driver.ts`, `endResult`), or the mapper gives `error` to the result of an interrupted query (`chat/server/mapper.ts`).
- A turn whose last card answer was a deny did not fail: its `result` with the status `error` gives the case "Stopped".
- A cut turn waits when the last `result` is a cut turn with the subtype `runner_restart_approval`, `_limit` or `_setting`, no turn runs, and no merge after the cut landed the work. Such a merge did what the cut card asked. Then nothing waits for the owner, and the row reads "Landed" (`landedAfter` in `chat/protocol/landed.ts`). An open pull request, a push alone, or a merge from before the cut keeps the row: the card can ask about what comes next. A cut turn that waits never counts as failed, also in the state `failed`: it gives the case "A cut turn waits", which comes before the failed rows. So no path shows "The run failed" or Retry for it. The owner types to continue (section 5.9).
- Before its reset time, a turn that a limit stopped did not fail: the thread shows the limit line for it (section 5.3), and no turn runs. It gives the case "A limit stopped the turn, and its reset time has not passed", which comes before the failed rows. It gets no Retry, because a retry fails until the reset time. A `result` with the status `success` drops the sample: the turn used the last of a window and still finished its work, so no limit stopped it, and it reads "Done" in each place. The fold of a turn (`foldTurnEvent` in `chat/protocol/failed-turn.ts`) does this, and the summary, the thread and the owner label all read that fold. For each other status the case reads the sample. The mapper gives the status `error` to each `result` that is not a success with no `is_error` (`chat/server/mapper.ts`, `onResult`), so such a turn probably ends with `error`. No recording confirms that status. The case holds until the reset time (`resetsAt`). After it, the label is the one the turn gives with no limit: a cut turn with `_no_session`, or a `result` with the status `error` and no stop or deny, gives the failed rows with Retry, and a stop gives Done. The runner state stays `idle`, so `ownerOf` reads the failure from the last `result`. A limit with no reset time holds. The list wakes at the reset time, as at the end of a snooze, so the label and the "needs you" count change with no new entry. The state pill (section 5.2) and the status of the row follow the same rule: after the reset, they say "Failed" when the label gives the failed rows.

The first case that holds wins:

| Case | Session state | Who | Label | Text (round 12) | Actions |
|---|---|---|---|---|---|
| An approval card is open | `waiting` | you | Needs you | The `question` of the approval ("Approve the push and the pull request") | Open |
| A question card is open | `waiting` | you | Needs you | The short form of the question ("Answer: now, or tonight?") | One per choice |
| The session waits, with no open card | `waiting` | you | Needs you | "Waits for you" | Open |
| A cut turn waits | `idle`, or `failed` | you | Needs you | The line of the cut turn (section 5.9) | Open |
| A limit stopped the turn, and its reset time has not passed | `idle`, or `failed` | you | Needs you | The window and the reset time of the limit line (section 5.3): "5h limit · resets 6:00 PM", or "Weekly limit · resets Mon 6:00 PM" for another day. With no window: "Usage limit · resets 6:00 PM" | Open |
| The turn failed, it has entries past the seen mark, and a pull request has a failed check that no agent fixes | `failed`, or `idle` with a failed last `result` | you | Needs you | "The agent gave up on #33 after 3 tries". With no try: "test failed on #33" | Ask to fix #33, Open |
| The turn failed, and it has entries past the seen mark | `failed`, or `idle` with a failed last `result` | you | Needs you | "The run failed" | Retry |
| The turn failed, the owner saw it, and no pull request has a failed check that no agent fixes | `failed`, or `idle` with a failed last `result` | none | Failed | "The run failed" | Retry |
| A turn runs, and the agent fixes a failed check | `running` | agent | Agent fixing | "e2e on #214 · try 2 of 3" | Merge #216, when one is ready |
| A turn runs | `running` | agent | Agent working | "Nothing for you yet" | Merge #n, when one is ready |
| The last turn ended with the status `error` after the owner denied its card | `idle` | none | Stopped | "You denied `pr.open`" | — |
| A pull request has a failed check that no agent fixes | `idle`, or `failed` | you | Needs you | "test failed on #33" | Ask to fix #33 |
| A pull request is ready to merge | `idle` | ready | Ready for you | "Checks pass", or "3 PRs open" | Merge #421 |
| A pull request has checks that run | `idle` | ci | Waiting for CI | "e2e runs on #218 · 2m" | Merge when green |
| The work is merged or pushed, and nothing is left | `idle` or `ended` | none | Landed | "#12 merged", or "Pushed · 2 commits" | — |
| Else | `idle` or `ended` | none | Done | What is left: "Uncommitted: 2 files", "Stashed: 1 change", "Not pushed: 1 commit", "Plan only", "No changes" | — |

- The last two rows come from `finishOf` (`chat/client/finish.ts`), which reads `gitWork` of the summary. The board takes its Landed and Done columns from the same case. Work that nobody could read is never "Landed".
- "Landed" needs two things: the read of the repository passed, and nothing that is new since the turns of the thread began is left. The runner asks git which commits a branch, a tag or a work tree holds that no remote branch holds, and it looks at the stash, the other work trees and the submodules. A commit whose remote branch was deleted is safe only when the branch of a merged pull request holds it, or when GitHub lists it as a commit of that pull request (`runner/work/`).
- The work of a background shell or subagent is of the turn that started it. While one runs, the runner reads the folder again each 60s, so the board can be up to 60s old, and the first read after it ends covers all of it. While a dev server runs, each change in the folder counts for the thread that started it.
- A commit that was made on no branch counts as not pushed after a switch away, until a branch or a remote has it, or another commit with the same author time takes its place.
- A push by the app writes no remote ref. The runner keeps it with the commit, and it holds until a fetch moves that ref.
- On the board, a child folds into the card of its parent. A child that needs you, or that has something left, has a card of its own.
- What the runner does not see, so "Landed" can be wrong: an older folder that `mv` brings into the repository, a file that `git rm --cached` leaves on the disk, a clock that steps back, and an edit in an older work tree in which no git command ran. The work of another tool in the same repository during a turn counts for the thread, so "Done" can be wrong there.
- A failed turn that the owner saw, with a failed check that no agent fixes, skips the failed rows and gets the check row: "Needs you" and "Ask to fix #33". The state cell of the check row names `failed` for this case. A failed runner turn ends as `idle`, so the same row holds for it.
- A failed thread needs the owner until the owner sees it. When the seen mark reaches its last `seq`, the label becomes "Failed", with no attention color, and the thread leaves the "needs you" count. The action stays.
- "Stopped" comes after the two rows of a running turn. A deny does not end the turn (section 5.3): the agent can try another way and end with a clean `result`. So the case holds only when the `result` after the deny has the status `error`.
- A turn that the owner stopped is not a failed turn, so it continues to the next rows. With no pull request, it gives "Stopped", as a deny does, unless its work landed. The full list and the state pill of the thread say "Stopped" too, with no green check, and the row says "You stopped this turn.", as the thread does (section 5.3).
- The mock returns "Done" early for a thread that is done. In the mock, a thread that is done has no open pull request, so the "Else" row gives the same result. A thread whose turn ended with open pull requests continues to the pull request rows.
- "Ask to fix #33" sends `message.send` with the text "Fix the failed test check on #33." The text names the check and the pull request. It shows only for a failed check on a pull request.
- "Retry" is the action of a failed turn with no failed check. It sends `turn.retry`: the runner starts the last message of the owner again, and it takes the command when no turn runs (`runner/thread/host.ts`). It is the same action as the Retry of a cut turn (section 5.9). ChatGPT "Regenerate" and Cursor "Retry" do the same for a turn that failed (section 2.2). The round 12 mock sends "Fix the failed tests." there, because its state `failed` means that the tests failed. A failed turn here is any `result` with the status `error`, such as an API error or a crash of the driver, so that text would give the agent a task that does not match what happened.
- The phone home list and the rows of the shell show the actions of the table. The phone card adds "Open" (section 5.12).
- "Merge #421" and "Merge when green" act on GitHub, not on the thread. They need the pull request tools (section 5.14). "Merge when green" becomes "Merges when green" when it is set.
- "Stop the fix" sends `turn.cancel` for the turn of the fix.

**A row with no stream.** A row of the shell or of the phone home list has a summary of the thread, not its stream (section 5.14). It gives `ownerOf` only the state, the last `seq` of the summary and the seen mark. Then the function falls back to the table below. Two summary fields are gaps (section 5.14). When the summary carries the last `result` with the `run.cancel` of its turn, the row passes them on, and the rows of the table that need them hold. When the summary also carries the last answer of the owner to a card, `ownerOf` can give "Stopped" by the rule of the main table.

| Summary | Who | Label | Text | Actions |
|---|---|---|---|---|
| The state is `waiting` | you | Needs you | "Waits for you" | Open |
| The summary carries a last `result` of a cut turn that waits, no turn runs, and no merge after the cut landed the work | you | Needs you | The line of the cut turn (section 5.9) | Open |
| The turn failed, and the last `seq` is past the seen mark | you | Needs you | "The run failed" | Retry |
| The turn failed | none | Failed | "The run failed" | Retry |
| The state is `running` | agent | Agent working | "Nothing for you yet" | — |
| The work is merged or pushed, and nothing is left | none | Landed | "#12 merged", or "Pushed · 2 commits" | — |
| Else | none | Done | What is left, or "Changes not known" for a summary that does not say | — |

"The turn failed" is the rule of the main table: the state `failed`, or a failed last `result` in the summary. A cut turn that waits never counts as failed (the rule above), and its row comes first. So no row shows "The run failed" or Retry for a cut turn.

A row with no stream can show "Needs you", "Failed", "Agent working" and "Done". It cannot show "Agent fixing", the pull request cases or the answers of a card in place. It shows "Stopped" only when the summary carries both fields above. A summary holds no last `result` today. Until it does, a row with no stream shows a cut turn that waits as "Done", and leaves it out of "Needs you". The state `failed` does not close that gap: a cut turn that waits did not fail. A row that shows the text or the choices of a card reads the stream of that thread (section 5.12).

The color: the attention color for `you`, a spinner for `agent` and `ci`, a check mark for `ready`, none for `none`. Rule 5 holds: the rows of the shell read the same function.

**The "needs you" rule.** This is the one rule for this spec and for the desktop shell spec, which links here for it. A thread counts as "needs you" when `ownerOf` gives `you` and no snooze and no settle holds the thread. The [thread sections](../thread-sections/spec.md) spec says how each one ends and where it is kept (its section 4.4). The shared core holds the set (desktop shell issue 04). `ownerOf` does not read the snooze: a snoozed thread keeps its owner label in the thread and on its row. Each count of "needs you" uses this rule: the "Needs you" group of the phone home list (section 5.12), and each count of the desktop shell. The protocol summary has a "needs you" mark, but the protocol does not say when the mark is set (protocol section 5.8). Until it does, `ownerOf` derives the mark in `chat/client` and does not read it:

- The state is `waiting`.
- Or the state is `failed`, and the thread has entries past the seen mark.

With a stream, four more cases of the table give `you`: a cut turn that waits, a turn that a limit stopped, a failed last `result` with entries past the seen mark (from a source that sets no `failed`), and a failed check that no agent fixes. A row with no stream sees the cut turn only when the summary carries the last `result` with the `run.cancel` of its turn (a failed runner turn comes as the state `failed`), and the failed check only when the pull request gap closes (section 5.14). A row with no stream sees the limit case through the `limit` of the summary (thread protocol section 5.17), until its reset time. The rule of the protocol for its mark is a gap (section 5.14). When the protocol gives that rule, `ownerOf` reads the mark in place of the two lines above, and the count follows with no change to a screen.

### 5.9 A cut turn

A turn that a restart of the runner cut ends with a `result` whose terminal reason is `runner_restart`. The conversation shows one system line in its place, by the subtype. The subtype `runner_restart_cancel` shows no line:

| Subtype | Line | Action |
|---|---|---|
| `runner_restart_resume` | "The runner restarted. The agent continues from where it stopped." | None: the next turn already runs |
| `runner_restart_cancel` | No line | None |
| `runner_restart_approval` | "The runner restarted while this turn waited for you." | The composer takes focus |
| `runner_restart_limit` | "The runner restarted 3 times in this turn, so it waits for you." | The composer takes focus |
| `runner_restart_setting` | "The runner restarted. 'Resume a cut turn' is off." | The composer takes focus |
| `runner_restart_no_session` | "The runner restarted and could not continue this turn." | Retry |

- **The time of a cut turn ends when the runner stopped.** The runner writes the end of the turn at its next start, so the time of the `result` holds the time that the runner was off. After a normal stop, the `result` holds the time of that stop in `stoppedAt`, and the turn ends there (runner spec 5.5). After a crash it holds none, and the turn ends at its last work: its last entry before the restart, and an entry of a subagent counts. The `steer.drop`, the cancelled cards and the `result` that the restart writes do not. A command with no output writes no entry while it runs, so after a crash its time after its start is not known and does not count.
- **A cancel before the restart shows no cut line.** The runner gives `runner_restart_cancel` to a turn whose cancel came before the restart (runner spec section 5.5, the outcome `end`). That turn has a `run.cancel`. After a stop, the line "You stopped this turn." already shows (section 5.3). After a "Send now", the next turn already shows with its message, and the owner did not stop the old turn. So a second line would repeat the first, or say a wrong thing.
- **The owner types to continue.** A turn that waits for the owner has no button. The line shows, and the composer takes focus when the thread is open and the line is the last part of the conversation. The owner types a message, and the send button sends it with `message.send`, as any message. The app sends no text of its own. The owner settled this in the owner's answers of 2026-12-20 (question 7.2).
- **The queue goes first.** After a `wait`, the queued messages stay. A `message.send` of the owner starts the first queued message, and its own message goes to the end of the queue (runner spec section 5.5). So with a queue, the message of the owner runs after the queued messages. The line says so: "Your next message runs after the 2 queued messages."
- **Retry** sends `turn.retry`. With no saved session, the runner starts the last message of the owner again.
- A turn of the runner that the runner resumed starts with a `run.start` whose `resumed` is true. The fold of the old turn stays. The new turn shows below the line, with no message of the owner, because the runner writes no `user.message` for the note.
- A resumed turn starts with two `run.start` entries: the one that the runner writes, with `resumed` true, then the one of the driver (protocol section 5.2, runner spec section 5.5). Both `run.start` entries of a resumed turn have the new `turn` id, so the view model keeps them in one turn.
- In the thread and the panel, which read the stream, the "needs you" rule counts a cut turn that waits (section 5.8). The rows of the lists read no stream. Until the summary carries the last `result` with the `run.cancel` of its turn (section 5.14), they show the thread as "Done" and leave it out of "Needs you". The state `failed` is not the fix: a cut turn that waits did not fail, and it gets no Retry.
- The setting "Resume a cut turn" and its override for each repository are screens of the shell spec. This spec only names the setting in the line.
- The focus does not move when the owner types in another field, or when the owner scrolled up in the conversation (section 5.3).

### 5.10 The delivery line

Round 12 shows "From your phone · taken by the Mac 14:02" under a message that the phone sent to a thread of the Mac. The line follows the mailbox of the hub (protocol section 5.6):

| Where the command is | Line on the device that sent it |
|---|---|
| In `mailbox` as `waiting` | "Waiting for the Mac" with a clock mark, and "Take back" (`DELETE /v1/threads/:thread/mailbox/:command`) |
| In `mailbox` as `sent` | "Sent to the Mac", with no "Take back": the hub refuses to take back a command that it sent (`mailbox_sent`) |
| Left the mailbox, with no `DELETE` of this device: the runner accepted it | "Sent to the Mac" stays until `queued` or the conversation shows the command |
| In `queued`, or in the conversation as a `user.message` with its draft id | "Taken by the Mac" and the time: the `at` of the `user.message`, else the time the `session` frame first listed it in `queued` |
| In `mailbox` as `refused` | "The Mac refused it: <reason>", with "Remove". Remove sends the `DELETE` of the mailbox, which takes back a refused command too (`chat/protocol/mailbox.ts`) |
| The `DELETE` of this device succeeded | No line. The pending message leaves, and its text returns to the field |

An `accepted` command and a `taken_back` command leave the mailbox (`chat/protocol/mailbox.ts`), so the list never shows them. The device knows `taken_back` from the answer of its own `DELETE`. It knows `accepted` because the command left the mailbox with no `DELETE` of its own.

- The device that sent a command knows its id, so it can show the line. The device keeps the ids of the commands that it sent in local storage, so the line survives a reload.
- The other device cannot tell where a message came from yet. The protocol now gives `user.message` a `from` of kind `device` (hub copy issue 01), but the screen does not show it until hub copy issue 08. So the line "From your phone" on the Mac waits for that issue (section 5.14). Until then, the Mac shows no delivery line.
- "The Mac" is the name of the runner of the thread. Through the hub, the line reads it from `owner.name` of the `session` frame ("Waiting for Studio Mac"). A hub that gives no name, or a blank one, leaves "the Mac".
- On the device that sent the message, the device starts the line: "From your phone · Taken by Studio Mac 14:02". That device shows no "From" line over the message.

### 5.11 The Review entry

Round 11 notes that the review of changes should be a full screen. Round 12 gives it no UI. This spec places only its entry:

- An "Open PR" button in the head of the Changes section of the thread panel, with an external link mark. The tiller app of today links a pull request the same way: an external link mark, and the name "Open PR #n" (`web/src/api/view.ts`).
- It opens the pull request on GitHub, in a new tab. A thread with no pull request hides the button. A thread with more than one open pull request opens the pull request of the open card (section 5.7). The owner settled this in the owner's answers of 2026-12-20 (question 7.3, and the owner's note on the label).
- When the full-screen review exists, a click on a file row opens the review at that file. Until then, a click on the row opens nothing.
- In the shell, for a thread of this Mac, a file row has an "Open" button that shows on hover and on focus. It opens the file in the app used last of "Open in" (section 5.18), with no line: the Changes list sends no line numbers. A deleted file has no button. [Claude Code desktop](https://code.claude.com/docs/en/desktop#open-files-in-other-apps) opens a file of its diff in an installed editor the same way. A link in a message that names a file of the thread (`web/a.ts:12`, `a.ts#L12`) opens that file at that line the same way. A row or a link that names a folder opens nothing. A row or a link that names a `.code-workspace` file opens nothing in an editor (Finder still shows it). An editor opens those as a workspace.
- The review is in a spec of its own: [the review screen](../review-screen/spec.md).

### 5.12 The phone

The phone is the web UI at phone width (rule 7). This section holds the phone screens of the web app: the thread screen, the new thread screen, and the rules of the home list and of how the phone moves. They are input to the later spec of the phone app (decision 0014, item 1), which owns the shell of the phone app itself. The desktop shell spec points here for the phone. Round 12 settled three of the four phone points of the old page (section 6.1). The owner settled the fourth, the usage limit, on 2026-12-20 (question 7.1).

**How the phone moves.** A push stack with a back button. No tab bar. The home list has a bottom bar with two parts: "Workspace" on the left, with a live mark and the count of agents that run, and a compose button on the right. The count of agents waits on the gap of the agent of a thread (section 5.14). Until it closes, the count does not show. Workspace opens the Workspace screens of the shell spec. Compose opens the new thread screen. Each screen above the home list has a header with a back button.

**The home list.** One header row: "Threads", search, and more. Then the groups, in this order. Each thread is in one group only: the list checks the groups in this order, and the first group that holds the thread takes it.

1. **Needs you**, with a count. One card for each thread that counts as "needs you" (section 5.8). The card: its kind ("Approval", "Question", "Check failed", "Failed", "Cut", "Limit" or "Waits") with its mark, the agent (when the gap of the agent closes, section 5.14) and the repository label (section 5.2), the age, then the title or the question, then the actions in place: "Open" for an approval (its card in the thread shows the whole command), one button for each choice of a question, "Ask to fix #33" and "Open" for a failed check, "Retry" and "Open" for a failed run with no failed check, "Open" for a thread that waits with no open card. The kind and the choices need the open card, which a summary does not hold. So the home list reads the tail streams of the shared core of the desktop shell: `tail=0`, at most 5 thread streams for each source with the stream of the open thread counted, for the threads in the state `waiting` ([desktop shell spec](../desktop-shell/spec.md), section 5.10, and its issue 07). This spec does not copy that rule.
2. **The other active threads**, with no label. One row for each.
3. **Working**, **Snoozed** and **Settled**, each with a count. The [thread sections](../thread-sections/spec.md) spec gives the rule (section 4.3) and the order (section 4.10). "Settled" shows 10 rows, then "Show more".

A row: the place ("Mac" or "Host"), the repository mark and its label (section 5.2), the agent (when the gap of the agent closes), and the state at its end ("4m" with a spinner, "Failed", "Ready to merge" when the pull request gap closes). Then the title. Then, when the thread has a pull request or its owner is the agent, one line: the owner label, and the pull requests ("5 PRs · 2 merged · 1 failing", or "#421 Ready to merge", when the pull request gap closes).

The usage limit shows in Usage, a Workspace screen of the shell spec. It also shows as one line at the top of the home list from 80% of any window, and in the thread when a limit stops a turn. The line names that window ("5h" or "weekly"). The owner settled this on 2026-12-20 (question 7.1). The home line and Usage read the same source as the quota bar of the desktop shell: the plan limits of the runner, through the hub on a phone (thread protocol spec 5.30). The home line reads the week of the provider with the highest use. The line in the thread reads the limit sample of the thread itself (`rate_limit.sample`, section 5.3).

**The thread screen.** A header: back, the title and under it the repository label (section 5.2), the place and the live state, then a more menu. A thread with child threads has the switch of its views in a row under the header (section 5.2). Then the conversation, opened at its end. A finished turn folds its steps into "Worked for 3m 40s". A running turn shows its live step. Cards answer in place, as on the desktop. Then the composer: a one-line field, and under it one row with the plus button, the mode, the model and the send button. A tap on the mode or the model opens that one list in a sheet, and a pick closes the sheet. The effort shows beside the model in its sheet. A long name gives way, so the send button stays in the row. The plus button opens the file picker of the phone and does nothing else, so it shows only when `can.attachments` is set. The phone has no thread panel: the pull requests and the details are in the more menu, as a sheet.

**The new thread screen.** A header: back, "New thread", and under it where it runs. Then the repository chips: one chip for each folder of the menu of section 5.13, with the same labels. Then the composer, with the placeholder "What should the agent do?". Its row shows the agent before the mode and the model, and a tap opens that list in a sheet. The phone has no folder dialog. A thread that "Choose a folder" started on the Mac adds its folder to the list, so the phone can start a thread there next. When the runner lists no thread yet, the list holds no folder, and the chips give one line in their place: "No repository yet. Start the first thread on the Mac." Send is off.

The phone reads the threads of the Mac through the hub. Decision 0014 says: "Until the hub copy is built, a thread on the Mac shows only in the app on that Mac." The host runner moves to the protocol last (decision 0014, item 4). So the home list and the thread screen of the phone show no thread of the protocol until the hub copy exists. Until then, the build tests them on the fake source.

### 5.13 The new thread

Round 12 shows the new thread as a page in the main area: "New thread" in the top bar, a short prompt in the middle ("What should the agent do?"), and the composer, with three chips under the field: the repository, where it runs, and the branch. The field of the desktop page has the placeholder "Describe the task", as the round 12 mock writes it. The phone screen has no prompt in the middle, so its field takes "What should the agent do?" (section 5.12).

- **The top bar.** On the desktop page, it is the top bar of a thread (section 5.2): the repository mark, the short name, a slash, then "New thread". It follows the pick of the repository chip. With "No project" or no folder, it shows only "New thread". While the page loads, one bar stands there.
- **The repository chip.** A menu of the folders of the runner, with a search. The search puts the folder of the same name first, then a name that starts with the text, a name that holds it, and a match in the path alone, each with the newest first. Runner issue 12 adds the list of the runner (`GET /v1/repositories`), and issue 12 of this spec adds its folders to the menu. Until that issue lands, the menu lists each `folder` of the places of the threads that the runner already lists, once: each summary of `GET /v1/threads` holds the place of its thread. The menu keys its items by the folder, not by the repository, because a thread that "Choose a folder" started has a place with no repository. Each item takes the label of section 5.2: the `repository` of the place of the newest thread in that folder, else the last part of the folder path. The folder that the owner used last comes first: the folder of the thread with the newest last entry in the list. No primary source backs that order (section 2.2). A pick fills the `folder` of the place of `thread.create`, and its `repository` when the place of the newest thread in that folder has one. It sends no `branch`: each field of the place is optional (`threadPlaceSchema` in `chat/protocol/schema.ts`).
- **"Choose a folder".** The last item of the menu on the Mac. It opens the native folder dialog through the desktop shell, and the pick fills the `folder` of the place of `thread.create`. The app sends no `repository` and no `branch` for it. The new thread then adds its folder to the menu, labeled by the last part of the folder path. A runner with no thread yet lists no folder, so there the menu holds only this item, and the owner starts the first thread with it. A folder that the owner has not trusted gets the trust step (below). The preload call `chooseFolder()` of desktop shell issue 01 opens it. In tests, the page reads it through a port with a fake. On the phone, see section 5.12.
- **The place chip.** "This Mac" or "Host": the runner that will own the thread. The default comes from the repository ("New threads run on", a setting of the desktop shell), and else from the setting "Where a new thread runs" (desktop shell spec, section 5.14, its issue 10). The "Host" choice waits on the host runner, which moves to the protocol last (decision 0014, item 4). Until then, the chip shows "This Mac" only.
- **The branch chip.** It shows the branch of the checkout, or "New worktree from main". Its menu has "New worktree", "This checkout" and "Start from another branch…", which opens a list with a search. The data comes from thread protocol section 5.27. "New worktree" is preselected while another thread works in the checkout. The choice does not change after a pick of the owner, or while the menu is open. A pick holds for its folder and its machine, and the draft keeps it. Send puts `worktree` in `thread.create`. In a trusted folder, a send waits for the branch, for 10s at most. With no chip at the press, it takes the preselection of that answer. The field keeps the words, and Send shows its sending state. When the read fails or takes too long, no thread starts, the draft stays, and the next Send reads again. The line under the field says why, and what to do. After a failed read the chip shows, with "This checkout" when nothing else is known, until a read passes. A "This checkout" that the owner picks needs no read, so a folder whose branch never loads can still start a thread there. "Trust and start" reads the branch after the trust, with the same rule. A send does all its waits first: the trust, the upload of a file ("Send as a file", or a file whose last upload is older than 1 hour), the branch when no chip shows, and the setup step. Then it compares the words, the files and the picks (the machine, the folder, the branch, the model, the effort or the mode) with those of the press. When one changed, no thread starts, and the line under the field says "The message changed before it went. Send it again." A default that loads during the wait is no such change. The page does not compare the place, because its answer is always older than the start. `thread.create` says what the chip showed at the press, and the runner checks it just before the start (`expects`, thread protocol section 5.27). When the checkout is on another branch, or another thread works in a checkout that the owner did not pick, no thread starts. The line names the new place: "The place changed to …. Send it again to start there." The chip shows that place, the draft and the picks stay, and the next Send starts there. When the page showed no chip at the press, the runner checks nothing. After a send with no answer, the chip holds its place, because the thread can have started there. That is no pick of the owner, and a refusal ends it. For a machine that is off, the message waits with the place that shows. The runner checks the place when the message goes out. After a refusal, the page of the waiting thread shows the line with "Retry", which starts the thread at the new place, and shows the next reason when the runner refuses again, and "Remove", which gives the draft back. When the machine never said its branch and no pick is made, the "The message waits for …" line adds "It starts in the checkout." The page of the waiting thread says "in the checkout of …" or "in a new worktree of …". "Start from another branch…" sends the full name of the ref as `worktree.base`. The page shows no chip before the first answer, with no folder, for a folder with no git or no trust, and for a runner that does not know the path. The thread then starts in the checkout. A repository with no commit, or with no main checkout, has "New worktree" off with the reason. A new worktree takes the default model of the main checkout. The setup step shows for a new worktree only, because the script runs only there. On the phone, the chip has its own "Branch" heading under the repository chips.
- **The mode pick.** The same list of modes as in the composer of a thread. Its default is the mode that the repository sets: "Default mode for new threads", a setting of the desktop shell that the app stores for each repository (desktop shell spec, section 5.14). With no such setting, the pick shows the default mode of the provider.
- **The model pick.** The same list of models as in the composer. The provider of the thread is the provider of the picked model. The page has no effort pick: `thread.create` has no effort field. The thread starts at the default effort of the driver. The effort pick waits on the gap of the effort option (section 5.14).
- **The field** does what the field of a thread does (section 5.6): a pick, a drop or a paste adds files, `/` opens the slash menu, `@` lists threads and the files of the picked folder, a message over the entry limit offers "Send as a file", and a plan limit that is close shows under the box. The data comes from thread protocol section 5.27. A provider that takes no files has no plus button. Files that are in the draft when the owner picks such a provider turn Send off, with the reason under the box.
- **Send** sends `thread.create` with a thread id that the app makes, the runner, the place, the provider, the model, the mode and the first message. `thread.create` requires a mode, so the app always sends one by name: the mode of the pick, which is the default of the provider when the owner picked none. Then the app opens the new thread. It shows the message as the first turn until the stream of the thread returns it.
- **The title.** `thread.create` has no title, and the runner writes none to the log (section 2.1). The new thread shows the first line of its first message as its title, by the rule of section 5.2. Its row shows the same line, from the summary of the runner, until the agent writes a title after the first good turn (section 5.2).

**The lists before a thread exists.** The new thread page has no thread yet, so it has no `session` frame. Nothing on the wire lists the providers, the models, the modes or the default mode of a runner before a thread exists. `GET /v1/info` gives only the kind, the id, the name and the versions. Section 5.14 lists the gap. Until it closes, the page reads one fixed list in `chat/client`: the Claude provider, its models and its modes, with its default mode. The runner has the Claude driver only (runner spec section 5.3). The fake source uses the same list in the option `model` of its `session` frame. The model pick of the composer reads the same list for its models (section 5.6).

**The trust step.** Before the first thread in a folder that the owner has not trusted, the app shows a dialog:

- The title: "Trust this folder?"
- The body: the path of the folder, and one sentence: "The agent runs the hooks and the MCP servers of this repository on its first turn. Its settings can also give the agent more access, or let it run commands with no question. Only trust a folder whose code you know." When the repository has a setup script (runner issue 30), the body also lists its steps, and "Trust and start" approves them.
- The buttons: "Trust and start" (primary) and "Cancel".
- Trust is kept for each folder, on the Mac of the runner. A folder inside a trusted folder is trusted.
- "Cancel" keeps the draft and closes the dialog.
- A thread from the phone can start only in a folder that is trusted. The phone lists the other folders with the line "Trust it on the Mac first". The owner settled this on 2026-12-20 (question 7.4).
- A repository whose setup script changed after the owner approved it gets the dialog "Run this setup script?" before its next thread in a new worktree on the Mac. The body lists the steps. The buttons: "Approve and start" (primary), "Start without it" and "Cancel". The phone starts such a thread with no setup, and shows the line "Approve the setup script on the Mac first" on that repository.

The runner keeps the trust mark and enforces it (runner spec section 5.11). Its paths are on the socket of the Mac only. Section 5.14 lists the gap through the hub.

### 5.14 The map to the wire

Each part of a screen, with what fills it. "On the wire" means an event, a frame or a command of the protocol or the runner spec. A gap is data that the wire does not carry.

| Part | What fills it | State |
|---|---|---|
| Repository, branch, folder | `thread.start` | On the wire |
| Title | `thread.start`, `thread.update` (`title`), the `title` of a summary | On the wire. `thread.create` has no title field, so the log of a thread made in the app holds none. The runner gives the summary the title that the agent wrote after the first good turn, else the first line of the first `user.message`, and the top bar shows the same words (section 5.2) |
| Machine line, from the own runner | `thread.start` (`runner`) equal to the `id` of `GET /v1/info` gives "This Mac". The `kind` of `GET /v1/info` is `runner` or `hub`, so it does not tell a Mac from the Host | On the wire |
| The agent pill, Started by, the agent on a phone card and on a row, the count of agents that run | — | Gap: `thread.start` and the summary name no agent. Until it closes, each of the five parts does not show |
| Machine line, through the hub | `thread.start` (`runner`). `GET /v1/info` names the hub. `owner.name` gives the name of the runner | Gap: the kind of the runner of a thread, read through the hub. Until it closes: "Mac" |
| "Studio Mac" in the delivery line, through the hub | `owner.name` of the `session` frame | On the wire. "the Mac" when the hub gives no name |
| "worktree" in the machine line | `place.worktree`, or `linked` of the changes | On the wire. No event names a sandbox |
| State pill and its time | `session` frame (`state`), `clock` frame, the `at` of the first entry of the turn | On the wire, except "Ready to merge" and "Merged", which wait on the pull request gap |
| The message of the owner | `user.message` (text, attachments, `draftId`, `command`) | On the wire. Its notes wait on the notes spec |
| The fold, its time and its count | `step.start`, `step.end`, the waits of approvals, the `at` of the entries | On the wire |
| "· 1 child thread" in the fold | The tool call of the turn that started the child | Gap: the tools for threads spec |
| The live step | The open `step.start`, `tool.input`, `tool.start`, the text, thinking, `command` and `tool` deltas, `tool.output`, `snapshot` | On the wire. The row of a command with live output opens its last lines. It stays open with the final output until the owner closes it or the turn ends. The fold then holds the output, and the reply keeps its place. The space that stays under the reply goes as the owner scrolls up. A command whose agent sends no live output has a row that does not open |
| The answer | `step.end` text of the last text step, else `result.text` | On the wire |
| The approval card | `approval`, `approval.update` (`approved`, `denied`, `not_used`, `cancelled`), the command `approval.answer` | On the wire. A runner approval of a Claude tool fills only the question and the effect |
| The note of an answer | `approval.answer` (`note`), `approval.update` (`note`) | On the wire. The Claude driver gives the note of a deny to the agent. Gap: it gives the note of an approve to no agent (section 5.4) |
| "You stopped this turn." | `run.cancel`, when the entry right after it is not a `user.message` with no `queuedId` (section 5.3), then the `result` of the turn | On the wire. On a runner thread, a `run.cancel` with such a `user.message` right after it is "Send now", not a stop. "You stopped the fix of #214." waits on the pull request gap. The race of a stop and a queued send is a gap (the row of the cause of a `run.cancel`) |
| The cause of a `run.cancel` | — | Gap until protocol issue 13 lands (protocol section 5.19, the field `cause`): `run.cancel` names no cause (a stop or a "Send now"). Until it closes, the rule of section 5.3 reads the entry after it. A `message.send` that comes in while a stop waits for the driver can write a `user.message` with no `queuedId` right after the `run.cancel` (`runner/thread/host.ts`, `serial`, and `runner/queue/queue.ts`, `start`). Then the stop shows as "Send now": "You stopped this turn." does not show. The owner label is the same for both |
| The limit line in the thread | The last `rate_limit.sample` with the status `rejected` (`window`, `resetsAt`), and the `result` of the turn | On the wire |
| Other limit samples | `rate_limit.sample` with another status | Not shown in the thread. The home line and Usage read the plan limits of the runner |
| The refusal line | `model.refusal` (`message`) | Host only: only the model proxy of the host writes it (`platform/model-proxy/proxy.ts`), and a runner thread has no model proxy. It shows when the host runner moves to the protocol (decision 0014, item 4). The turn ends with no answer, so the line says why |
| The result of a tool | `tool.result` | In the fold: it shows under its call when the owner opens the steps, as the run page does today |
| The cost of a query | `cost` (`queryCostUsd`) | Only through Spent. The cost of each step is an estimate, so no step shows it |
| The second `run.start` of a resumed turn | `run.start` with `resumed` true, then the `run.start` of the driver | Not shown. The turn stays one turn (section 5.9) |
| A request for an approval of the old stream | `approval.request` | Not shown: the `approval` event fills the card |
| The host events of a sandbox run: `check`, `model.spend`, `sandbox`, `sandbox.network`, `sandbox.profile`, and the fault of the session store, `mirror_error` | — | Not shown: the host writes them for a host run, and a runner thread has none. They show when the host runner moves to the protocol (decision 0014, item 4) |
| An image that the agent showed | `chat.show` | On the wire. After the last text in view before its call, outside the fold, as an image with its caption ([images in replies](../reply-media/spec.md), section 3.2) |
| A steer | `steer` | On the wire. On the host, it shows in the queue list above the field, as the run page does today, until `steer.read`. The runner writes `steer` for a `message.send` with `how: "steer"` and for a `queue.steer` (`runner/queue/queue.ts`). On a runner thread, it shows as a faded message of the owner at the end of the turn (section 5.6) |
| The model read a steer | `steer.read` | On the wire. On a runner thread, the message is no longer faded, and stays at this place. On the host, the steer leaves the queue list and shows as a message of the owner in the turn, at its place |
| The owner took a steer back | `steer.remove` | Host only. On the host, the steer leaves the queue list |
| The turn ended before the model read a steer | `steer.drop` | On the wire. On a runner thread, the message leaves the turn and goes first in the queue, so it comes again as the `user.message` of a later turn. On the host, the steer leaves the queue list. A `note` with its id shows it again, when one comes |
| Send now | On the host: `steer.now`. On a runner thread: `run.cancel`, then the `user.message` of the interrupt, which starts the next turn (`runner/queue/queue.ts`, `cut`) | On the wire. On the host, the steer shows as a message of the owner at the place of the cut. On a runner thread, the old turn keeps its fold, and the new turn starts with the message. Neither has a line of its own, and neither shows "You stopped this turn." (section 5.3) |
| A note for the next answer | `note` | Host only. On the host, it shows in the queue list with the kind "note", as `composer-queue.tsx` does today, until the next turn takes it |
| Background agents | `background.agents` | Not shown: round 12 has no part for it. The tools for threads spec can add one |
| The question card | `question`, `question.update` (`answered`, `skipped`, `cancelled`), the command `question.answer` | On the wire. The Claude driver fills it from `AskUserQuestion` (the drivers spec) |
| The agent's plan | `tool.input` of `TodoWrite`, or of `TaskCreate` and `TaskUpdate` (`taskList`) | On the wire for Claude. Codex waits on the drivers spec |
| Send, steer, send now, stop | `message.send` with `how`, `turn.cancel`, `can.send` | On the wire |
| The queue | `queued` of the `session` frame, `queue.remove`, `queue.steer` | On the wire |
| Attachments | `can.attachments`, `POST /v1/attachments` | On the wire |
| The mode pick | The option `permissionMode` of the `session` frame (its `value` and choices), `option.set` with `permissionMode` | On the wire |
| The names of the modes | The label of each choice of the option `permissionMode` | On the wire. The table of names in `chat/client` (section 5.6) stays for the new thread page |
| The model pick, its value | The option `model` of the `session` frame (its `value`), `option.set` with `model` | On the wire |
| The list of models of a thread | The option `model` of the runner, with a label for each model | The fixed Claude list of section 5.13 stays for the new thread page, which has no thread yet. A runner test keeps the two lists in step |
| The cut turn line | `result` (`terminalReason`, `subtype`) | On the wire |
| The focus on the composer after a cut turn that waits, and retry | The `result` of the cut turn, `turn.retry`. The message of the owner is a plain `message.send` | On the wire |
| The failed turn line, and retry | `result` (`status`, `subtype`, `errors`, `text`), the `run.cancel`, the card answers and the limit sample of its turn, `turn.retry` | On the wire |
| The delivery line on the sender | `mailbox` of the state, `user.message` (`draftId`, `command`), the mailbox `DELETE` path | On the wire. The hub copy builds it |
| "From your phone" on the other device | — | Gap: the protocol names the device (hub copy issue 01); the screen shows it in hub copy issue 08 |
| A held command that is no message: `turn.cancel`, `queue.remove`, `option.set`, `approval.answer` | `mailbox` of the state, the `waiting` answer of the hub | Gap in the app: the hub keeps the command and answers `waiting`, but no screen shows it. The control acts as if the command went, and the effect comes when the Mac wakes. Until a later issue gives these commands a line, only a `message.send` and a `turn.retry` show that they wait |
| Pull requests, their checks, who fixes a check, the try count | — | Gap: the pull request tools of the tools for threads spec. |
| Merge, merge when green, ask to fix, retry | `message.send` for "Ask to fix", `turn.retry` for "Retry". Merge acts on GitHub | Gap for the two merges: the tools for threads spec |
| Changes: files and counts | `changes` of the `session` frame (protocol spec 5.3), read from git | On the wire. No "last turn" view |
| The Review entry ("Open PR") | The pull request link | Gap: as the pull requests |
| Commits to push | — | Gap: as the changes |
| Child threads | The summaries of the joined list of the desktop shell, with `parent` | On the wire. `GET /v1/threads` has no filter by parent |
| Model | `thread.start`, `thread.update` (`model`), the option `model` of the `session` frame | On the wire |
| Effort | — | Gap: the runner gives no effort option, and `thread.update` has no effort. Until it closes, no part shows the effort |
| Branch | `thread.start` (the branch of the place) | On the wire. No field holds a ticket, so the details card shows the branch only |
| Spent | The sum of `cost.queryCostUsd` over the thread, the count of steps | On the wire. The cost of a subscription turn waits on the drivers spec |
| Context used | The last `step.usage` with input or cache tokens above 0 and whose `step.start` has no `parentToolUseId` | On the wire |
| Context window | — | Gap: the drivers spec owns the list of models and their limits. Until it closes: one constant for each model in `chat/client` |
| The owner label | The open card, the `session` state, the seen mark, the last `seq`, the last `result` and the `run.cancel` of its turn, the last `rate_limit.sample` with the status `rejected` in that turn, the last card answer, and the pull requests | On the wire, except the pull request cases. For a source that sets no `failed`, `ownerOf` derives it from the last `result` (section 5.8). A row with only a summary uses the fallback of section 5.8 |
| The last `result` of a thread, with the `run.cancel` of its turn, in the summary | — | Gap: a summary holds no last `result`. A row with no stream needs it to show a cut turn that waits (section 5.8). Until it closes, the row shows it as "Done". The desktop shell spec lists the same gap (its section 5.24). Protocol section 5.17 and its issue 10 close it |
| The last answer of the owner to a card, in the summary | — | Gap: a row with no stream needs it, with the last `result`, to show "Stopped". Until it closes, the row gives the next case that holds. The desktop shell spec carries it in its gap row of the last `result` (its section 5.24), so one summary gap gives both. Protocol section 5.17 and its issue 10 close it |
| The "needs you" count | `ownerOf` gives `you`: the state `waiting`, or the state `failed` with entries past the seen mark. A snoozed thread does not count (section 5.8) | Gap: the runner does not set the "needs you" mark of a summary by this rule yet. Protocol section 5.18 gives the rule, and protocol issue 11 builds it. Until it lands, `ownerOf` derives it |
| Seen and unseen | `PUT /v1/threads/:thread/seen` | The desktop shell spec owns the write (its issue 04). Protocol section 5.16, issue 09 |
| The home list groups | `GET /v1/threads`, `GET /v1/threads/events` (state, last `seq`, last entry time), the seen mark | On the wire. No schema of a summary exists yet |
| An answer in place on the home list | The open card of the thread, from the tail streams of the shared core of the desktop shell (`tail=0`, at most 5 thread streams for each source with the stream of the open thread counted, for the threads in the state `waiting`, its section 5.10) | On the wire with the whole log. The tail read is protocol issue 07 (section 5.13). A summary holds no card |
| The usage limit in Usage and on the home list | The plan limits of the runner: `GET /v1/limits`, or `GET /v1/runners` of the hub (protocol section 5.30) | On the wire |
| The repository list of a new thread | The place of each summary of `GET /v1/threads` (the repository and the folder) | `GET /v1/repositories` after runner issue 12. Issue 12 of this spec reads it. Until then: each folder of the threads that the runner already lists, labeled by its repository or else by the last part of its path, and "Choose a folder" on the Mac (section 5.13) |
| "Choose a folder" | The native folder dialog, through a bridge call of the desktop shell | Not the wire: the preload call `chooseFolder()` of desktop shell issue 01. The pick fills the `folder` of `thread.create` |
| The providers, models, efforts, modes and default mode of a runner before a thread exists | — | Gap: `GET /v1/info` gives none of them. Until it closes: one fixed list of the Claude provider in `chat/client` |
| The effort of a new thread | — | Gap: `thread.create` has no effort field. The thread starts at the default effort |
| "No mode": a new thread in the default mode of the driver, with no mode named | — | Gap: `thread.create` requires a mode. It can become optional under protocol rule 7. Until then, the app names the default mode |
| The default mode of a repository | A setting of the desktop shell | The desktop shell spec owns the setting (its section 5.14 and issue 10). The app stores it for each repository, in the settings of the shared core |
| `thread.create` | The command | On the wire |
| The trust step | `GET`, `POST` and `PATCH /v1/repositories` on the socket, and the refusal `folder_untrusted` (runner spec section 5.11) | On the socket after runner issue 12. Issue 12 of this spec moves the marks of the dialog from the app to the runner. Gap through the hub: the hub copy spec carries the list |

The gaps, by the spec that can close them:

| Gap | Spec that can close it |
|---|---|
| Pull requests, checks, who fixes, merge | The tools for threads spec |
| The changes of a worktree, commits to push | The tools for threads spec, or the runner |
| The child thread of a turn | The tools for threads spec |
| The context window, the cost of a subscription turn | The drivers spec |
| The effort option of a thread | The drivers spec, or the runner spec |
| The last `result` of a thread, with the `run.cancel` of its turn, in the summary, and the last answer of the owner to a card | The protocol spec: section 5.17 and its issue 10, optional fields of the summary (rule 7) |
| The agent that started a thread, and the count of agents that run | The tools for threads spec, or the protocol spec as an optional field (rule 7) |
| The providers, models, efforts and modes of a runner before a thread exists, and an effort in `thread.create` | The drivers spec, or the runner spec |
| A `thread.create` with no mode | The protocol spec: section 5.20 and its issue 13 |
| The cause of a `run.cancel` (a stop or a "Send now") | The protocol spec: section 5.19 and its issue 13 |
| The device of a message | The protocol spec, as an optional field (rule 7) |
| The name and kind of the runner of a thread, read through the hub | The protocol spec, as an optional field of the owner (rule 7) |
| The isolation of a place ("worktree", "sandbox") | The runner spec, or the protocol spec |
| The repository list, the trust mark | The runner spec |
| The note of an approve, given to the agent | The drivers spec (the options work, as the comment over `permission()` in `runner/drivers/claude/driver.ts` says) |
| The notes of a message | The notes spec |
| The tail read, the seen mark | The protocol spec: issue 07 (sections 5.13 and 5.14) for the tail read, and issue 09 (section 5.16) for the seen mark |
| When the "needs you" mark of a summary is set | Protocol section 5.18 and its issue 11. Until it lands, the rule of section 5.8 here |

Each gap is additive under protocol rule 7. Each issue file builds its part on a view model in `chat/client`, so a gap that closes later fills the part with no change to the screen.

### 5.15 The older UI specs

- **[The app shape](../app-shape/spec.md).** Its two-view sidebar and the swap row belong to the shell spec, which says what it keeps. This spec replaces its open question 6.1 (what the new thread page shows) and its rule 5 (the composer of the new thread page waits for a review): section 5.13 is that design. What the app opens on stays with the shell spec.
- **[The Needs you sidebar](../needs-you-sidebar/spec.md).** Its rows, groups and menus belong to the shell spec. Its state words (Answer, Offer, Failed, New host) are for host runs. Where a screen of a thread shows who owns the next step, the owner label of section 5.8 replaces them.
- **The run page of today.** A host run keeps the run page until the host runner moves to the thread protocol (decision 0014, item 4). These screens show the threads of the thread protocol. The parts are the same registry parts, so a host thread moves to these screens with its runner.

### 5.16 The terminal drawer

- A thread of this Mac gets a terminal drawer under the composer, toggled with ⌃` and View > Terminal, as VS Code, Cursor and Claude Code desktop do. Not in the browser, and not on a hub thread.
- The drawer has tabs (at most 4), a + button and a hide button. It draws with @xterm/xterm 6.0.0 and @xterm/addon-fit 0.11.0, in the app's tokens for light and dark, loaded with the drawer.
- Hide keeps the shells. A tab's X ends its shell. A shell that exits with code 0 closes its tab, as in Windows Terminal. A shell that fails shows its exit code and Restart.
- When the output stream of a shell breaks, the drawer reads again after 1s, then doubles the wait up to 5s, with a jitter that takes up to a fifth off. A read that fails (a throw, a refused answer, or an end with no frame) gets this wait. A read that ends after its output, as the runner ends the read of a reader that fell 1 MiB behind, reads again at once with no line. After a failed read, the header row of the drawer says "The runner is not reachable. Trying again in 4s." with a live count and Try now, as VS Code says "Attempting to reconnect in N seconds..." with "Reconnect Now". A header narrower than 912px says "Not reachable · 4s": 912px is the room for the whole sentence beside 4 tabs with their names. When the room runs out, the words go first, and the icon, the count and Try now stay. Then the tabs shrink, and a tab too narrow for its whole name shows only its number ("1" to "4"), as Chrome shrinks a tab to its icon. A tab that shows its number hides its X, but the shown tab keeps it, as Chrome does with narrow tabs. Its accessible name keeps "Terminal 1", and a tooltip gives the name while the tab shows its number. When even the numbers do not fit (125% zoom in the narrowest window), the other tabs shrink to nothing, and the shown tab keeps its number. No tab covers +, the line or hide. At 428px (the narrowest window) with 1 tab, the line says "Not reachable · 4s" and the tab says "Terminal 1". With 4 tabs, the line says only "4s", and the tabs say "1" to "4". The count, Try now and hide stay in the drawer. Because the words give way first, a longer sentence takes room from the tabs. So the tabs could switch between names and numbers more than once as the window widens. The short words up to 912px stop this: with the line, 4 tabs switch from numbers to names once (at a 1180px window), and the whole sentence shows from 1460px. The title of the line holds the whole sentence. One status region of the drawer says when the runner goes. It says that the runner is reachable again only when the shown tab gets its first frame after a failed read. A change of the shown tab clears it. The line goes when a read gets its first frame. It sits in the header row, not under the screen, so the terminal text does not move ([issue 26](issues/26-terminal-retry-has-no-backoff.md)).
- The runner side is [runner spec](../runner/spec.md) section 5.17. [Issue 17](issues/17-terminal-drawer.md) builds it in two parts: the runner side first, then the drawer after the open-in-editor build lands.

### 5.17 Files in the @ list

Built in [issue 18](issues/18-file-mentions.md). The picks are in decision 0019.

- The `@` list shows the files and folders of the thread's folder before the thread rows, in the one list. Each row has a file or folder icon, the name in full colour, and its folder dimmed. The list gets the width of the slash menu when it holds a file row.
- The rows come from the runner: `GET /v1/threads/:thread/files?q=` (thread protocol section 5.25). The composer asks 80ms after the last key press. The last rows stay while the next ask runs. A failed ask, or a source with no such path, gives no file rows, and the list shows only threads.
- A pick puts `@`, the path and a space in the text, as Claude Code does. A folder ends with `/`. A path with a space goes in quotes. It is text, not a chip, so the message and the wire do not change.
- A thread with no place folder shows no file rows. The list leaves out the files that git ignores, such as `.env`.
- The phone gets the rows through the hub in a later change. Until then, the phone list shows only threads.

### 5.18 The details card

A card that floats over the top right corner of the conversation. It answers the questions of the owner that the conversation does not: which branch, does the pull request pass, where does it run, who waits, how much is left. T3 Code has a card in this place too. This one has no row titles, and the owner sets its lines.

**The parts.** Four parts with a hairline between them, then a last line. A part with nothing to say does not show. There is no heading at rest.

| Part | Lines at first | Lines to add |
| --- | --- | --- |
| Work | The branch, with the lines added and removed. The pull request, with the word of its state and a bar of its checks | |
| Runs on | The machine, with "worktree" and "Open in". Each dev server | The folder |
| Child threads | The children that wait for the owner, then the ones that failed | (a form shows each child) |
| Usage | The context and at most two limits of the provider, each with a bar | The model |
| Last line | The cost and the steps of the thread, then the button "Customize the card" | |

- **Branch.** The name from the changes of the thread, as in the thread panel (section 5.7). A press copies it. A press on the counts opens the review.
- **Pull request.** The open card of the thread panel, else the last one. `+4` counts the others. A press opens it on GitHub.
- **Machine.** "This Mac" when the `runner` of `thread.start` is the `id` of `GET /v1/info`. Through the hub, `owner.name` gives the name, and a name that is not there yet shows "Mac". "Open in Finder" is in the shell only, for a thread of this Mac with a folder (desktop shell issue 17). The main part opens the folder in the app used last, else in the first app of the list. The menu lists the installed editors and Finder, and a pick there becomes the app used last. ⌘O does what the main part does, also while the card is closed. A thread with no folder of its own shows "Show folder" there.
- **Dev servers.** Each web server that runs in the thread's folder ([thread protocol spec](../thread-protocol/spec.md) section 5.33), at most 3, then "N more", which shows the others in the card. The open card reads them each 5s. The address is a link only for a thread of this Mac. The wire holds a port and not an address, so another machine cannot choose what a press opens.
- **Usage.** A bar turns to the warning color at 80%. A model with no known window shows its count of tokens and no bar.

**Customize.** The card itself becomes the editor, as a sidebar row does. Each line is a slot. A drag moves a line in its part, and a drag out of the card removes it. A drag of a part name moves the part. A click opens a menu with the forms of the line, Move up, Move down and Remove, so the keyboard does each of these. A "+" adds a line that is not on the card. A line that the thread has no fact for shows a sample. Reset gives the first layout again. Done and Escape end the edit. This device keeps one layout for all threads.

**Open and closed.** The button in the top bar (`toggle-details-card`) shows or hides the card.

- With 712px or more in the column, the card is open until the owner closes it, and this device keeps that. The conversation and the composer give it 312px, but only what they do not have free: a wide window moves nothing. The scrollbar stays at the edge of the column.
- With less room, and over Tree or Timeline, the card starts closed. The button puts it over the view, and Escape or the button closes it. The terminal, the sidebar and the full review keep their own Escape. A press outside does not, so the owner can read and scroll beside it.
- It hides while the review is beside the conversation, and on the phone, where the sheet of section 5.12 holds the details.
- The card is as tall as its lines. It scrolls only when the column is shorter.

## 6. Decisions

### 6.1 Settled by round 12 of the mocks

The owner ended round 12 with Done on 2026-12-20. These picks hold:

1. The Graphite look. Conversation classic. Plain. No turn map and no live dock.
2. The agent's todo list stays in the thread, labelled "Agent's plan". No plan column.
3. The owner label splits "Agent fixing" from "Needs you", with "Waiting for CI" and "Ready for you" beside them.
4. The weekly quota goes in the quota bar of the Workspace row of the shell. The context use goes in the thread panel.
5. Many pull requests: the thread panel lists them as "Pull requests (n)", the actionable one open and the merged ones folded. A row of the shell shows a count line and one chip for each pull request.
6. The review of changes is a full screen. This spec places only its entry (round 11 note). Since 2026-12-31 it is a drawer beside the chat that grows over the app ([the review screen](../review-screen/spec.md), section 3.1).
7. The phone header is one row. Question cards answer in place.
8. The phone moves by a push stack with a back button. No tab bar. A bottom bar holds Workspace and compose.
9. The phone home list is in this order: Needs you, then Working, then Recent.
10. A finished turn folds its steps into "Worked for …". A live turn shows "Working …" in the same place and its live step. This holds on the phone too.

Codex's view, which round 12 built, gave its order of the owner's questions as an opinion with no data:

1. Who needs me, and for what?
2. What changed since I last looked?
3. Can I leave the rest running?

### 6.2 From the runner spec

One row of the runner spec (section 8) waits on the screens of a thread. It names three parts. This spec takes them as follows:

| Row of the runner spec | Here |
|---|---|
| The default mode of each repository | The mode pick of a new thread reads it (section 5.13). The setting itself is a screen of the shell spec |
| The trust step before the first thread in a new folder | Section 5.13 |
| The setting screens of the keep-awake and of "resume a cut turn" | The shell spec owns the settings screen. This spec owns the action in the thread (section 5.9) |

### 6.3 Picks under the owner's rule

Each item is a reversible pick of the coordinator. The owner may change it.

1. **The trust step.** A dialog before the first thread in a folder, kept for each folder, with a parent folder that covers the folders inside it (section 5.13). Claude Code, VS Code and Codex CLI each gate a new folder. VS Code lets a parent folder cover its children. The SDK session of the runner shows no dialog, as Claude Code says of a `-p` session, so the app adds it.
2. **The mode pick sits in the composer.** In the row under the field (section 5.6). Claude desktop and Claude Code in VS Code both put it there.
3. **A question card takes a text answer of the owner's own.** Beside the buttons of the choices (section 5.4). The Agent SDK tells a host app to add an "Other" choice that takes text.
4. **The usage limit shows in a Usage page always, and near the prompt only when it is close.** Claude and ChatGPT keep the usage in Settings > Usage. Claude and Codex CLI warn when a limit is close. Claude and ChatGPT say so when a limit is reached, with the reset time. So two of the three products back each part. No primary source says where a phone app shows it, and no source gives 80%: Codex CLI starts at 50%. The owner settled the pick on 2026-12-20 (question 7.1).
5. **The review of changes is in the app.** The Codex app, Claude desktop, Claude Code in VS Code and GitHub Desktop each show the diff in the app. Claude desktop opens it from its "Changes" card, as section 5.11 opens it from the Changes section. So the full-screen review is the target. The entry links to GitHub only until it exists (question 7.3).
6. **A cut turn that waits for the owner has no button: the owner types.** The owner picked (c) in the owner's answers of 2026-12-20 (question 7.2). Of the three coding agents with a source for a cut or reopened session, two let the owner type: Claude Code (`--continue` and `--resume`) and Codex CLI (`codex resume`). Cursor shows "Retry" and "Resume" buttons, by a staff reply on its forum. ChatGPT, a chat product, writes the answer again with "Regenerate". A turn that the runner resumes by itself still continues with no word from the owner (`runner_restart_resume`, section 5.9).
7. **The agent's plan sits by the composer.** Claude Code shows its checklist in the status area. Claude desktop puts a Plan pane in its side panel. Cursor shows the list in the chat. No majority exists. Round 12 keeps the plan in the thread with no column of its own, so the pick is the place of Claude Code. The owner settled it in the owner's answers of 2026-12-20 (question 7.5).
8. **One route for each thread: `/threads/$threadId`.** The thread source decides if an id opens the thread view or the run page. An id that the protocol source holds opens the thread view. Any other id opens the run page, as before. So a link to a thread keeps one form while both pages exist. No product source covers this pick: it is the plain path of this app.
9. **The fake thread source runs in the page, in dev and test builds only.** It serves the protocol paths of a runner from a log in memory, so the page runs the same protocol client as with a real runner. A production build leaves it out: the package check (`scripts/pack-check.ts`) fails when a built file holds the mark of the fake source.

## 7. Questions

The same questions were on the owner's question page for this build. The numbers stay as they were, so a link to a question still holds.

### Settled

The owner answered each question on 2026-12-20 (the owner's answers of 2026-12-20). No question is open. The text of the spec follows each answer.

- **7.1. Where does the usage limit show on the phone?** Settled on 2026-12-20. Answer: (d). "Usage" of the Workspace screens always, plus a line at the top of the home list from 80% of the limit, plus a line in the thread when a limit stops a turn (section 5.12). The other options were: (a) only in "Usage". (b) A meter in the Workspace button of the bottom bar, always. (c) A line at the top of the home list, always.
- **7.2. What does the owner do to continue from a cut turn that waits?** Settled on 2026-12-20. Answer: (c). No button. The cut turn shows its line, the composer takes focus, and the owner types a message (section 5.9). The other options were: (a) a button that sends a fixed text as a message of the owner. (b) A button that sends `turn.retry`, which starts the last message of the owner again. This answer differs from the recommendation of the draft, which was (a). Section 6.3, item 6, gives the sources.
- **7.3. What does the Review entry open before the full-screen review exists?** Settled on 2026-12-20. Answer: (a). The pull request on GitHub, and no button with no pull request. The owner's note on the label: the entry says "Open PR" with an external link mark, as the tiller app does today (section 5.11). The other options were: (b) the panel grows over the conversation into a diff of each file, as the round 12 prototype does. (c) No button until the full-screen review exists.
- **7.4. Can the phone start a thread in a folder that the Mac does not trust yet?** Settled on 2026-12-20. Answer: (a). No: the phone lists such a folder with "Trust it on the Mac first" (section 5.13). The other options were: (b) yes, the phone shows the trust step itself. (c) Yes, the thread waits on the Mac until the owner trusts the folder there.
- **7.5. Where does the agent's plan sit?** Settled on 2026-12-20. Answer: (a). Pinned above the composer, folded to one line (section 5.5). The other options were: (b) inline in the turn, at each change of the plan. (c) In the thread panel.

### Open

None.

## 8. Waves

No time is given: no measured base exists for one.

The owner settled each question of section 7. Each part with a gap builds on a view model with no stream behind the gap.

| Issue | What it builds | What settles it |
|---|---|---|
| [01](issues/01-thread-view.md) | The thread view on a thread source: the top bar, the turns, the fold, the live step, the answer, the system lines. A fake thread source for the tests, with the command path and its receipts | Settled by round 12 |
| [02](issues/02-composer.md) | The composer: send, queue, steer, send now, stop, attachments, the mode and the model picks | Settled by round 12, on the commands of the protocol |
| [03](issues/03-cards.md) | The approval card and the question card, answered in place | Settled by round 12 |
| [04](issues/04-owner-label.md) | The open card view model, and the owner label as a pure function with its view model of pull requests. No screen of its own: issues 03, 05 and 09 and the rows of the desktop shell show it | Settled by round 12 and by the coordinator: one function, one table, in this spec |
| [05](issues/05-thread-panel.md) | The thread panel: pull requests, changes, child threads, details, context | Settled by round 12. The Review entry ("Open PR") follows question 7.3, settled on 2026-12-20 |
| [06](issues/06-new-thread.md) | The new thread page, the repository and place chips, "Choose a folder", the default mode, the trust step dialog | The runner spec asks for the trust step. The phone part is in issue 10 |
| [07](issues/07-cut-turn-and-delivery.md) | The line of a cut turn, the focus on the composer, and the delivery line on the device that sent | The runner spec fixes the subtypes. Question 7.2, settled on 2026-12-20, removes the button |
| [08](issues/08-agents-plan.md) | The agent's plan, pinned above the composer | Settled by round 12. Its place follows question 7.5, settled on 2026-12-20 |
| [09](issues/09-phone-home.md) | The phone home list, the push stack and the bottom bar | Settled by round 12. The usage line follows question 7.1, settled on 2026-12-20 |
| [10](issues/10-phone-thread.md) | The phone thread screen and the new thread screen | Settled by round 12. Its list of folders follows question 7.4, settled on 2026-12-20 |
| [11](issues/11-question-card.md) | The question card on the `question` event: in place of the composer, tabs for many questions, skip, and the answered card | Settled by the question card mocks. The event lands with protocol question 7.6 |
| [12](issues/12-trust-on-the-runner.md) | The dialog and "Add a repository" set the runner's mark, a text for each refusal, and the end of the mark store of the app | Runner issue 12 and the owner's pick of runner question 7.5: the runner keeps the mark |
| [13](issues/13-task-turns-and-task-list.md) | The task turn marker, the live task list in the thread panel, its stop control, and the lines for a stopped task and for tasks that a new process ended | Built in PR 929 |

| Wave | Issues |
|---|---|
| 1 | Issue 01: the thread view and the fake source. Issue 04: the open card view model and the owner label. The two do not depend on each other |
| 2 | Issue 02: the composer, on issue 01. Issue 03: the cards, on issues 01 and 04 |
| 3 | Issue 05: the thread panel, on issues 01 and 04, and on issue 04 of the desktop shell for the joined list, which lands in the second wave of that spec. Issue 07: the cut turn and delivery lines, on issues 01 and 02. Issue 08: the agent's plan, on issues 01 and 02 |
| 4 | Issue 06: the new thread, on issue 02, and on issue 05 for the list paths of the fake source. It reads the settings of issue 10 of the desktop shell through a port, with a fake until it lands. It calls `chooseFolder()` of desktop shell issue 01, which lands in the first wave of that spec. Issue 09: the phone home list, on issues 03 and 04, and on issues 04 and 07 of the desktop shell. Issue 07 of the desktop shell lands in the sixth wave of that spec, so issue 09 starts after it |
| 5 | Issue 10: the phone thread, on issues 01, 02, 03, 05 and 06 |
| Later | Issue 11: the question card, on issues 01 to 04 and the `question` event of the protocol. Issue 12: the trust step on the runner's mark, on issue 06 and runner issue 12. Issue 13: the task turn and the task list, on issues 01 and 05 and runner issue 16. The parts behind each gap of section 5.14, as their specs land. The full-screen review, in a spec of its own |

Issue 04 is in wave 1 so that issue 04 of the desktop shell, in the second wave of that spec, can import `ownerOf`. The open card view model sits in issue 04 for the same reason: `ownerOf` reads it.

Issue 01 does not wait on the server of the runner (runner question 7.2). Its fake source serves the protocol paths from a log in memory, with the command path and its receipts, so each screen can be built and tested before the runner serves the app. So issues 03, 05 and 07 need only issue 01 for the command path. The desktop shell reuses this fake source: its sidebar issues 05 to 08 depend on issues 01 and 05 of this spec, which add the thread paths and the list paths. Its issue 04 keeps only fixture summaries for its own unit tests. Its issue 05 adds the gap fields of its section 5.24 to the fixture summaries of this source.

## 9. Done when

1. A unit test of the turn view model gives the fold time, the live step, the text before the answer and the answer of each turn, for a thread with three finished turns and one running turn.
2. A browser test sends a message, queues a second one while the turn runs, removes it, and cancels the turn. Each action sends the right command, and the screen changes only when the stream answers.
3. A browser test answers an approval card in place. The card becomes a system line after `approval.update`.
4. `ownerOf` gives each case of section 5.8, in its order, in a unit test.
5. A browser test at 390px wide opens an approval from the phone home list and answers it in the thread. The card leaves "Needs you" after `approval.update`.
6. Each browser test has a score of 60 or more in its pull request, as `docs/testing.md` asks.
7. Each part of section 5.14 that is on the wire reads its data from the fake source, not from a constant.
8. No "Loading..." text shows. No part moves when its data comes.
9. `bun preflight` passes.

## 10. Out of scope

- The window, the sidebar and its rows and bands, the full list, the Workspace screens, the Workspace row and its quota bar, the keyboard map, notifications and the socket bridge: the spec of the desktop shell.
- The settings screens, the repository settings (the place and the default mode of new threads), and the settings of the keep-awake and of "resume a cut turn": the spec of the desktop shell.
- The full-screen review of changes: a spec of its own.
- The shape of a note and the selection of a part of an answer: the notes spec.
- The pull request tools, the child thread tools and references to other threads: the tools for threads spec.
- The question event, the Codex plan, the limits of a subscription and the list of models: the drivers spec.
- The shell of the phone app itself, and the Expo phone app: the later spec of the phone app (decision 0014, item 1, and decision 0009). The phone screens of the web app in section 5.12 are input to that spec.
- Themes, a turn map and a live dock.
- The pin of a thread on the phone (protocol section 10). Round 12 of the mocks has no pin. The [thread sections](../thread-sections/spec.md) spec decides the snooze.
