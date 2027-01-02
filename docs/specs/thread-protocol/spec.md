# Spec: the thread protocol

Status: the second round is approved. The owner made its six picks on 2026-12-21 (section 6). Section 7 keeps two questions of the first round, 7.1 and 7.2, which the hub copy spec takes up. The 15 issue files in `issues/` (01 to 15) build the spec: 01 to 06 the first round, 07 to 15 the second round. Each issue file names its pull request when it lands.
Date: 2026-12-19.

This is the first of eight specs for threads that a person drives. The layout is in [the issue tracker note](../../agents/issue-tracker.md). The issue files in `issues/` cover only the parts that no open question changes (section 8).

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says that the runner owns the log of its threads and that the hub has a copy. Decision [0011](../../decisions/0011-a-plain-event-wire.md) says that the wire is plain events with a cursor. This spec makes both exact: what a thread is, what crosses each line between two parts, and which part may write what.

The first round (issues 01 to 06) changes `chat/protocol` and `chat/client` only. It adds no runner route and no hub route. The second round (issues 07 to 15) adds runner routes, store columns and screen parts too. The hub side of each part is the hub copy spec. Each later spec builds on the types of this spec.

The spec is a success when all of these are true:

1. One schema checks each message on each line at run time, and the protocol has a version number.
2. A test gives a log to a second reader by its cursor, with a command from a mailbox between, and uses no socket. The copy equals the log.
3. The same command sent two times has one effect.
4. The chat UI of today still shows a host run with no change of its behavior.

## 2. Facts

| Fact | Where |
|---|---|
| The protocol is 1,094 lines of types. Nothing checks a message at run time | `chat/protocol`, counted on 2026-12-19 |
| A session is history, then live frames, from a cursor. The page keeps the last cursor and gives it back | `chat/protocol/session.ts` (`SessionSource.subscribe`) |
| A session can be a chain of logs. A frame names its log in `segment`, and a step number is unique within one segment | `chat/protocol/session.ts` (`SessionFrame`) |
| A stored event has a `seq` in its run. A delta has none and never replays. A `snapshot` frame gives what is open at a join | `chat/protocol/events.ts`, `chat/protocol/stream.ts` |
| A message that waits for its turn is not in the transcript. Each `session` frame gives the whole queue | `chat/protocol/session.ts` (`QueuedDraft`) |
| A page changes a session through seven functions: `send`, `cancel`, `answerApproval`, `removeQueued`, `upload`, `setOption`, `retry`. Only a draft has an id that the page makes | `chat/protocol/session.ts` (`SessionSource`) |
| The client subscribes again from its last cursor after a drop, and it starts from null after a `reset` | `chat/client/session-stream.ts` (`follow`) |
| A file under `chat/` may import npm packages. zod 4 is a dependency | `scripts/lint/tiller-plugin.ts` (`chat-wall`), `package.json` |
| One contract file proves a rule for two adapters of one interface | `platform/runtime/runner-contract.ts` |
| Codex gives a client `turn/start`, `turn/steer` and `turn/interrupt`, items that start and complete with deltas between, and token counts for a thread | The app-server schemas of its public repository, read on 2026-12-19 |
| ACP gives a client `session/prompt`, `session/cancel`, and updates for a message chunk, a thought chunk, a tool call and a tool call update. Version 1 documents no send during a turn | Its public schema, read on 2026-12-19 |
| T3 Code gives each command an id that the client makes. A stored receipt answers a retry | Its public repository at `v0.1.17`, `docs/internals/00_glossary.md` |
| A long thread is several megabytes of stored items in a desktop agent app. A full replay of it is large on a mobile network | A count taken on 2026-12-19. The owner keeps counts of their own use out of the repository |

## 3. Terms

| Term | Meaning |
|---|---|
| Thread | One conversation with an agent, in one place. It has one owner |
| Runner | A program on a machine that does the work of a thread there. It owns each thread that it runs |
| Hub | The server that is always on. It has a copy of each thread and a mailbox |
| App | A program that shows threads and sends commands. It runs no work |
| Log | The list of the entries of a thread, in order. Only the owner adds to it |
| Entry | One event in a log, with its number and its time |
| Turn | The work of the agent from one start to its result. In the client it is a segment |
| State | What a thread can do now, and its queue. It is not in the log |
| Command | A request to change a thread. It has an id that its sender makes |
| Receipt | The answer of the runner to a command: accepted or refused |
| Mailbox | The commands that wait on the hub for a runner |
| Copy | What the hub holds of a thread: its entries and its last state |
| Line | A connection between two parts. Three lines exist: app to runner, app to hub, runner to hub |
| Source | A part that an app reads threads from: a runner or the hub |

## 4. Rules

1. **One writer.** Only the runner that owns a thread adds an entry to its log or changes its state. The hub and each app only read them.
2. **Each change is a command.** An app changes a thread only with a command. The runner does one command of a thread at a time, in the order in which it takes them. A command from the mailbox and a command from the app on the same Mac get their order there. So nothing merges.
3. **The stream is the truth.** The answer to a command says only that the runner took it. What the command did shows in the stream.
4. **A copy never leads.** The hub stores what the runner sends. When a copy and its log differ, the copy is wrong.
5. **A reader can always continue.** A reader that stops asks for all entries after its cursor. An entry never changes after the runner wrote it.
6. **A sender can always retry.** A command with an id that the runner knows gets its first receipt again and has no second effect.
7. **The protocol only grows.** Within one version, a change adds an event type or an optional field. A reader ignores a field that it does not know, and it keeps and skips an event type that it does not know.
8. **The hub owns its own data.** The mailbox, the seen marks and the push state belong to the hub. It may write them.

## 5. Design

### 5.1 The thread and its log

- A thread has an id, a UUID. The part that creates the thread makes it. So an app can create a thread on a Mac that sleeps: the command waits in the mailbox with the id in it.
- A thread has one owner for its whole life. No thread moves to another runner (section 10).
- A log has an id of its own, made with the thread. A runner that must build a log again gives it a new id, and each reader then starts from the beginning (`reset`).
- An entry is `{ seq, at, turn?, event }`:
  - `seq`: a whole number. The first entry has 1, and each next entry has one more. There is no gap.
  - `at`: the time in milliseconds on the clock of the runner.
  - `turn`: the id of the turn that the event belongs to. An event between two turns has none.
  - `event`: the event, as section 5.2 lists.
- A cursor is the log id and a `seq`. An app treats it as text that it gives back.
- An entry has a size limit of 64 KiB. The runner cuts a larger value and keeps the whole value in a file (section 5.15).

### 5.2 Events

| Group | Events | Who writes them | State today |
|---|---|---|---|
| Thread | `thread.start`, `thread.update`, `user.message`, `pr.link`, `restart.failed`, `task.ended`, `task.stopped`, `tasks.ended`, `reminder`, `automation.link`, `automation.note`, `automation.quiet` | The runner | `user.message` exists. The others are new. A `restart.failed` has no turn: the runner writes one when the restart check of the thread fails, and none when the newest entry that is not a `thread.update` is one already. Its optional `reason` is the first line of the error, with known secrets removed. A `task.ended` (`task`, `kind`, `status`: `completed` or `failed`, `description`, `exitCode`) has no turn: the runner writes one when a listed task ends by itself, before the turn that the agent starts for it. A `task.stopped` (`task`, `description`) has no turn: the runner writes one when `task.stop` took effect on a live task, also when the agent took the stop late, and one only for each stop of a listed task. The two can hold `command`, `durationMs`, `output` (the end of the output, or the last words of an agent) and `outputCut`. A `tasks.ended` (`reason`: `option`, `refused`, `folder`, `trust`, `resume` or `other`, with `options` for `option`, and `tasks`, each with `id`, `kind` and `description`) has no turn: the runner writes one when a new process of the agent ends live tasks. A reader shows a `reason` that it does not know as no reason |
| Turn | `run.start`, `step.start`, `step.end`, `tool.input`, `tool.start`, `tool.result`, `approval.request`, `approval`, `approval.update`, `approval.refused`, `question`, `question.update`, `step.usage`, `cost`, `result`, `background.agents`, `context.clear`, `steer`, `steer.read`, `steer.remove`, `steer.drop`, `steer.now`, `note`, `run.cancel` | The runner, from the output of its driver | `question` and `question.update` are new (question 7.6). The others exist. A `tool.start` (`step`, `toolUseId`) says that the agent began a call, after its `tool.input`. Only the Claude driver writes it, from the PreToolUse hook, as Claude Code runs the commands of one message in turn. A `context.clear` has no fields: the agent dropped its conversation at that place (`/clear`). Claude Code reports it with `conversation_reset`. The app server of Codex has no such command, so a Codex thread has none |
| Host | `model.refusal`, `chat.show`, `rate_limit.sample`, `mirror_error` | The runner: `chat.show` from its tool, `rate_limit.sample` and `mirror_error` from the output of its driver | All exist. Nothing writes `model.refusal` now: only an old log can hold one |
| Live | The deltas of text, thinking, tool output and a command | The runner | All exist. They have no entry |

A turn of a runner thread is a segment, as a run of a host chat is today. Its first event is `run.start` and its last is `result`. A turn that the runner resumes after a restart starts with two `run.start` entries: one that the runner writes, with `resumed` true, and one of the driver ([the runner spec](../runner/spec.md)). A turn that the agent starts by itself at the end of a task in the background starts the same way, and the `run.start` of the runner has `origin: "task"` (runner spec 5.13). It has `origin: "approval"` in a turn that opened for the card of a sub-agent of Codex (more drivers spec 5.5). A reader treats an `origin` that it does not know as no origin. So the client shows a runner thread with the reducers that it has. A field that only one provider has is optional. The spec of the drivers gives the map from the output of Codex and of ACP to these events.

The new events:

- `thread.start`: the first entry. It holds the title, the runner, the place (the repository, the branch and the folder), the provider, the model, the permission mode and, for a child thread, its parent.
- `thread.update`: a change of the title, the model, the permission mode or the archived mark. It holds only the fields that changed. `by: "agent"` marks a permission mode that the agent took by itself (Claude Code enters plan mode). A change with no `by` comes from the owner.
- `question`: the agent asks the owner one to four questions, and its turn waits (question 7.6). It holds an `id`, the `step` and `toolUseId` of the call, `questions` and the state `pending`. Each question has the shape of the Agent SDK's AskUserQuestion input: `question`, `header`, `options` (2 to 4, each with `label`, `description` and an optional `preview`) and `multiSelect`.
- `question.update`: the question closed. Its state is `answered`, `skipped` or `cancelled` (the turn ended first). An answered one holds `answers`, one reply for each question in order: `{ labels }` for the picked options, `{ text }` for the owner's own text, or `{ skipped: true }` for a question that the owner skipped. A reply holds exactly one of these fields. A skip and a cancel hold `answers: null`. So a reader of the log shows the card in its last state, and `replayQuestions` gives that state. A reader that meets a close state it does not know shows the card as closed, not as pending.

- `pr.link`: the thread has a pull request (tools for threads spec 5.9). It holds `repository` (`owner/name`), `number`, `url`, `title` and `by`. `by` is `open` (a tool of the thread opened it), `link` (a tool linked it) or `branch` (an open pull request has the branch of the thread as its head). A reader maps an unfamiliar `by` to `unknown` (rule 7). For known values a screen says "Opened #421" or "Linked #421" from the entry alone. The runner writes one for each pull request of a thread. The schema is `prLinkEventSchema` in `chat/protocol/schema.ts`.

- `reminder`: a reminder of an automation came due (automations spec 5.6). It holds `text`, `dueAt` (ms, the due time), `automation` (its id) and `name` (its name when the reminder came due). It has no turn, and no model ran for it. The `at` of the entry is the time that the runner wrote it, so a reader says both times when the two are more than 1m apart. The entry sets `lastAt`, and it makes the thread unread. It is no work of the thread: the state, a failure that the owner saw, a snooze and the time of the turn before it stay as they were (`workSeq` and `newsSeq`, section 5.8).

- `automation.link`: a tool of the thread made or changed a reminder or an automation (automations spec 5.12). It holds `automation` (its id), `act` (`made`, `changed`, `paused`, `resumed` or `deleted`), `after` (the fields after the act), `before` (the fields before it, absent for `made`) and `toolUseId` (the call, when the agent named it). A reader maps an unfamiliar `act` to `changed` (rule 7). The fields have the names of the API of automations, and `prompt` is cut to 2,000 characters, because an entry has a limit (section 5.15). The entry has the turn of its call. It can come after the `result` or the `run.cancel` of that turn, when the turn ended while the hub answered. The schema is `automationLinkEventSchema` in `chat/protocol/schema.ts`.
- `automation.quiet`: the agent of an automation has nothing to report (automations spec 5.7). It holds `automation` (its id) and `reason` (at most 200 characters). It has the turn of its call, and comes before the `result` of that turn. The schema is `automationQuietEventSchema`.
- `automation.note`: the agent of a run left a note for the next run of the same automation (automations spec 5.8). It holds `automation` (its id) and `text`, at most 4,096 bytes. An agent wrote the text, so a reader never shows it as words of the owner. The entry has the turn of its call, and it always comes before the end of that turn. A turn can hold more than one, and the last one counts. An older reader keeps it and skips it (rule 7). The schema is `automationNoteEventSchema` in `chat/protocol/schema.ts`.
- `secret.request` and `secret.update` are the events of a removed tool ([secret prompt spec](../secret-prompt/spec.md)). A log of 0.1.0-pre.36 to 0.1.0-pre.39 can hold them. A reader keeps them as unknown events (rule 7) and shows nothing. Do not use the two names again.

The additions to events that exist:

- `user.message` gets `command`, the id of the command that sent it, and `notes`, the notes on parts of the output. The notes spec gives the shape of a note.
- The shape of a note (notes spec 5.2 to 5.5, an addition under rule 7). `notes` is an optional list on the draft, on the queued draft and on `user.message`. A steer keeps its notes on the `steer` entry. `message.send` and `thread.create` carry it inside the draft, so neither command changes. A note is `{ id, text, on }`: `id` is unique in its message, `text` is the owner's comment (it may be empty), and `on` is the anchor. The anchor has a `kind` and keeps a copy of its target, so a note never needs its target to be read:
  - `text`: `{ seq, start, end, quote, prefix, suffix }`, UTF-16 offsets in the stored text of entry `seq`.
  - `diff`: `{ file, side, startSide?, start, end, source, lines }`. `side` and `startSide` are `old` or `new`. `source` is `{ seq }` or `{ commit }`. `lines` is the selected diff text.
  - `page`: `{ page, selector, tag, quote?, prefix?, suffix?, label?, more? }`. `page` is `{ attachment }` or `{ seq, block }`.

  An anchor of a kind that a reader does not know passes the schema as `{ kind }`, and the reader keeps it and shows the note with its text. A known kind must fit its shape. The runner checks the limits when it takes the command (and a retry). It refuses a draft with `notes_over_limit` for over 200 notes, a comment over 8,000 characters, a copy over the cap of its kind, or one note id twice in the draft. It refuses a draft with notes whose `user.message` is over the entry limit of 64 KiB (section 5.15) with `message_too_large`. `messageFits` in `chat/protocol/session.ts` measures the message, with the name and the signature of issue 08. For now the runner calls it only for a draft with notes. Issue 08 checks every message. The schemas are `noteSchema` and `anchorSchema` in `chat/protocol/schema.ts`, and the check is `notesProblem` in `chat/protocol/session.ts`.
- `user.message` gets an optional `from` (tools for threads spec 5.8): who sent a message that is not the owner's words. It is `{ kind: "thread", thread, toolUseId }` for a tool of another thread, or `{ kind: "watch", repository, number }` for the watch of a pull request. A screen shows a message with `from` as a notice, never as a message of the owner. A `from` of a kind that a reader does not know passes the schema: the reader keeps the message and shows a plain notice. A known kind must fit its shape. One schema, `messageFromSchema` in `chat/protocol/schema.ts`, serves `user.message`, `thread.create` and `message.send`.
- `from` gets a third kind (hub copy spec 6.1.4): `{ kind: "device", device, name, client }`, a message of the owner that came through the hub from one of their devices. `device` is the id of the credential of the device (a UUID), `name` its name, and `client` its kind of client (`browser`, `mac-app` or `phone-app` today, any text passes). The hub writes it from the credential of the command, and the runner keeps it on the `user.message` that the command writes. Unlike the other kinds, it is the owner's words: a screen shows the message as the owner's, with the device ("From your phone"). `isDeviceFrom` in `chat/protocol/session.ts` tells it apart. A reader older than the kind shows the message as a plain notice: the accepted cost of rule 7.
- `from` gets a fourth kind (automations spec 5.4): `{ kind: "automation", automation, name, run }`, a message that the service sent for a run of an automation. `automation` and `run` are the ids of the automation and of its run (UUIDs), and `name` is the name of the automation when the run started. The service writes it, and the runner keeps it on the `user.message` that the command writes. It is not the owner's words. The agent gets the heading `[From the automation "<name>", not the owner]` before the text, the message never steers, and a screen shows a notice ("From the automation Morning triage"). `isAutomationFrom` in `chat/protocol/session.ts` tells it apart. An optional `quiet: true` says that the turn may end as a quiet run (automations spec 5.7). A reader older than the kind keeps the whole `from` and shows a plain notice (rule 7).
- `user.message` gets two optional fields that say how its turn starts (automations spec 5.4). `session: "fresh"` starts a new session of the provider in the same thread, so the agent sees no turn before it. The log of the thread goes on, and a later message goes on in the new session. `options: { model, effort, permissionMode }`, each one optional, holds for this turn only. The options of the thread stay, and the next turn runs in them. An option that the owner changes during the turn, or before a retry of the message, wins over the option of the message, and it goes in the options of the thread. One exception: an effort that only the model of the turn has stays with the turn. A message with one of the two fields never steers. The entry keeps them, so a retry and a restart start the turn the same way. A restart after the new session began resumes that session.
- `timeZone` is an optional field of the draft, of the queued draft, of `user.message` and of `steer` (automations spec 5.12): the IANA time zone of the device that sent the message. Each app sets it on each message of the owner. A message that waits in the mailbox or in the queue keeps the zone it was sent with. A message of an automation, the watch or another thread has none, and neither has one from an older app. A value that is no text of at most 100 characters counts as none, so it never refuses the message.
- `approval` gets `options`, a list of `{ id, label, kind }` with a kind of `allow_once`, `allow_always`, `reject_once` or `reject_always`. With no list, the two answers of today stand. Codex and ACP both give such a list. An option can hold a `mode`: the answer then sets the permission mode of the thread, as a pick of the owner, in the same write. The card of a Claude plan (`ExitPlanMode`) has one such option for each mode that can build the plan, and one `reject_once` option that keeps the thread in plan mode. A message of the owner while the card waits steers the turn, and closes the card with that last option. In a turn that no owner started, no card opens: the plan goes back as text.
- `approval` gets an optional `grant`, `{ ends, folder? }`: how far its `allow_always` option reaches. `ends` is the sentence that says when the answer ends. `folder` is the folder that it holds for, and comes only when that is not the folder of the thread. The runner writes both, and no text of the agent is in them. A screen shows them beside the buttons. An approval whose runner does not know the reach (an ACP agent, a Codex answer for a host or for files) has none. An older app leaves the lines out (rule 7).
- `approval.refused` says that the runner denied a permission request by itself, with no card. It holds the `title` that the agent gave and the `reason`, and the thread shows both on one line: "Denied: Run tests · The agent sent no details". The ACP driver writes it for a request with only a title: no input, no content and no location that holds a value, also not in an earlier update of the same call, or in one that comes up to 250 ms after the request. It writes one for each title in a turn, and one for all titles after the tenth. It also writes one for a request that gives two answers the same id, with the reason "The agent gave two answers the same id": that request gets `cancelled`. For a request with only a title, the agent gets its `reject_once` option, or `cancelled` when it offers none. That answer has no place for a text, so the next message to the agent carries a note with the reason.
- `approval.update` gets `option`, the `id` of the option that the owner chose, the same id that `approval.answer` carries as `{ option }`. It is absent or null for a plain approve or deny, and in an older event. A reader finds the label and the kind in the `options` of the `approval` with the same `id`, and reads an id that it cannot find as a plain answer by `state`. So a screen tells a lasting grant (`allow_always` or `reject_always`) from a once-answer after the answer, as Codex CLI does ("every time this session"). The answer line of a lasting grant names the option, whose label gives the scope: You approved `Bash` with “Allow for this session”, or You denied this step with “Reject always”. A runner refuses an `approval.answer` whose option the approval does not offer, with `answer_invalid` (the rule of `question.answer` in section 5.5), so the log holds no unknown id. An option id is 1 to 200 characters. The schema is `approvalUpdateEventSchema` in `chat/protocol/schema.ts`.
- `tool.result` gets an optional `diff` (notes spec 5.4): the diff of an edit, as unified diff text from its first `@@`, with the start lines of both files in each hunk head. The Claude driver makes it from the hunks of an Edit or Write result (`structuredPatch` of the Agent SDK). It is left out when the tool gives no hunks, as for a new file. Each line keeps the text of the file: the driver takes it from the file in the result, since `claude` writes a leading tab of a hunk as two spaces. A hunk head may give a count of 1 (`@@ -3,1 +3,1 @@`) or leave it out as git does (`@@ -3 +3 @@`). Both are valid unified diff, and a reader accepts both. Over 32,000 bytes of JSON (the measure of section 5.15) it is left out for good, and a reader shows the diff of the input, as today. The size limit of an entry (section 5.15) never cuts it: a cut keeps the start and the end of a string, so a cut diff would have wrong line numbers. GitHub does not render a large diff by default either. A unified diff string follows the Codex app-server, which sends one for each changed file, and GitHub, which keeps `diff_hunk` on a review comment. The Codex driver does not fill it yet.

### 5.3 The state of a thread

The state is the `session` frame of today: the state name, what the thread can do now, its options and its queue. The runner keeps it and sends it whole at each change. It is not in the log, because a queued message that the owner removed is not history.

Each draft in `queued` may carry the same `from` as `user.message` (section 5.2). This lets the app show the sender while a notice waits in the queue. An unfamiliar kind gets a plain notice. Older frames without `from` still parse. A draft in `queued` may also carry the `session` and `options` of its message.

The hub adds three fields when it serves a thread from its copy:

| Field | Meaning |
|---|---|
| `owner` | The runner of the thread, its name (`name`, optional: hub copy spec 5.12), whether its line is open now, and when the hub last heard from it |
| `copy` | The `seq` and the time of the last entry that the hub holds |
| `mailbox` | The commands for this thread that wait on the hub, or that the runner refused. The whole list, as `queued` |

So a message from the phone has states that the owner can see, with the fields that exist plus `mailbox`:

1. In `mailbox`, as waiting: at the hub.
2. In `queued`, or in the transcript as a `user.message` with its `draftId`: taken by the Mac.
3. In `mailbox`, as refused, with the reason.

#### The changes of the place

The `session` frame of a thread whose place has a folder has an optional `changes` field. The runner reads it from git. It is not in the log, because git holds it. The field has three forms:

| Form | Meaning | What the panel shows |
|---|---|---|
| Left out | No list: the place has no folder or no git, or the source does not read changes | No Changes section for a place in no repository. Else "No changes yet." |
| `"reading"` | No read has succeeded since the first reader opened the stream | A skeleton of the switch and three rows. With `changesError`, "Can’t read changes.", the reason and "Tries again in 10s" in the same room. With no `changesError` after 15s (a runner from before the field), a notice fills the switch slot and the rows stay in place. |
| An object | The lists below, possibly empty | The list |

An app tells "not read yet" (`"reading"`) from "read, and empty" (an object with empty lists) by the form. A failed first read keeps `"reading"` through retries. A failed read after a good one keeps the last lists and adds `changesError` (below), so an old list never passes for a current one. Only a successful read that finds no git clears the field.

A failed read adds the optional `changesError` field to the frame, next to `changes`: `reason`, one plain sentence on what git refused, and `retryAt`, the time of the next safety read at the latest, in ms on the clock of the runner. Next to an object, the list is the last good read and may be old: the panel shows "Could not read the changes. The list may be old." above the rows. Next to `"reading"`, no read has succeeded yet: the panel names the reason in place of the skeleton rows. The runner maps a known refusal to plain words (a config line that git cannot read, a damaged index, a folder that another user owns, a timeout). Another refusal gives `git <command> failed: ` and the first `fatal:` or `error:` line of git (else its first line), with no `fatal:`, `error:` or `warning:` word, cut to 160 characters. The runner swaps exact spellings with plain text compares, and guesses nothing: the folder (by its path and its real path, after links) with a `/` gives way to nothing, so a path in it reads relative ("src/a.ts"); the bare folder gives way to "this folder"; and the home folder of the runner (by its path and its real path) gives way to `~`. The longest spelling wins where two start at one place. A bare spelling counts only where its last part ends, so `/home/<name>/repo` is not the folder `/home/<name>/r`. Every other character of git's line stays as git printed it, so a path in the folder with brackets, a CJK folder name or spaces reads right, and git's words after a path stay ("git diff failed: ~/repo/.git/worktrees/w/index: index file open failed: Input/output error"). A path outside the home folder shows as git printed it, also when it holds the name of the runner's user (`/tmp/<name>-old/x`, `/Volumes/<disk>/<name>`): it is the owner's own name on the owner's own devices, and VS Code shows git's error line as git printed it too. A cause that cannot be built never ends the runner: the plain line of git with the two swaps takes its place, else "The read of the changes failed." A config file goes by its scope where git names one ("the global git config"). A refusal for want of rights goes first in plain words, so the cut keeps them: "Git may not open a file it needs: " and git's line. Never a stack. The runner reads at most the first 2,048 characters of git's line. A failed safety read doubles the next safety wait, up to 60s, and sends the field again with its new `retryAt`. A failed read that a file event, a tool result or a turn end asked for, also one during a read, sends a frame only when the reason changes, and keeps the safety read and its `retryAt`. So a repo that git refuses for good sends a frame at most once a minute, also while an agent writes files. An app hides the count when `retryAt` is more than 5s in the past: a hub copy of a runner that is offline tries nothing. The next successful read leaves it out and sends a frame, even when the lists are the same. A runner from before the field never sends it, and an app from before it ignores it (rule 7). An app reads a `changesError` that it cannot parse as none.

```json
{ "type": "session", "state": "idle", "changes": "reading", "changesError": { "reason": "The git index of this folder is damaged.", "retryAt": 1798278548516 } }
```

The object has one field for each view:

- `uncommitted`: each change of the work tree against `HEAD`, with the untracked files that git does not ignore.
- `branch`: each change since the branch left its base: the work tree against the merge-base of `HEAD` and the base branch. The base is the first of these that exists and is not the current branch: the branch that `origin/HEAD` names, `origin/main`, `origin/master`, `main`, `master`. The remote comes first, so a stale local `main` never wins. With no base, the field is left out.

Each list holds `files` and `more`. A list keeps at most 200 files, in path order. `more` counts the rest. Each name is one row, by its bytes. Two names never share a row. A file has:

| Field | Meaning |
|---|---|
| `path` | The path from the top of the work tree |
| `added`, `removed` | The lines added and removed. 0 and 0 for a file with `binary` or `uncounted` |
| `new` | `true` for a file that the base of the view does not have |
| `deleted` | `true` for a file that the work tree does not have |
| `binary` | `true` for a binary file: git counts no lines in it |
| `uncounted` | `true` for a file whose lines the runner did not count, new or not. For example: it or its old copy is over 8MB, it is past the budget of 32MB that one read counts, the runner cannot read it or search its folder, the file changes during the read, the diff exceeds its line or comparison limit, or the work tree undoes a change that a push still sends. A later read counts a file that was past the budget |
| `uncommitted` | `branch` only: `true` when the file also has a change against `HEAD` |
| `unreadable` | `true` for a name that is not valid UTF-8, starts with `"` or holds a control byte (below 0x20, or 0x7f). `path` is then the name as git quotes it with `core.quotePath=true` (`"n\376"`) |
| `unsearchable` | `true`, with `uncounted`, for a file in a folder that the runner cannot search (mode 000 or 644): the runner cannot compare the file or open it, and the work tree state is unknown. The row has no `deleted` mark. When the index holds the file as in `HEAD`, it is no known change: the `uncommitted` view has no row for it, and the `branch` view has a row only when a commit of the branch changes the file, with no `uncommitted` mark. When the index lacks it (a staged removal) or holds a staged edit, the next commit changes it, so the `branch` row keeps `uncommitted` |
| `stagedRemoval` | `true`, with `unsearchable`, when `HEAD` holds the file and the index lacks it (a staged removal, such as the source of a `git mv` out of the folder). The next commit removes the file whatever the work tree holds, so an owner commit can take it |
| `moved` | With `new`: `{ from, added, removed }`. `from` is the path of the `deleted` row of the same list that the file came from, by the rule of section 5.32, and the counts are those of the diff between the two. The deleted row stays in the list, and `added` still counts the whole new file. The runner waits at most 250ms for the pairs of a view, so a list can lack the field for a moved file. The diff of the file then tells of it |

The runner asks Git for the index, cached changes, committed changes, attributes, untracked names and local blobs. It checks work-tree files and counts changed lines itself. A config change between Git calls cannot enable a filter for a work-tree comparison. Every call retains the hook, monitor, trace and lazy-fetch guards. A missing required blob fails the read. An owner commit checks its own filters separately.

The reader respects text and end-of-line attributes and `core.autocrlf`. A CRLF checkout under `text=auto` can match an LF blob. A missing last newline counts as an edit. Each comparison uses a shortest line edit script, so counts can differ from Git's default heuristics. A file beyond the count budget can still match by blob ID. The watch keeps completed comparisons across timeouts. A submodule without a usable HEAD keeps its staged commit. See [runner issue 28](../runner/issues/28-race-free-change-counts.md) for limits and measurements.

A mark that is not `true` is left out. A rename shows as a delete and a new file, and the new row names the old one in `moved`. An untracked file that the index lost (`git rm --cached`) is one row with no `new` and no `deleted` mark: the runner compares the work tree file with the old blob of each view. Appending one line counts as one addition and no removals. Identical contents count as zero additions and zero removals.

```json
{
  "type": "session",
  "state": "idle",
  "changes": {
    "uncommitted": {
      "files": [
        { "path": "src/login.ts", "added": 4, "removed": 1 },
        { "path": "fixtures/dump.sql", "added": 0, "removed": 0, "new": true, "uncounted": true }
      ],
      "more": 0
    },
    "branch": {
      "base": "origin/main",
      "files": [
        { "path": "fixtures/dump.sql", "added": 0, "removed": 0, "new": true, "uncounted": true, "uncommitted": true },
        { "path": "logo.png", "added": 0, "removed": 0, "new": true, "binary": true },
        { "path": "src/login.test.ts", "added": 12, "removed": 0, "new": true },
        { "path": "src/login.ts", "added": 4, "removed": 1, "uncommitted": true },
        { "path": "src/old.ts", "added": 0, "removed": 30, "deleted": true }
      ],
      "more": 0
    }
  }
}
```

Before the first read: `{ "type": "session", "state": "idle", "changes": "reading" }`. The other fields of the frame are left out of the examples.

When the runner reads:

- When a reader opens the stream of the thread.
- After a tool result, at most once each 500ms.
- At each turn end.
- When a file of the work tree changes, or `HEAD`, the index, `packed-refs` or the ref of the current branch or of a base, about 200ms after the last change. A change to a path that git ignores does not count. In a linked worktree, the refs and `packed-refs` are in the shared git folder, and the runner watches them there. So a `reset --soft`, an `update-ref` or a fetch that moves the base reads at once.
- When the watch of another thread of the runner closes watchers: its last reader leaves, its host stops while a reader is open (a thread delete or a failed check), or the watcher of a folder in no repo gives way to the watchers of a new repo. On macOS a close restarts the file events of the whole process, and an event in flight can be lost. The closes of one moment give one read.
- As a safety net, after a read ends: 5s, then twice as long after each safety read that finds no change, up to 60s. A failed safety read (a timeout too), or a failure with a new reason, also doubles the very next wait. Another failed read keeps the time of the next safety read. A successful read that finds a change, clears a failure, or comes for any cause above, resets the wait to 5s. So an edit whose file event was lost shows within 60s on a quiet tree, and within 5s of the next tool result.

The runner watches and reads only while at least one reader is open. When the last reader leaves, it clears the list, so a new reader never sees an old one: it gets `"reading"` first. A read has a limit of 2s and never overlaps another read. It compares up to four files at a time. The memo checks the old objects, index entry, attributes, conversion settings and file metadata before reusing a comparison. A failed read keeps the last list and sets `changesError`. A new `session` frame goes out only when the lists or `changesError` changed.

Each stream of the thread counts as a reader, the tail stream of a waiting row too (section 5.4). The runner cannot tell a stream that shows the panel from one that does not: `tail=` is also how a phone opens a thread.

A later view, such as the changes of the last turn, is one more optional field beside `branch`. An app that does not know a field ignores it (rule 7).

#### The commands of the agent

The `session` frame can carry `commands`: the commands and skills that the agent takes as `/name` at the start of a message, for the slash menu of the composer. Each row has `name`, `description`, an optional `hint` for the arguments, and `source`: `agent` (built in), `repository` (a file in `.claude/` of the folder), `user`, `plugin` or `skill`. The schema is `slashCommandSchema` in `chat/protocol/schema.ts`. The owner's decision (2026-12-27): a source sends the list only when it changes, and only to a reader that says it knows this rule ([issue 18](issues/18-commands-only-on-change.md)). A reader of the thread stream of a runner or a hub that sends the header `Session-Commands: changes` (`COMMANDS_HEADER`) gets the list in its first `session` frame and then only when it changes. Each other frame of that stream has `commandsKept: true` and no `commands`, and keeps the list that the reader has. An empty list clears it. After a `reset`, the next `session` frame holds the list again. A frame with neither field has no list. That mark lets a reader tell "no change" from the frame of an older source with no list. A new stream always starts with the list, also one that resumes from a cursor. Each other reader gets the list in each frame. The line of a runner to its hub has the same rule (section 5.7). One function makes these frames: `commandsOnChange` in `chat/protocol/session-commands.ts`.

- The driver gives the list (runner spec section 5.3). A new list replaces the one before. The runner keeps it in memory only, never in the log.
- The field is left out until the driver gives a list. A new thread starts with the last list of its provider and folder, until its own driver gives one.
- A pick puts `/name ` in the draft. The agent expands the command itself, so the app sends plain text.
- An app that does not know the field ignores it (rule 7).

#### The owner's git fields

The owner's git buttons ([owner git spec 5.7](../owner-git/spec.md#57-what-this-spec-asks-of-the-protocol-spec)) add seven optional fields. An app that does not know them ignores them (rule 7).

- `changes` gets `ahead` (the commits that wait for a push), `filtered` (the changed paths that have a git filter), `head` (the full id of `HEAD`) `current` (the short name of the current branch, left out on a detached `HEAD`), `operation` (what git is in the middle of: `merge`, `rebase`, `cherry-pick`, `revert` or `git am`), `rebasing` (the short name of the branch that a rebase moves, while `HEAD` is detached), `unborn` (the branch has no commit yet) and `offGithub` (the `origin` remote is missing or not on github.com, so each push and pull request refuses) and `linked` (the place is a linked git worktree). The `branch` view gets `commits`: the commits since the merge-base with the base branch, pushed or not. An app that reads no `offGithub` offers both steps. The runner leaves `ahead` and `head` out on the base branch, on a detached `HEAD`, before the first commit, and when it has no owner git.
- The `session` frame can carry `gitDraft`, the last draft that a `git.draft` asked for: `kind`, `command`, `state` (`drafting`, `ready` or `failed`), and the text fields. A `gitDraft` that an app cannot read counts as no draft. The schema is `gitDraftSchema` in `chat/protocol/schema.ts`.
- A hub that cannot parse a `gitDraft`, such as one with a newer `state`, drops it from its copy, and an app reads that as no draft. A hub from before this field passes it on as it came.
- The refusal codes `turn_running`, `head_moved`, `clean_filter` and `git_failed` are in `REFUSAL` of `chat/protocol/commands.ts`.

### 5.4 How an app reads a thread

An app reads a thread from a source with one call, as today: `GET /v1/threads/:thread/events`, an SSE stream. The frames are the session frames of today: `clock`, `session`, each entry as an `event` frame with its cursor, `snapshot`, `live`, the deltas, and `reset`.

- An entry frame: `event:` is the type of the event, and `id:` is the cursor of the entry. Its data is the event with three more fields: `seq`, `loggedAt` (the `at` of the entry) and `turnId` (the `turn` of the entry). An entry that belongs to no turn, such as `thread.start` or a `thread.update` sent during a turn, has no `turnId`. The name is not `turn`, because a `step.start` has a `turn` field of its own. A delta frame keeps its field `turn` for the same id. An app names the turn of `turn.cancel` (its field `turn`) with the `turnId` of an entry.

- `after=<cursor>`, or the `Last-Event-ID` header: all entries after the cursor, then live.
- No cursor: the whole log, then live.
- `tail=<n>`: the log from the start of the turn that is `n` turns before the last one, then live. The source sends one new frame first, `gap`, with the cursor before the first entry that it sends.
- `GET /v1/threads/:thread/history?before=<cursor>&turns=<n>` gives older entries as JSON, a page of whole turns, and the cursor for the page before it.
- A source may end a stream with no frame, at a point with no frame to send. The app then reads again from its last cursor and shows no notice for it. A hub ends each stream of its copy at the first quiet tick (15s with no frame) after 10 minutes plus a random part of up to 2 minutes, so a reader that never reads does not hold its socket for good.

The tail exists because a full replay of a long thread is large (section 2). A phone opens a thread at its end.

A delta has no cursor. A reader that joins in the middle gets a `snapshot`. The hub passes deltas on only while an app watches the thread there.

### 5.5 Commands and receipts

A command is `{ id, thread, type, ... }`. The sender makes the id, a UUID. An app sends it with `POST /v1/threads/:thread/commands`, to the runner or to the hub.

| Command | What it holds | The function of today |
|---|---|---|
| `thread.create` | The runner, the place, the provider, the model, the permission mode, and a first message. Optional: `parent`, the id of the parent thread, `from` (section 5.2), and `title`, which the runner copies to `thread.start` | New |
| `message.send` | A draft with its id, text, attachments, notes and time zone, and `how`: `auto`, `steer` or `interrupt`. Optional: `from`, and `session` and `options` for the turn of the message (section 5.2). The runner refuses an option that its driver does not take. A sender gives the two only to a runner that names the feature `turn.setup` in `hello` (section 5.6) | `send` |
| `queue.remove` | The id of a queued message | `removeQueued` |
| `queue.steer` | The id of a queued message. It leaves the queue and goes into the turn that runs, as a `steer` entry. Refused with `queued_unknown` when it is not in the queue | `send` |
| `turn.cancel` | The id of the turn | `cancel` |
| `turn.retry` | Nothing | `retry` |
| `approval.answer` | The id of the approval, the answer or an option id, and a note | `answerApproval` |
| `question.answer` | The id of the question, and `skip` or `{ answers }` with one reply for each question (`{ labels }`, `{ text }` or `{ skipped: true }`) | New |
| `option.set` | The id of an option and its value | `setOption` |
| `thread.update` | A title of at most 120 characters (`titleSchema`, which counts code points), or the archived mark | New |
| `thread.delete` | Nothing | New |
| `task.stop` | `task`, the id of a live task of the thread. A task that the list no longer holds gets an accepted receipt with no effect | New (runner spec 5.13) |
| `pr.merge` | `repository`, `number` and `when`: `now`, `green` (merge when the checks pass) or `off` (take back "merge when green"). Optional: `head`, the head commit that the owner saw. The runner then merges only that commit | New (tools for threads spec 5.9) |
| `pr.ready` | `repository` and `number`. The pull request leaves the draft state | New (tools for threads spec 5.9) |
| `pr.fix` | `repository`, `number` and `on`, a boolean: auto-fix of the pull request on or off | New (tools for threads spec 5.9) |
| `reminder.post` | `text` (at most 200 characters), `dueAt` in ms and `automation`, `{ id, name }`. The runner writes one `reminder` entry. No turn starts. Only the service sends it | New (automations spec 5.6) |
| `git.draft` | `kind`: `commit` or `pr`. For a commit, `paths`, the ticked paths. The answer comes in the session field `gitDraft` | New ([owner git spec 5.4](../owner-git/spec.md#54-the-draft)). The runner refuses it with `command_unknown` until owner git issue 04 |
| `git.commit` | `paths` (one or more), `message` and `head`, the full id of `HEAD` that the owner saw. A message that is empty, longer than 65,536 characters or holds a NUL is refused with `command_invalid` and one sentence, such as "The message holds a NUL character, and git cannot store it." | New ([owner git spec 5.2](../owner-git/spec.md#52-the-commit)). Refused with `command_unknown` until owner git issue 02 |
| `git.push` | `head` | New ([owner git spec 5.3](../owner-git/spec.md#53-the-push-and-the-pull-request)). Refused with `command_unknown` until owner git issue 03 |
| `pr.create` | `title`, `body`, `draft` (a boolean) and `head` | New ([owner git spec 5.3](../owner-git/spec.md#53-the-push-and-the-pull-request)). Refused with `command_unknown` until owner git issue 03 |

The three watch commands `pr.merge`, `pr.ready` and `pr.fix` are in `commandSchema`, and `prCommandSchema` in `chat/protocol/commands.ts` also holds them alone. The thread host runs them through the pull request watch. A runner with no watch refuses each one with the code `github_unavailable`. Only the tool server, the watch and the hub may set `from`. On a command of a device, the hub sets only the `device` kind (section 5.2), from the credential of the command. On a command of its own, it sets the `automation` kind. The [child thread tools task](../thread-tools/issues/03-child-threads.md) will make the app socket refuse `thread.create` and `message.send` with `from` (tools for threads spec 5.8).

A receipt is `{ command, state, reason?, seq? }`. The state is `accepted` or `refused`. A refusal has a code and a message. `seq` is the last entry that the command wrote, when it wrote one.

- The runner answers the request with the receipt. The hub answers with the mailbox state `waiting` (section 5.6), which is not a receipt. The receipt comes later through the mailbox.
- The runner keeps each receipt with its thread, for the life of the thread. The same id again gets the same receipt. The same id with another body is refused.
- A command that depends on a state names it. `approval.answer` names its approval, `question.answer` names its question, and `turn.cancel` names its turn. The runner refuses a command whose approval has an answer already, whose question has closed, or whose turn has ended. So an old command from the mailbox cannot hit a new state.
- A text reply in a new `question.answer` must be nonblank and at most 3000 characters. Longer replies in version 1 logs remain readable. The runner refuses a `question.answer` whose replies do not fit the question (`answer_invalid`): a count that differs from the questions, a label that is not an option of its question, a label twice, or two labels for a question with one choice. The labels of one question are unique, and so are the question texts of one event: the schema of the `question` event refuses a twin.
- `message.send` with `steer` or `interrupt` falls back to `auto` when no turn runs.

The client keeps the seven functions of the session seam. Six of them send a command. `upload` sends a file with `POST /v1/attachments`.

### 5.6 The mailbox

- The hub checks the sign-in and the schema of a command, and that the runner of its thread is known. It does not check the state of the thread: its copy can be behind. The runner decides.
- The hub stores the command as an entry of the mailbox, `waiting`, with the time that it came.
- The hub sends the waiting commands of a runner down its line, in the order in which they came. A command whose type the runner does not know waits, and the ones after it go on (`hello.features`, hub copy spec section 5.4). The runner answers each with a receipt.
- An accepted command leaves the mailbox. A refused one stays, with its reason, until its sender removes it. A refused `reminder.post` leaves at once, because nobody waits for it. Each new command that the hub stores for a runner also deletes the refused commands of that runner past the newest 1,000 (hub copy spec section 5.8).
- A send can happen two times, after a drop. Rule 6 makes that safe.
- An app can take back a waiting command that the hub has not sent yet: `DELETE /v1/threads/:thread/mailbox/:command`. After the send, the app uses a normal command, such as `queue.remove`. The hub refuses to take back a `reminder.post` (`mailbox_kept`): its line is still true when it is late (automations spec 5.6).
- A waiting command does not expire (question 7.2). The service takes back the command of an automation 12h after its due time (automations spec 5.3).
- When the owner removes a runner, each waiting and sent command of it is refused (hub copy spec 5.9).
- A command with attachments keeps their bytes on the hub. The runner gets them before it accepts the command.

### 5.7 How the copy follows a log

The runner opens one line to the hub and keeps it open (question 7.1). The frames are JSON.

| Direction | Frame | Meaning |
|---|---|---|
| Runner to hub | `hello` | The version, and the id and the name of the runner. Optional: `versions: { min, max }`, each version that the runner speaks (section 5.10), and `features`, a list of names of what the runner knows beyond the first form of its version (hub copy spec 5.4) |
| Hub to runner | `welcome` | The version, and `hub`: the id of the hub, as `GET /v1/info` gives it. Optional: `features`, a list of names of what the hub knows beyond the first form of its version (`HUB_FEATURES`) |
| Runner to hub | `index` | For each thread: its log id, its last `seq` and its summary |
| Hub to runner | `want` | A thread, and the `seq` that the copy holds |
| Runner to hub | `entries` | The entries of one thread after that `seq`, in order. At most 500, and at most 1 MB |
| Hub to runner | `ack` | The copy holds this thread through this `seq` |
| Runner to hub | `state` | The state of a thread, with the `seq` that it belongs to, and `since`: when the state took its name (section 5.17) |
| Hub to runner | `watch` | An app watches this thread now, or no app does |
| Runner to hub | `delta`, `snapshot` | The live frames of a watched thread |
| Hub to runner | `command` | A command from the mailbox |
| Hub to runner | `files` | After `welcome`: the ids of the files that the entries of the live copies of the runner name and that the hub lacks, at most 1,000 in one frame (hub copy spec 5.10). The runner sends each one that its store holds. A runner of before skips the frame (rule 7), so it needs no new version |
| Hub to runner | `triggers` | What the runner must read on GitHub: `github`, a list of `{ repository, events, checks }`, after `welcome` and at each change. It holds nothing of an automation. The hub sends it only to a runner that names the feature `triggers.github` ([event triggers spec](../event-triggers/spec.md) 5.13) |
| Hub to runner | `draft.ask`, `draft.cancel` | A sentence to read as an automation, with an `id`, and the end of that read. The hub sends them only to a runner that names the feature `automation.draft` (hub copy spec 5.8) |
| Runner to hub | `draft.answer` | The answer to the `draft.ask` of the same `id` |
| Hub to runner | `home.ask` | Asks for the own folder of a thread, with an `id`. The hub sends it only to a runner that names the feature `thread.home` (section 5.26) |
| Runner to hub | `home.answer` | The answer to the `home.ask` of the same `id` |
| Hub to runner | `new.ask` | Asks what a new thread on this runner can take, with an `id`. The hub sends it only to a runner that names the feature `thread.new` (section 5.28) |
| Runner to hub | `new.answer` | The answer to the `new.ask` of the same `id` |
| Runner to hub | `icons` | The icon of each repository that the threads of the runner name, as an offer: `{ repository, icon: { path, hash } }`, with `icon: null` for a repository with none (section 5.29) |
| Hub to runner | `icon.want` | The hub lacks the icon that the runner offered for this `repository` |
| Runner to hub | `icon` | The bytes of that icon: `{ repository, path, data }`, with `data` in base64 |
| Runner to hub | `receipt` | The receipt of a command |
| Runner to hub | `gone` | The owner deleted this thread |
| Runner to hub | `machine` | The numbers of the Mac, each 60s: `{ turns, cpu, memory: { used, total }, disk: { free }, limits }` (hub copy spec 5.12). The hub keeps the last one. `limits` is section 5.30 |
| Both | `seen` | The seen mark of a thread grew on this side (section 5.16) |
| Both | `ping`, `pong` | The line is alive |

The `hub` of `welcome` is required. The runner checks it against the id in its `hub.json`, and closes a line to another hub with `hub_mismatch` (sign-in spec 5.8).

A required field breaks rule 7, and this one is a deliberate exception. It came with no new protocol version, for two reasons. An older reader is safe: the schema is a loose object, so a reader that does not know `hub` skips it, and no line client read the old `welcome` then (hub copy issue 04 was not built). The case that remains is a new runner and an older hub that was not deployed again: that hub sends a `welcome` with no `hub`. So a runner that gets a `welcome` with no `hub` closes the line, stops its tries and says "Update the hub", the same as for a `welcome` with a version that it does not speak (hub copy spec 5.4).

**The slash commands on the line** (the owner's decision, 2026-12-27, issue 18). A hub that names the feature `commands.changes` in `welcome` gets the list of a thread in the first `state` of each line, and then only when it changes. Each other `state` has `commandsKept: true` and no `commands`. The hub takes the list from the state that it holds, so it never stores a state without its list. A hub that holds no list for such a frame (it dropped the copy) stores nothing and answers `want` from 0: the runner then sends the state with its list. A hub that does not name the feature gets the list in each `state`.

The rules of the copy:

- The hub stores an entry only when its `seq` is one more than the last `seq` of the copy and the log id is the same. Else it sends `want` again.
- An entry that the copy holds already is ignored when it is equal. When it differs, or when the log id differs, the hub drops the copy of that thread and takes the log from 1.
- The hub accepts entries only for a thread whose owner is the runner of the line.
- The copy runs in the background. A turn never waits for the hub.
- After a drop, the runner connects again and sends `index`. The hub asks for what it does not have. Nothing else is needed, because of rule 5.
- After a connect, the runner sends entries only from a `seq` that a `want` or an `ack` names. The hub keeps at most one open `want` for each thread.
- A side that hears nothing for some time closes the line. The time is a part of the build of the hub copy. No data for a number exists today.

The `machine` frame: `turns` is the count of turns that run now, `cpu` the share of all the cores in use from 0 to 1, `memory` the memory in use and the whole memory in bytes, and `disk.free` the free bytes of the disk of the data folder of the runner. The schema is `lineMachineSchema` in `chat/protocol/line.ts`. The runner keeps each number in its range (it clamps `cpu` to 0 to 1), because a frame that fails its schema closes the whole line with 4400.

A frame of a type that a side does not know (from a newer side) is no error: the side logs it once and skips it (rule 7). A frame of a known type that fails its schema closes the line (section 5.11). `readFrame` in `chat/protocol/line.ts` gives the three cases.

These rules are pure functions in `chat/protocol`, and one contract test proves them for each side, as `runner-contract.ts` does for the two runners of today.

### 5.8 The list of threads

- Each source gives its threads as summaries: `GET /v1/threads`, a page of JSON, and `GET /v1/threads/events`, an SSE stream of the summaries that change, with a cursor of its own.
- The frames of `GET /v1/threads/events`, each with `event:` the same as the `type` of its data:
  - `thread`: `{ type, summary }`, with the cursor of the change as `id:`. It gives a new thread or a change of a thread.
  - `thread.gone`: `{ type, thread }`, with a cursor as `id:`. The owner deleted the thread. A delete sends no other summary of the thread before it.
  - `live`: `{ type, automations }`, no `id:`. The list after the cursor is complete, and each frame after it is live. `automations` is optional: the version of the automations at that time (see `automations`).
  - `reset`: `{ type }`, no `id:`. The cursor is not one of this source (for a runner, one of an earlier start). The app drops its list, and the whole list follows.
  - `info`: `{ type }`, no `id:`. What `GET /v1/info` says changed (a runner sends it when its GitHub sign-in changes, tools for threads spec 5.9). The app reads `GET /v1/info` again. It is not a change of the list, so a reader that connects later gets no `info` frame: it reads the info first. An app of today skips it (rule 7).
  - `automations`: `{ type, automations }`, no `id:`. An automation of the runner, its history or the settings changed (no server spec 5.8). The app reads `/v1/automations` again. A reader that connects later gets no such frame. So the runner counts the changes: `automations` in this frame and in `live` is that version, `<start id>:<count>`, and each answer of `/v1/automations` has the version from before its read in the header `Automations-Version`. After a `live`, the app reads them again when a read has an older version, another start or no version. One frame can stand for more than one change.
- With no cursor, the stream gives each thread, then `live`. With a cursor (`after=` or `Last-Event-ID`), it gives the changes after it, then `live`.
- A hub ends a quiet list stream at its age, as a stream of a thread (section 5.4). The app reads again from its last cursor.
- A summary holds the id, the runner, the title, the state name, a "needs you" mark, the place, the provider, the model, the parent, the reason of a failed thread, the times of the first and the last entry, the last `seq`, the archived mark and, from the watch of a runner, the pull requests of the thread.
- The hub adds whether the line of the owner is open, and how many commands wait in the mailbox.
- The schema is `threadSummarySchema` in `chat/protocol/thread.ts` (the owner's decision 7, 2026-12-20). Its fields: `id`, `runner`, `title` (optional: when the log holds no title, a runner gives the title that the agent wrote after the first turn, else the first line of the first `user.message`, and leaves it out when that line has no words), `state` (the state names of section 5.3), `needsYou`, `place`, `provider`, `model`, `parent` (optional), `firstAt` and `lastAt` (the `at` of the first and the last entry, null for a log with no entry, and `lastAt` leaves out a `pr.link` by branch, a `restart.failed`, a `task.ended`, a `task.stopped`, a `tasks.ended`, a `thread.update` that takes the thread out of the archive or that the agent made, and the entries of a quiet run while the thread is not `failed`: `foldPlace` in `chat/protocol`. A thread that leaves the archive with no work in it gets the `lastAt` from before the archive), `seq` (0 for a log with no entry) and `archived`. `workSeq` is optional: the `seq` of the last entry that is not a `reminder`, sent only when it is below `seq`. `newsSeq` is optional: the last `seq` of a turn that moved the thread, by the same rule as `lastAt`, and a `restart.failed` while the thread is `failed`. It ends a snooze. `startedBy` is optional: `{ id, name }` of the automation that sent the first message of the thread (automations spec 5.15). `branchOf` is optional: `{ thread, entry, copied }` of the `thread.start` of a branch ([edit and branch](../edit-and-branch/spec.md)), so a row of the list and a view of a tail know the first thread. The hub adds `owner` (the same object as in the state of section 5.3, with `open` and the optional `name` of the runner) and `mailboxWaiting` (the count of the commands that wait in the mailbox). A runner leaves the two out. The second round adds six optional fields: `seenSeq`, `stateSince`, `latestEvent`, `lastResult`, `lastCardAnswer` and `limit` (section 5.17). `reason` is optional too: the reason of a failed thread (section 5.17).
- `archivedAt` (optional): when the thread went to the archive, in ms. A thread that is not archived leaves it out.
- `turn` (optional) names the active turn, including one waiting for an answer. It is absent when idle. Stop on a child row sends `turn.cancel` with that summary's `turn`. If a new turn has started, the runner refuses the stale id with `turn_ended` (section 5.5).
- `tasks` (optional, runner spec 5.13): the live tasks of the agent in the background, each with `id`, `kind` (`shell` or `agent`), `description` and `startedAt` (when the runner first saw it). A reader shows a `kind` that it does not know as a task with no kind. A runner leaves `tasks` out when no task lives.
- `subagents` (optional, [thread family](../thread-family/spec.md) 5.1): the Agent calls of the main model in the log. `total` counts each one, and `list` holds the newest 30 by start, oldest first, each with `id`, `title`, `seq`, `startedAt`, `endedAt` (absent while it works) and `end` (`error` or `stopped`, absent for a good end). The summary fold makes it from `step.start`, `tool.input`, `step.end` and `background.agents`. That event has the optional fields `ids`, the tool call ids of the background subagents that run now, and `end`, how the ones that left it ended (`error` or `stopped`, absent for a good end). A thread with no Agent call leaves `subagents` out.
- `pending` (optional, runner spec 5.13): the options that wait for a new process of the agent (`model`, `mode`, `effort`). An option change that needs a new process waits for the next message, and the live query and its tasks run on until then. The runner sets the list at the change and clears it when the next message starts the new process. A runner leaves `pending` out when no option waits.
- `pullRequests` (optional, tools for threads spec 5.9): the pull requests of the thread, merged and closed ones too, each in the shape of `pullRequestViewSchema` in `chat/protocol/thread.ts`. A view holds `number`, `title`, `state` (`open`, `merged` or `closed`), `checks` (each with `name`, `state` of `passed`, `failed` or `running`, `startedAt` and `endedAt`), `fixer` (`agent` or null), `tries`, `triesLimit` (or null), and the optional `mergeWhenGreen`, `mergeWhenGreenBy` (`github` or `runner`: who merges when the checks pass), `url`, `draft`, `repository`, `autoFix`, `merge` (`clean`, `blocked`, `conflicts` or `unknown`: whether GitHub lets it merge now), `review` (`approved`, `changes_requested`, `required`, or null when the repository asks for none) `head` (the head commit that the watch read) and `endedAt` (when it merged or closed, in ms). A runner with no watch, or with no GitHub sign-in, leaves `pullRequests` out. The `index` frame of section 5.7 carries the same summary.
  - As with a new field (rule 7), an unfamiliar string in a value list must never cost a reader a thread, a list page or an `index` frame. Read it as `unknown` for a required field (pull request state, check state or `fixer`) and as absent for an optional field (`mergeWhenGreenBy`, `merge` or `review`). Keep an explicit null where allowed.
  - A reader accepts any string for `head` in the view. The `pr.merge` command still requires a full commit id when it supplies `head`.
- An app with two sources joins the two lists by the thread id. For a thread of its own runner it shows the runner, not the copy.
- A seen mark is the `seq` that the owner has seen. It only grows. Each source stores it (`PUT /v1/threads/:thread/seen`), and the larger number wins. It is not in the log. The runner and the hub keep it in step over the line with a `seen` frame (section 5.16).
- `GET /v1/threads`, and `GET /v1/threads/events` with no cursor, leave out archived threads by default. `archived=only` gives only the archived ones. After a cursor, the stream gives each change of each thread, and a reader drops a summary that does not match its value (section 5.21).

### 5.9 Attachments

An event keeps a reference to a file, never its bytes, as today. An app uploads the bytes to the source that it talks to (`POST /v1/attachments`) and reads them there (`GET /v1/attachments/:id`). The spec of the hub copy says which bytes the runner sends to the hub.

### 5.10 The version and the check at run time

- The protocol has one whole number as its version. The first is 1.
- Version 2 widened the [question item](../more-drivers/spec.md#512-protocol-version-2) to allow an optional id and 0 to 4 options.
- `GET /v1/info` gives the kind of the source (a runner or the hub), its id and its name, and the lowest and the highest version that it speaks.
- A runner adds an optional `github`, its GitHub sign-in (tools for threads spec 5.9): `signed_in`, `signed_out`, or `missing` (the runner finds no `gh` in the `PATH` of the owner's shell). Any text passes the schema, so a later runner can add a value. A reader treats a value that it does not know, and a missing field, as "not known" (`githubSignInOf` in `chat/protocol/version.ts`).
- An app sends its version with each request, in the header `Protocol-Version: <n>` (the owner's decision 8, 2026-12-20). A request with no header counts as version 1. A source that does not speak it answers with an error that says "update the app" or "update the server". A value that is not a whole number above 0 is refused too. `readRequestVersion` in `chat/protocol/version.ts` reads the header and gives the version or the refusal, so the runner and the hub give the same words. The runner and the hub do the same in `hello` and `welcome`.
- On the line (hub copy spec 5.4), `hello` gets an optional `versions: { min, max }`: each version that the runner speaks. A runner with no field speaks only `version`. With the field, `version` must be in the range (the runner sends the highest). The hub picks the highest version that both sides speak (`pickVersion` in `chat/protocol/version.ts`, with `helloVersions` in `chat/protocol/line.ts`) and names it in `welcome`. With none, it closes the line with 4426 (section 5.11). A runner that gets a `welcome` with a version that it does not speak closes the line and says "Update the hub".
- A change that breaks rule 7 takes the next version number. A source speaks one version while the phone app is on TestFlight only, and an old app says "Update the app" ([phone app spec](../phone-app/spec.md), section 3). From the App Store on, a source also speaks the version before it for 90 days.
- The schemas are zod 4 schemas in `chat/protocol`. The types of the new messages come from their schemas. Each type that exists gets a schema, and the type checker proves that the two are equal.
- A part checks a message where the message enters it:

  | Message | Where it is checked |
  |---|---|
  | A command | The runner, and the hub before the mailbox |
  | A frame of the runner line | The side that gets it |
  | An entry in a stream | The client. An entry of an unknown type passes as unknown |
  | A delta | The client, by its type name only |

- A folder of fixtures holds valid and invalid messages as JSON lines. One test runs each of them through the schemas. A client in another language can use the same files.
- The build measures the cost of the check on a replay of 5,000 entries and reports it. No budget is set before that number exists.

### 5.11 The paths

Each source serves the same paths. An app has one client code and a base URL for each source.

| Method and path | What it does | Runner | Hub |
|---|---|---|---|
| `GET /v1/info` | The kind, the id and the versions | Yes | Yes |
| `GET /v1/machine` | The live runs, the load, the memory and the disk (section 5.31) | Yes | No |
| `GET /v1/counts` | How many threads need the owner and how many work (phone app spec 5.6) | Yes | No |
| `GET /v1/threads` | A page of summaries | Yes | Yes |
| `GET /v1/threads/events` | The summaries that change | Yes | Yes |
| `GET /v1/threads/:thread` | The summary of one thread, also of one that waits for its Mac (section 5.28) | No | Yes |
| `GET /v1/threads/:thread/events` | The stream of a thread | Yes | Yes, from the copy |
| `GET /v1/threads/:thread/history` | A page of older entries | Yes | Yes, from the copy |
| `GET /v1/threads/:thread/files?q=` | The files of the thread's folder for the @ list (section 5.25) | Yes | No (phone PR) |
| `GET /v1/threads/:thread/diff?view=&path=` | The diff of one changed file (section 5.32) | Yes | No |
| `GET /v1/folder-files?folder=&q=`, `GET /v1/folder-commands?provider=&folder=` | The @ list and the slash commands of a folder with no thread yet (section 5.27) | Yes, on the socket only | No |
| `GET /v1/folder-branch?folder=` | The branch of a folder with no thread yet (section 5.27) | Yes | No |
| `GET /v1/runners/:id/new-thread` | What a new thread on a runner can take (section 5.28) | No | Yes, asks the runner |
| `GET /v1/threads/:thread/home` | The own folder of a thread with no folder (section 5.26) | Yes | Yes, asks the runner |
| `GET /v1/threads/:thread/servers` | The web servers that run in the thread's folder (section 5.33) | Yes | No |
| `POST /v1/threads/:thread/commands` | A command | Answers with the receipt | Answers with `waiting` |
| `DELETE /v1/threads/:thread/mailbox/:command` | Takes a waiting command back | No | Yes |
| `PUT /v1/threads/:thread/seen` | The seen mark | Yes | Yes |
| `POST /v1/attachments`, `GET /v1/attachments/:id` | The bytes of a file | Yes | Yes |
| `POST /v1/automations/draft` | Reads a sentence as an automation and stores nothing (automations spec 5.13) | Yes | Yes, asks the runner |
| `/v1/automations…` | The other paths of automations (automations spec 5.14) | No | Yes |
| `GET /v1/runner/line` | The line of a runner | No | Yes |
| `GET /v1/settings`, `PATCH /v1/settings` | The settings of the runner | Yes (tools for threads issue 07) | No |
| `PUT /v1/push/live`, `DELETE /v1/push/live` | The token that starts a Live Activity on the phone that asks (phone app spec 5.6) | Yes, at the door only | No |
| `PUT /v1/push/live/:activity`, `DELETE /v1/push/live/:activity` | The token of one Live Activity of that phone | Yes, at the door only | No |

- `GET /v1/settings` answers `{ autoFix, keepAwake, resumeCutTurn, repositories, paused }`. `autoFix` is a boolean: auto-fix is on for each pull request that the runner links from then on (default false). `keepAwake` is `off`, `power` (the default) or `battery` (runner spec 5.6). `resumeCutTurn` is a boolean, true by default (runner spec 5.5). `repositories` gives the override of `resumeCutTurn` for each repository, by its `owner/name` in lowercase (GitHub names do not depend on case). A `PATCH` may name it in any case, and a name that is not an `owner/name` gets a 400 `settings_invalid`. `paused` is a boolean, false by default: while it is true, the runner starts no new turn, and each new message waits in its queue (runner spec 5.14). `PATCH /v1/settings` takes a part of it, and a field that the body leaves out keeps its value. The `PATCH` of `repositories` merges by repository, and a null `resumeCutTurn` removes the override (RFC 7396). Each field after `autoFix` is optional (rule 7): an older runner leaves it out, and the app reads "Needs a newer runner" for it. The schemas are `runnerSettingsSchema` and `runnerSettingsPatchSchema` in `chat/protocol/settings.ts`.

- The four `/v1/push/live` paths answer with the state of `GET /v1/push`. Its `live` is null with no token to start, else `{ activity }` with the id of the open activity or null. A `PUT` for an activity that is not open changes nothing and answers 200. `PUT /v1/push/live` takes an optional `lost`: the id of an activity that vanished from the phone. When it is the open one of that phone, the runner forgets it. A runner of before ignores the field. The bodies are `liveStartSchema` and `liveTokenSchema` in `chat/protocol/push.ts`.

- `GET /v1/counts` answers `{ needsYou, working, thread, at }`: the numbers of the sections of the phone home list. `thread` is the id of the first thread that needs the owner, and absent with none. `at` is the time of the count, in seconds since 1970. The answer waits until the runner has read its threads. The schema is `runnerCountsSchema` in `chat/protocol/push.ts`.

- `GET /v1/threads` answers `{ threads, next }`. `threads` is the page of summaries, and `next` is the cursor of the next page, or null on the last page. The app sends `next` back as `after=<next>` to read that page. An app reads pages until `next` is null. A runner gives all its threads on one page today.
- An error answers with a 4xx or 5xx status and the body `{ code, message }`, the shape of `refusalSchema` in `chat/protocol/commands.ts`. `code` is for a program and `message` is a sentence for the owner. The list of codes only grows (rule 7):

  | Code | Status | When |
  |---|---|---|
  | `version_app`, `version_server`, `version_header` | 400 | The `Protocol-Version` check of section 5.10 refuses the request |
  | `path_unknown` | 404 | No such path |
  | `thread_unknown` | 404 | The source holds no such thread |
  | `cursor_invalid` | 400 | The cursor is not a cursor of a log |
  | `query_invalid` | 400 | A query parameter has a value that the path does not take: `tail` (section 5.13), `turns` (section 5.14), `archived` (section 5.21), `q` (section 5.22), or `view` or `path` (section 5.32) |
  | `file_unknown` | 404 | The list of the view does not hold the file (section 5.32) |
  | `diff_failed` | 503 | git failed or took too long (section 5.32). `message` is the reason |
  | `branch_failed` | 503 | git could not read the branch of a folder (section 5.27). `message` is the reason |
  | `body_invalid` | 400 | The body of a command is not JSON |
  | `thread_mismatch` | 400 | The thread of the body is not the thread of the path |
  | `command_invalid` | 400 | The body does not pass `commandSchema` |
  | `service_command` | 403 | A device or an app sent a command that only the service sends: `reminder.post` (section 5.5) |
  | `host_stopped` | 503 | The thread stopped after a failure. It opens again from the store at once, or at the next start of the runner after a failed restart check, which writes a `restart.failed` entry. A client sends the command again |
  | `runner_failed` | 500 | The runner failed to do the command |
  | `runner_removed` | 409 | Hub only: the owner removed the runner of the thread (hub copy spec 5.9). The hub refuses each command of its mailbox with the same code |
  | `file_pending` | 404 | Hub only: `GET /v1/attachments/:id` of a file whose bytes the runner has not sent yet (hub copy spec 5.10) |
  | `signin_required` | 401 | The request carries no valid credential, or an expired one (sign-in spec 5.12) |
  | `credential_kind` | 403 | A runner credential on a device path, or the reverse. A runner credential in the session cookie of a request with no bearer, on any path that is not public: a runner sends it only as a bearer. |
  | `pairing_invalid` | 400 | The code is not a code of an open pairing of that kind. One code for a wrong, used and ended code |
  | `pairing_limit` | 429 | Too many failed redeems in the last minute |
  | `runner_mismatch` | 403 | The runner id of `hello` is not the id of the credential |
  | `stream_limit` | 429 | Hub only: the credential holds 32 streams of the copy already. `Retry-After` gives the seconds to wait, 5 to 10. The app tries again with its backoff |
  | `mailbox_full` | 429 | Hub only: the mailbox holds 1,000 waiting and sent commands for the runner of the thread already (hub copy spec 5.8). The app sends the command again later |
  | `thread_exists` | 409 | Hub only: a `thread.create` names a thread whose copy is gone, or whose copy is on another runner. A `thread.create` of a live copy on the same runner goes to the runner: a repeat with the same ids gets the kept receipt (rule 6), and a new id gets this code from the runner |

- The sign-in codes are `ACCESS_REFUSAL` in `chat/protocol/access.ts`. A reader that does not know one still reads the `{ code, message }` of the error.
- The paths of sign-in and pairing (sign-in spec 5.5 to 5.8 and 5.10) are additions to this protocol. Their bodies and answers are the schemas of `chat/protocol/access.ts`: the pairings, `POST /v1/pair/redeem`, the access list of the hub (`/v1/devices` and `/v1/runners/access`), and `GET`, `PUT` and `DELETE /v1/hub` on the socket of a runner. Only the answer of a redeem holds a credential, and a browser gets that credential in its cookie, not in the body. The access lists and their rows, the state of a pairing and the hub state of a runner are plain objects: a parse drops each field that the schema does not name, so a secret that a hub puts in a row by mistake stays out of the state of the app. The real guard is what the hub sends. A dropped field is an ignored field, so this fits rule 7. Each URL of a hub that a credential goes to in these schemas is `https:`, or `http:` on a loopback address (127.0.0.0/8 or `[::1]`, never `localhost`) only, with no user name or password (sign-in spec 5.8). The `link` of a pairing follows the rule of `allowsOrigin` instead (sign-in spec 5.8), so it alone may use `http://localhost`, and it too has no user name or password.
- A client reads `code` before it treats a 4xx answer of a stream as "the thread is gone". A version error is a 400 too.
- A command that the runner refuses is no error: the answer is 200 with a receipt in the state `refused` (section 5.5).
- The hub closes the line of a runner (`GET /v1/runner/line`) with a code and a reason of its own (hub copy spec 5.2). RFC 6455 keeps 4000 to 4999 for an application. The constants are `LINE_CLOSE` in `chat/protocol/line.ts`:

  | Code | Reason | When | The runner then |
  |---|---|---|---|
  | 4400 | `frame_invalid` | A frame of a known type fails its schema, or a frame comes before `welcome`. The runner also closes with it on a frame of the hub other than `ping` or `pong` before `welcome` | Connects again with the backoff |
  | 4401 | `signin_required` | The credential was removed while the line was open | Stops |
  | 4403 | `runner_mismatch` | The credential belongs to another runner (sign-in spec) | Stops |
  | 4409 | `replaced` | A newer line of the same runner opened | Does not connect again from this line |
  | 4426 | `version_runner` | The hub speaks no version of the runner (section 5.10) | Stops, and says "Update the runner" |
  | 1001 | | The hub stops for a restart | Connects again with the backoff |

The paths of the host runs of today stay as they are. The sign-in spec says what each request carries.

### 5.12 The second round

Status: approved. The owner picked the six choices of this round on 2026-12-21: questions 7.3, 7.4, 7.5, 7.7, 7.8 and 7.9 (section 6). The other parts of sections 5.12 to 5.24 are reversible. Section 6 lists the reversible picks of this round.

The second round gives the Mac app what it needs with no hub:

- A long thread opens at its end, and older turns come in pages.
- A row says the right thing with no stream of its thread.
- The seen mark lives outside the log, and the phone and the Mac agree on it.

Each part is an optional field, a new frame, a new query parameter or a new path. So it fits rule 7, and the version stays 1. Hub copy issue 01 holds the hub copy additions. These are the version range, the runner name, the `machine` frame, the `from` of a device and the close codes. The `notes` field is notes issue 01. The fields of the sign-in are sign-in issue 03. This round does not repeat them.

The facts of this round:

| Fact | Where |
|---|---|
| The runner sends the whole log on each stream. It reads no `tail=` and serves no `history` and no `seen` path | `runner/server/server.ts` (`events`, `handle`), read on 2026-12-21 |
| The client already reads `tail=0` for the open card of a waiting row. A source with no tail read answers with the whole log, and the client works with both | `chat/client/threads/tails.ts` (`followTail`) |
| The client already writes `PUT /v1/threads/:thread/seen` with `{ seq }`, only to a source whose config says `seenPath`. No source sets it yet | `chat/client/threads/wire.ts` (`writeSeen`), `chat/client/threads/sources.ts` |
| The client types six summary fields that the wire lacks: `seenSeq`, `latestEvent`, `stateSince`, `lastResult`, `lastCardAnswer` and `limit`. The fake source fills them, and the screens draw them | `chat/client/threads/gaps.ts` (`SummaryGaps`) |
| The hub copy spec plans to fill the same six fields on the hub at each write | Hub copy spec section 5.6 |
| The runner sets `needsYou` when the state is `waiting` or `failed`. The client does not read it: `ownerOf` derives its own rule | `runner/core/core.ts` (`summaryOf`), thread screens spec section 5.8 |
| The runner lists each thread, archived ones too, on one page | `runner/core/list.ts` (`summaries`) |
| `run.cancel` holds `from` (the state of the run) and `step`. A stop and a "Send now" write the same event | `chat/protocol/events.ts` (`RunCancelEvent`), `runner/queue/queue.ts` (`cut`) |
| `thread.create` requires `permissionMode`. `GET /v1/providers` gives the `defaultMode` of each provider | `chat/protocol/commands.ts`, `chat/protocol/providers.ts` |
| A batch of the runner line holds at most 500 entries and 1,000,000 bytes | `chat/protocol/line.ts` (`MAX_BATCH_ENTRIES`, `MAX_BATCH_BYTES`) |
| The largest event of the recordings is 838 bytes. A check of 5,000 entries takes 4.7ms | Pull request 433 (`scripts/protocol-measures.ts`) |
| The runner store of a test Mac: its largest entry is 3,865 bytes (`run.start`), and its largest `tool.result` is 1,851 bytes | Measured on 2026-12-21, sizes only |
| A desktop agent app store of the owner's real use. An item is 1,881 bytes at the median, 222 KB at the 99th percentile and 1.49 MB at most. About 2% of items are over 64 KiB, and about 99% of those hold an image. With no image, the largest item is 144 KB, and about 0.02% of items are over 64 KiB | Measured on 2026-12-21, sizes only. The owner keeps the counts of their use out of the repository, so this table gives only sizes and shares |
| In that store, a thread holds 1 turn at the median, 7 at the 90th percentile and 170 at most. A thread is 247 KB at the median, 2.5 MB at the 90th percentile and 35 MB at most | The same measure |
| The threads of 5 turns or more were measured: about 15% of the threads. There, the last turn holds 1.6% of the bytes at the median and 10% at the 90th percentile. The last turn is 18 KB at the median and 100 KB at the 90th percentile | The same measure |
| In that store, 99% of the threads are settled (out of the active list) | The same measure |
| bun:sqlite 1.4.3 on a test Mac runs an FTS5 table with the trigram tokenizer and its `snippet()` function | Run on 2026-12-21. The tokenizer and the function: [SQLite FTS5](https://www.sqlite.org/fts5.html), read through Context7 |

The products that this round cites, read on 2026-12-21 from their public sources:

| Product | What it does | Source |
|---|---|---|
| Codex app-server | `thread/resume` takes `initialTurnsPage`, newest first. `thread/turns/list` and `thread/items/list` page back with an opaque cursor. `thread/list` takes `archived`: true gives only archived threads, false or none gives the others. A `Thread` has a `preview` and a `status` with the flags `waitingOnApproval` and `waitingOnUserInput`. `ThreadReadState` keeps the first unread turn on the server, with a revision. `thread/search` gives a thread and a snippet | `codex-rs/app-server-protocol/src/protocol/v2/thread.rs` and `thread_data.rs` in [openai/codex](https://github.com/openai/codex) |
| T3 Code | The detail snapshot is a window of turn items with `historyCursor` and `hasMoreHistory`. A newest turn that is too long gives its prompt and its latest rows. The thread shell carries `latestVisibleMessage`, `status`, `pendingRuntimeRequest`, `latestRunStopRequested`, `lastError`, `usageLimitResetAt` and `lastVisitedAt`. The client picks the status pill from these fields (`resolveThreadStatusPill`). `lastVisitedAt` is on the server and wins over a local mark. A stop holds a reason, such as "Stopped by user". Archived threads come in their own array. Server search gives a 240-character snippet | `packages/contracts/src/orchestrationV2.ts`, `orchestrationV2ShellWire.ts`, `threadSearch.ts` and `apps/web/src/components/Sidebar.logic.ts` in [pingdotgg/t3code](https://github.com/pingdotgg/t3code) |
| OpenCode | Messages page with `limit`, `order` and an opaque cursor. A tool output over 2,000 lines or 50 KiB is cut, and the whole output goes to a file (`truncated`, `outputPath`). The session list takes `archived`, and with none it gives both. An FTS search of messages gives a 120-character snippet. `POST /api/session` takes an optional `agent`, `model` and `permissions` | `packages/core/src/` in [anomalyco/opencode](https://github.com/anomalyco/opencode) (`tool-output.ts`, `session/search.ts`, the API docs of the session) |
| Happy | Messages page by the whole number `seq`: `before_seq` or `after_seq`, 1 to 500, 100 by default, with `hasMore` | `packages/happy-server/sources/app/api/routes/v3SessionRoutes.ts` in [slopus/happy](https://github.com/slopus/happy) |
| Claude Code | A Bash output stays inline up to about 30,000 characters. Over that, the result is a file path and a preview. The desktop app leaves archived sessions out of its list and has an Archived tab | [tools reference](https://code.claude.com/docs/en/tools-reference), [desktop](https://code.claude.com/docs/en/desktop) |

Not searched in this round: Conductor, Vibe Kanban, Zed, Superset, Emdash and Orca. Not found: the paging, the seen mark and the search of Claude Code, and the seen mark of Happy and OpenCode. Not verified: where T3 Code works out `hasUnseenCompletion`.

### 5.13 The tail read and the `gap` frame

This section makes the tail read of section 5.4 exact. The owner picked whole turns (section 6, the picks of the second round, question 7.3). An app opens a thread with the last 2 turns, and loads older turns 5 at a time.

- A turn start is the first entry of each `turn` id, in `seq` order. It is the `user.message` of the turn, or the `run.start` of a resumed turn.
- `tail=<n>` is a whole number from 0. The source sends `gap` first. Then it sends each entry from the start of the turn `n` turns before the last one. Then it sends `live`. `tail=0` is the last turn.
- `gap` is `{ type: "gap", before, turns }`, with no `id:`. `before` is the cursor of the entry before the first entry that the stream sends. `turns` is the count of turn starts before that entry. An app gives `before` to the first history page (section 5.14) and can say "12 earlier turns".
- No `gap` comes when the tail reaches `seq` 1. Then the stream is the whole log, as with no cursor.
- A cursor wins over `tail`. With `after=` or `Last-Event-ID`, the source sends the entries after the cursor and no `gap`. A browser sends `Last-Event-ID` on its own when it connects again, so a dropped tail stream continues and does not jump.
- After a `reset` (a new log id), the source sends the tail of the new log, with its own `gap`.
- A turn that is longer than the budget of a page (section 5.14) still comes whole in the tail. The tail is the open view, and a turn is the unit of the view. The 90th percentile of a last turn is 100 KB (section 5.12).
- A stopped turn ends after the next turn starts (thread screens spec section 2). So a tail can hold an `approval.update` or a `result` of a turn whose start is before the `gap`. The reader keeps them under their turn, by `seq`. A history page that loads that turn puts its start before them.
- The entries before the first turn, such as `thread.start`, come only with a history page that reaches `seq` 1. The title, the place, the provider and the model are in the summary.
- A source that does not know `tail` sends the whole log with no `gap`. The reader of today already takes "no `gap`" as "the whole log" (`followTail`).
- An app opens a thread view with `tail=1`: the last turn and the one before it. The tail streams of the waiting rows keep `tail=0`. The hub copy spec reads `tail=1` for the phone already (its section 5.12).

### 5.14 The history pages

A page holds whole turns too, with a stop at 1,000,000 bytes (question 7.3).

- `GET /v1/threads/:thread/history?before=<cursor>&turns=<n>`. `turns` is 1 to 20, and 5 when left out.
- The answer is `{ entries, before, turns }`. `entries` are in the shape of `entrySchema` (`{ seq, at, turn?, event }`), in `seq` order, up to and including the entry of the cursor. `before` is the cursor of the entry before the first entry of the page, or null when the page starts at `seq` 1. `turns` is the count of turn starts before the page.
- A page is a range of `seq` with no hole: from the start of the turn `n` turns back to the cursor. It holds each entry in that range, the late entries of an older turn too.
- A page stops at a turn start once it passes 1,000,000 bytes, the size of a batch of the line. It always holds at least one turn start, or the entries from the last start to the cursor. A cursor that falls inside a turn gives the rest of that turn as the first part of the page. That rest counts as one of the `n` turns.
- A page that reaches `seq` 1 holds the entries before the first turn.
- A cursor of another log answers `cursor_invalid` (400). The stream of the thread has sent `reset` then, and the app reads its tail again.
- The hub answers from its copy, through the index of turn starts (hub copy spec section 5.5).
- A page is plain JSON, not a stream. An app loads it when the owner scrolls to the top of the view, and holds the pages in memory while the view is open. A view that opens at an older entry (a hit of the search, or the kept place) reads pages of 20 turns back to it, and draws them in parts of about 300 KB, not page by page.

### 5.15 The size limit of an entry

The owner picked 64 KiB, cut with a mark, and the whole value kept in a file of the runner (section 6, the picks of the second round, question 7.4).

- The limit: 65,536 bytes of the JSON of one event, in UTF-8. The runner checks each event before it appends it.
- Over the limit, the runner cuts the longest string of the event, then the next one, until the event fits. A cut keeps the start and the end of the string, 6 parts to 1, with one line between them: `[… 412 KB cut …]`. The first cut keeps at most the first 48 KiB and the last 8 KiB, and at most the room that the other strings leave whole. When the event still does not fit, the next cut keeps only the room that is left, and at least 1 KiB. A cut never splits a character. The runner cuts at most 64 strings of one event: each cut writes a file before the entry, so the cap bounds the file writes of one event. It skips a cut whose cut string and cut entry are not smaller than the whole string, because that cut would make the event larger.
- A string under 1 KiB is never cut. An event that still does not fit after each longer string is cut goes into the log as it is. The schema does not refuse it (see below).
- The event gets `cut`: a list of `{ path, bytes, file }`. `path` is the place of the string in the event, as a list of keys and indexes (`["output"]`, `["input", "edits", 3, "new_string"]`). `bytes` is the size of the whole string. `file` is the id of the whole string in the file store of the runner (runner spec section 5.9). That store names a file by the hash of its content. A reader gets it with `GET /v1/attachments/:id`. `file` is null when the store refuses the string, which is over its limit of 50 MiB, or when the write fails (a full disk, for example). The runner logs the error and keeps the event with its cut.
- An event that nests objects and arrays more than 1,000 levels deep, or that JSON cannot write (a BigInt, a cycle), is not stored. `JSON.stringify` of Bun throws at about 40,000 levels, and less where the stack is already deep, so such an event would stop the writes of the thread. 1,000 is the margin. The runner logs it and drops it, and the rest of the batch goes on. A `result` is never dropped: a small error result stands in for it, with the reasons, the text and the spend of the one it replaces, so the turn ends. An `approval` or a `question` is refused: the owner never sees it, and the driver gives the agent a deny (or an empty answer) with the reason. The turn goes on, except under an ACP agent that offers no reject-once option: then the driver answers `cancelled`, and the agent ends the turn.
- The runner holds each such file for its thread in the same transaction as the entry. So the sweep of the store never removes it, and a `thread.delete` releases it.
- A screen shows the cut text with "Show the whole output", which reads the file. A reader that does not know `cut` shows the text with the cut line in it.
- In practice three strings get long. They are the `output` of `tool.result`, the `input` of `tool.input` (a call that writes a whole file) and the text of `step.end`.
- A command over the limit is refused, not cut. A `message.send` or a `thread.create` whose `user.message` would be over 64 KiB gets `message_too_large`. The text, the notes and the attachment references all count, plus a margin of 1 KiB for the fields that the runner adds (`messageFits`). The app checks the size before it sends, and offers to send the text as a file. The words of the owner are never cut.
- The messages that wait in one thread have a limit together, 2 MiB of JSON, because each state carries the whole queue in one frame of the line. A `message.send` that would wait over it gets `queue_full` ([issue 19](issues/19-queue-total-cap.md)). A message that waits is never dropped or cut.
- A delta has no limit. The entry at its end is cut.
- The schema does not refuse a larger entry. A runner of today can hold one, and a copy holds the log as it is (rule 4). A batch of the line holds one such entry alone.
- With the limit, a batch of 1,000,000 bytes holds at least 15 entries. The data of section 5.12: with no image, about 0.02% of the items of a real store are over 64 KiB. An image never enters an entry: a `tool.result` keeps text only, and other blocks show as a type name (`ToolResultEvent`).

### 5.16 The seen mark

The owner picked a mark that the runner and the hub keep in step over the line (section 6, the picks of the second round, question 7.5). This section makes the last items of section 5.8 exact.

- The mark is the `seq` of the last entry that the owner saw in a thread. It only grows.
- `PUT /v1/threads/:thread/seen` with `{ seq }`, a whole number from 0. The answer is 200 with `{ seq }`, the mark that the source holds after the write: the larger of the two. A `seq` past the last entry is lowered to the last entry.
- The runner keeps the mark in its store (`seen_seq` on the `threads` row). The hub keeps it in `thread_seen` (hub copy spec section 5.5).
- The summary carries it as `seenSeq` (section 5.17). A write that raises it sends the summary again on the list stream, so each app of the source sees it.
- The line carries it both ways. A new frame, `seen`, is `{ type, thread, seq }`. The runner sends it when its mark grows. The hub sends it when a device raises the mark on the hub. Each side keeps the larger. After a connect, the `index` carries `seenSeq` in each summary, and the hub sends `seen` for each thread whose mark is larger on the hub. The larger number wins in any order, so a drop or a repeat loses nothing.
- A side limits only a write of its own devices, by the last entry that it holds. The hub limits a write of a client of the hub (the phone) by the last `seq` of its copy. The hub does not limit a `seen` frame or the `seenSeq` of an `index` from the runner: the runner limited it already, and the copy of the hub can lag the log. The runner keeps the larger of its mark and a `seen` frame of the hub.
- A mark is not an entry (rule 1). It is not history, and a write needs no turn and no Mac that is awake.
- An app writes the mark when the owner sees the end of a thread. Then the view is open, the window has focus and the last entry is in view. The Mac app also asks the shell for the last input of the owner (desktop shell spec 5.1). It writes the mark at the first input after the entry came, because an owner with no input since can have left just before it. Its own lists show the thread as seen at once. A browser cannot ask, so it writes the mark at once. It writes at most once each 2s for each thread.
- Until that input the Mac app writes `{ seq, quiet: { window, ms } }`. This moves no mark. It says that the owner of this computer made no input since `seq` came, and counts as away after `ms`. The runner holds the push of the thread that long, plus the time that it gives a window to write a mark. 0 says that the owner is away now.
- The runner can append a `user.message` of the owner (no `from`, or a `from` of a device). Then it raises the mark to the `seq` of that message. The owner wrote it, so it is not new.
- The end of a quiet run raises the mark to the end of the log, when the mark covers all that came before the run (automations spec 5.7). The end of a turn that opened only for the card of a sub-agent does the same (more drivers spec 5.5).
- An app keeps the local mark of today as a fallback, and takes the larger of the local mark and `seenSeq`.
- A mark that goes back ("Mark as unread") is out of scope (section 10). Codex and T3 Code allow it on one server. Two stores that only grow cannot.

### 5.17 The summary facts

The owner picked six flat fields that the source works out (section 6, the picks of the second round, question 7.7). They join `threadSummarySchema` as optional fields. They carry what a row needs from the log, so a row with no stream says the right thing. Their names are those of `chat/client/threads/gaps.ts`, which the screens and the hub copy spec use now.

| Field | Shape | Meaning |
|---|---|---|
| `seenSeq` | A whole number from 0 | The seen mark (section 5.16). State of the reader, not a fact of the log (see below) |
| `stateSince` | ms | When the state took its name now, on the clock of the runner |
| `latestEvent` | `{ kind, ... }`, or null | The latest event of the thread, as a kind and its values. Each app words the line (see below) |
| `lastResult` | `{ turn, status, subtype, at, cutAt?, cancelled?, cause?, quiet? }`, or null | The last `result`. `cutAt` is the time that the work of its turn ended, when a restart of the runner cut it: its `at` is then the time of the next start (thread screens spec 5.9). `quiet` is true when its turn ended a quiet run (automations spec 5.7). A turn that opened only for the card of a sub-agent and ended well is never the last `result` here: it changes none of these facts (more drivers spec 5.5). `cancelled` is true when its turn has a `run.cancel`, and `cause` is the cause of that cancel (section 5.19) |
| `lastCardAnswer` | `{ answer, toolName }`, or null | The last answer of the owner to an approval in the turn of the last `result`. It holds `approve` or `deny`, and the tool of the card |
| `limit` | `{ window, resetsAt }`, or null | The last `rate_limit.sample` with the status `rejected` in the turn of the last `result`. Null when that `result` has the status `success`: no limit stopped the turn |
| `reason` | A string, optional | Why a `failed` thread cannot run: its provider is gone. No turn failed. A thread that failed in a turn or by a host stop leaves it out |
| `spent` | `{ usd, steps }`, optional | What the whole thread spent: the sum of `queryCostUsd` of each `cost`, and the count of steps. `usd` is null when the log holds no `cost` (see below) |

- Null means that the log holds none. A missing field means that the source does not say. A reader treats a missing field as today: the fallback of desktop shell spec section 5.24.
- An unfamiliar `answer` reads as absent, as the values of the pull request view do (section 5.8).
- One pure function in `chat/protocol`, `summaryFacts(facts, entry)`, folds each new entry into the four facts of the log: `latestEvent`, `lastResult`, `lastCardAnswer` and `limit`. The runner and the hub copy both run it, so the phone list and the Mac list agree. The function moves from the reducers of `chat/client` that the screens use now. The runner imports only `chat/protocol`.
- `stateSince` is not folded from entries. The runner sets it from the state change, on its own clock, when the state name changes. It keeps it in its own columns, `state_name` and `state_since` on the `threads` row, so a restart that keeps the state name keeps the time. The runner needs the stored name: the state is not an entry, so at a restart only the stored name tells whether the name changed. Until the restart rule ran, the runner gives the stored time: before it, a turn that the restart cut reads idle. A host that stopped shows `failed`, with the time that it stopped. The `state` frame of the line carries it as `since`, so the hub shows the time of the runner and not the time that the frame came. The hub refuses a `since` that is not a safe whole number (`copy_entry_time_invalid`) and keeps the line open, as for the `at` of an entry.
- Five fields add about 300 bytes to a summary. `latestEvent` adds about 360 bytes for plain text, and at most about 1 KB. So the six fields add at most about 1.3 KB. A summary goes out again only when a field changes (`runner/core/list.ts`).
- The worktree fields (`worktree: { changed, ahead, removed }`) are the runner spec second round (its section 5.15).

**`spent` is the spend of the whole log** (issue 16). A view that holds a tail (section 5.13) holds only its last turns, so a sum of the log in the view is not the spend of the thread.

- The same fold, `summaryFacts`, counts it, so the runner, the hub copy and the panel agree. The runner folds each log at load in any case (version 8 of its store), so it needs no column and no new schema version.
- `usd` sums `cost.queryCostUsd`. The `totalCostUsd` of a `result` is a running total of the session (`chat/server/mapper.ts`), so a sum of it counts each cost again. A driver that writes no `cost` (the ACP and Codex drivers today) gives null.
- A step counts as the fold of a turn shows it (`threadTurns` of `chat/client`): each call of the agent but the call of a question card, and each thinking step with text. A text is the answer or a note, and a step of a subagent belongs to its call, so neither counts.
- The panel shows Spent from this field whenever the summary has it. A source with no `spent` gets the same fold of the log in the view, once the log reaches `seq` 1.
- The hub keeps it in the `gaps` of its copy, with the four facts. A copy that no batch reached since the hub began to fold the spend keeps the `spent` of the runner.

**`seenSeq` is state of the reader.** The four fields of `summaryFacts` are facts of the log: two sources with the same log give the same values. `stateSince` is state of the runner, which the hub copies. `seenSeq` is neither. It is the seen mark of section 5.16, which the owner writes from a device.

- `summaryFacts` does not make it. Each source puts its own stored mark in its summaries: the runner its `seen_seq`, the hub its row of `thread_seen` (hub copy spec section 5.5).
- With the line open, each side takes the larger mark of each `seen` frame (section 5.16). So the two summaries hold the same value, at most one frame later.
- While the line is down, the two values can differ. The runner holds the marks of the Mac, and the hub holds the marks of the phone. An app that reads both sources takes the larger of the two and of its local mark. The push of the hub reads only the mark of the hub. So a failure that the owner saw on the Mac while the line was down can still give a push. When the line opens again, the `index` and the `seen` frames bring both sides to the larger mark.
- A source with no seen path leaves `seenSeq` out. 0 means that the owner saw no entry. The mark is never past the `seq` of the summary.
- A change of the mark sends the summary again on the list stream. It adds no entry to the log, and it does not move the cursor of the log.

**`latestEvent` is a kind and its values.** The source picks the latest event. Each app words the line, with the words of the step lines of its thread view. This is a reversible pick of this round (section 6).

- `latestEvent` comes from the last entry of a set of types, in `seq` order. Each type gives one kind:

  | Kind | From | Values |
  |---|---|---|
  | `message` | `user.message` | `text`: its first line |
  | `text` | `step.end` with text | `text`: the first line of the text |
  | `tool` | `tool.input` and `tool.start` | `tool`: the tool name. `arg`: the argument of its step line (`stepArgument`), or null. `does`: what a command does (`CallKind`), for a call of Bash only |
  | `approval` | `approval` | `tool`: the tool of the card. `arg`: the argument of its step line, or null. `does`: as for `tool` |
  | `answer` | `approval.update` | `state`: the state of the card. `asked`: the words of the card for its answer (`askedWords`), or null. `tool`, `arg`, `does`: as for `approval` |
  | `question` | `question` | `text`: the first question |
  | `result` | `result` | `status` and `subtype` of the `result` |

- A `result` with the status `success` gives the `text` kind of the last text step of its turn since the `result` before it, when it has one: the start of the last reply of the agent. So a done row reads "Done 1h · Fixed the login test", as the thread lists of ChatGPT, Claude and Codex and the preview of each chat app show the last reply. "Done" is the state label only. A `result` with another status, or with no text step before it, gives the `result` kind, so a failed or a cut turn keeps the line of its end. The silent end of a turn that opened only for the card of a sub-agent gives the event from before that turn back (more drivers spec 5.5).

- Each text value is one line, with no line break, and at most 160 characters (UTF-16 code units, the `length` of a string). The source cuts a longer value between two characters and adds `…`. A kind has at most three text values, and a code unit is at most 3 bytes in UTF-8. So the field is about 560 bytes for plain text, and at most about 1.6 KB.
- `toolArgument` moves from `chat/client/steps.ts` to `chat/protocol`, with `stepArgument`: the field of a built-in tool (the command of Bash, the path of Read, the pattern of Grep, the subagent and the task of Agent), the files of a Codex change of several files ("src/a.ts and 2 more"), else `toolArgument`. The runner and the step lines both read `stepArgument`, so a row names the argument of its step.
- `arg` of a command is its first line, without the `cd` in front, and cut. So the source also classifies the command and sends `does`: "read", "search", "list", "edit", "delete" or "run". It reads the first 16,384 characters with the function of the step lines (`classifyCall` of `chat/protocol`) and the folder of the place of the thread, so a row and its step line say one verb. A reader words `arg` alone when `does` is absent or not known. A thread with no folder of a place can still differ: its step lines read the folder from the `cd` of its commands.
- Of several calls that have not ended, `latestEvent` is the newest one that runs (its `tool.start` came), and not one that waits behind it. So the row names the command of the live row of the thread. When a call ends and an older one still runs, the row goes back to that one, but not to an Agent call. An agent with no `tool.start` gives the call of its last `tool.input`.
- While a card waits, `latestEvent` is the newest card that waits, an approval or a question. A second call of the agent beside it, a text or a message changes nothing. After the last answer, a question keeps its line, an approved card gives the `tool` kind of its call, which now runs. Each other state gives the `answer` kind, because the call does not run: "Denied: delete rm -rf build", with the words of the line in the thread.
- A reader maps a kind that it does not know to absent. The row then shows the title, as with no field (rule 7). The schema keeps such a value as it came, so a hub that stores the summary keeps it. A later round can add a kind.
- A text value is plain text, as the message list of a chat app shows a preview. The source takes the first line of words, outside any code block, and drops its inline markdown marks before the cut (`plainLine`): the mark of a heading, a list or a quote, links, bold, strikes and the backticks of a code span. The text of a code span stays as it came. A mark with no pair stays (`2 ** 3`), and a word in double underscores is a name (`__init__`), not bold. The source reads at most the first 2048 characters of that line.
- A text step of code alone gives no `latestEvent`: it has no words to show. The row keeps its last event, or the line of the `result`. A message or a question of code alone gives an empty `text`.
- The app words each kind with the function that words its step lines (`chat/client`). The push of the hub uses the same function. So a change of words needs no new runner, and a row and its thread view never differ.

### 5.18 The "needs you" mark

The owner picked the rule of the screens, on the summary alone (section 6, the picks of the second round, question 7.8). The rule reads the summary facts of section 5.17.

- `needsYou` is true when `needsYouOf(summary)` is true. `needsYouOf` is one pure function in `chat/protocol`: `ownerOf` of the thread screens spec (its section 5.8) on the summary alone gives `you`. That is:
  - the state is `waiting`,
  - or a cut turn waits: the `subtype` of `lastResult` is `runner_restart_approval`, `runner_restart_limit` or `runner_restart_setting`, and no turn runs,
  - or a limit stopped the last turn and still holds: `limit` is not null, its `resetsAt` is null or after the time now, and no turn runs. The caller passes the time now with the seen mark, and counts again at `resetsAt`, as the app does (thread screens spec section 5.8),
  - or the last turn failed (`turnFailed`), and `workSeq`, or `seq` with none, is past `seenSeq`,
  - or an open pull request has a failed check that no agent fixes, and the state is `idle` or `failed`. A running turn gives the agent (thread screens spec section 5.8). A last turn that ended with the status `error` after the owner denied its card gives "Stopped" first, so it does not need the owner.
- `needsYouOf(summary, seen)` takes the seen mark as an input. The source passes its own `seenSeq`. The app passes the larger of `seenSeq` and its local mark, as `ownerOf` does. With the `seen` frame of section 5.16, the runner and the hub hold the same mark once the line is open.
- A snooze stays with the app (section 10). The app takes a snoozed thread out of its count.
- The app runs `ownerOf` with the larger seen mark and the stream when it has one. The mark on the wire serves a reader that runs no `ownerOf`. Such readers are the push of the hub (hub copy spec section 5.11), a list on the hub and an older app.
- `ownerOf` in `chat/client` calls `needsYouOf` for its summary part. For the same mark, the two agree. The mark on the wire can differ from the row of an app that holds a larger local mark, or while the line is down (section 5.17).

### 5.19 The cause of a `run.cancel`

Reversible: an optional field (rule 7).

- `run.cancel` gets an optional `cause`: `stop` (a `turn.cancel`) or `send_now` (a `message.send` with `how: "interrupt"`). The name is not `from`, which `run.cancel` holds already for the state of the run.
- A reader maps a value that it does not know to `unknown`. A `run.cancel` with no `cause` is from a runner of today.
- A stop by a tool of another thread is `stop`. The tools for threads spec can add who stopped it.
- The screens use it (thread screens spec section 5.3, the stop line). After a stop, they show "You stopped this turn." After a "Send now", they show no line, because the next turn shows.
- T3 Code keeps a reason on each stop. Codex and OpenCode keep only "interrupted" (section 5.12).

### 5.20 A `thread.create` with no mode

Reversible: an optional field (rule 7).

- `permissionMode` of `thread.create` becomes optional. With none, the runner takes the `defaultMode` of the provider (`GET /v1/providers`).
- `thread.start` always holds the mode that the runner took. So each reader sees the real mode.
- A runner of today refuses a `thread.create` with no mode (`command_invalid`). The app on the Mac ships with its runner. A command from the phone waits in the mailbox, and a refusal shows there with its reason (section 5.6).
- Codex and OpenCode take a new thread with no mode. T3 Code requires both of its modes (section 5.12).

### 5.21 Archived threads in the list

The owner picked "not by default" (section 6, the picks of the second round, question 7.9).

- `GET /v1/threads` and `GET /v1/threads/events` take `archived`: `exclude` (the default) or `only`. Another value answers 400 `query_invalid`.
- With no cursor, the page and the stream give only the threads that match the value.
- After a cursor, the stream gives each change after it, of each thread. A reader drops a summary that does not match its value. So a thread that the owner archives gets one more `thread` frame with `archived: true`, and a reader with `exclude` drops it. A thread that the owner takes out of the archive comes back as a `thread` frame. With `only`, the list mirrors it.
- Why each change: the list keeps only the last change of each thread. When an archived thread changes again, its archive change is gone. A stream that sent only the archive change would leave the thread in the list of a reader that was away.
- The Archived view of the desktop shell reads `archived=only` (desktop shell spec section 5.17).
- The cursor of the list stream is the same for both values. A reader that changes the value starts from no cursor.
- This changes what a reader of today gets with no parameter. The only such reader is the app of this repository, and its Archived view moves to `archived=only` in the same issue.
- The tools of a thread (`runner/tools/read.ts`, `scope: all`) read the core, not this path, so they still list archived threads.

### 5.22 A search of log text

Reversible: a new path. A reader that does not know it never calls it, and the index is a cache that the runner can drop and build again.

- `GET /v1/search?q=<text>`: the threads whose log text holds the words, the thread with the newest match first, at most 50. There is no cursor: past 50, the palette says "Refine your search". `q` is 1 to 200 characters. Another length answers 400 `query_invalid`.
- An entry matches when it holds each word of `q`, in any order. A part of a word matches. Case does not count, and an accent does. A trigram index finds no word with fewer than 3 characters ([SQLite FTS5](https://www.sqlite.org/fts5.html), the trigram tokenizer, read through Context7 on 2026-12-21). So a shorter word only filters what the longer ones found, and a `q` of 1 or 2 characters finds only titles of archived threads.
- The search covers the archived threads too. The default list leaves them out (section 5.21), so the answer carries their summaries.
- The answer is `{ hits, archived, more }`. A hit is `{ thread, seq, at, snippet }`: the newest entry of the thread that matches, its time, and up to 240 characters around the match. `archived` holds the summary of each archived thread that a hit names or that the words find by its title, its first message or its facts. `more` is true when more than 50 threads match.
- The newest match comes first, not the best one. A rank (`bm25`) reads each match of the index, and took 231ms for "the" in 200,000 entries. The runner is one process for all threads, so a search must not hold it (issue 14, "Measured cost").
- The runner reads 50,000 matches at most, from the thread that started last to the first one. Past them, `more` is true. So a word in more entries than that can miss an old thread, and one more word finds it.
- The text is that of `user.message`, of `steer`, of the text of `step.end` and of `question`. Tool output is not in it: it is large, and a search of it finds noise. Thinking is not in it: it is not a message. The title is in the index for the search tool of an agent. The palette finds a title in the summaries.
- The runner keeps an FTS5 table with the trigram tokenizer. It adds each entry of those types at append time. The hub index is the hub copy spec.
- A source with no such path answers `path_unknown`. The palette then searches only the summaries, as today (desktop shell spec section 5.11).
- T3 Code and Codex search the text on the server and give a snippet. OpenCode has an FTS search of messages. Claude Code searches session names only (section 5.12).

### 5.23 What the second round asks of other specs

- **The hub copy spec.** Its section 5.6 fills the four facts of the log with `summaryFacts` from `chat/protocol`, not from `chat/client`. It puts `seenSeq` from its own `thread_seen` row, and `stateSince` from the `since` of the `state` frame. Its push words `latestEvent` by its kind, with the same function as the app (section 5.17). Its section 5.5 serves the tail read and the history pages from an index on the `turn` column, which finds the turn starts of section 5.13. The line carries the `seen` frame of section 5.16. Its push keys on `needsYou` by the rule of section 5.18, not on the state `failed`. Its list takes `archived`. The file of each `cut` goes to the hub as the files of a message do (hub copy issue 10). Each one was a change to a hub copy issue that was not built when this round was approved (PR 537).
- **The notes spec.** Its cap of 512 KB for the notes of one message follows the entry limit (its own rule): the whole `user.message` fits in 64 KiB (section 5.15).
- **The desktop shell spec and the thread screens spec.** Each gap of their sections 5.24 and 5.14 that names the protocol spec for these parts closes when its issue lands. The rows read `needsYou` through `ownerOf`, which does not change for a screen.
- **The runner spec.** The store gets `seen_seq`, `state_name` and `state_since` on `threads`, and the FTS table. `state_name` holds the name that `state_since` belongs to (section 5.17). The size limit needs its file store (runner spec section 5.9).

### 5.24 Done when, second round

1. A thread of 30 turns opens on the Mac with `tail=1`: the stream sends `gap`, the last two turns and `live`. A test of the thread log (`chat/client/thread-log.ts`) on the fake source loads the pages back to `seq` 1, and its turns equal the turns of the whole log.
2. A tail stream that drops continues from its cursor and sends no second `gap`.
3. A runner test appends a `tool.result` of 300 KiB. The entry is at most 64 KiB, holds `cut`, and the file holds the whole output.
4. A seen write on the hub reaches the runner over the line, and a seen write on the runner reaches the hub. The larger mark wins on both sides, in any order.
5. A row with no stream shows "A cut turn waits", "Stopped" and "A limit stopped the turn" from the summary alone.
6. `needsYou` on the summary equals `ownerOf` of the summary for each fixture summary.
7. The default list leaves out archived threads, and the Archived view lists them.
8. Each new field and frame has fixtures in `tests/fixtures/protocol/`, and a reader of today skips each one.
9. `bun preflight` passes.

### 5.25 The file list of a thread

Reversible: a new path. A reader that does not know it never calls it, and the runner keeps no state for it past 10s. The picks are in decision 0019.

- `GET /v1/threads/:thread/files?q=<text>`: the best files and folders of the thread's folder for `q`, for the @ list of the composer (thread screens spec section 5.17). The answer is `{ files, truncated }`. A row is `{ path, kind }`: the path from the folder, with `/` between the parts, and `file` or `folder`. At most 50 rows, best first.
- `q` is 0 to 200 characters, with no control character. Another `q` answers 400 `query_invalid`. An empty `q` gives the first 50 rows in path order. An unknown thread answers 404 `thread_unknown`.
- The folder is the folder of the thread's place, at its real path. A thread with no place folder, or whose folder is gone, gets an empty list. The home folder of such a thread is not listed.
- The list holds the files that git does not ignore: `git ls-files -z --cached --others --exclude-standard --deduplicate`. A folder that is in no work tree gets the same walk with an empty repository of the runner, so its `.gitignore` still counts. A tracked file that is gone from the disk is not listed. A folder row comes from the paths below it.
- git runs with the safe config of the runner (`SAFE_CONFIG`) and no trace2 target (`NO_TRACE`). An agent can write `.git/config`, so the list runs no file system monitor, hook or trace2 target of it.
- git never goes into a link: it lists a link as one path. The runner keeps a link only when its real path is inside the real folder, with no `.git` part in any case, and is a file or a folder. The row has the kind of the target. A path whose folder is not at its own real path is not listed.
- The runner first strips one trailing `/` from each path of git: git ends a nested repository that it does not go into with `/`. Then it drops each path with an empty, `.`, `..` or `.git` part, in any case: an index that git did not write can hold such paths, and git lists them. It also drops a path with a control or format character (`\p{Cc}`, `\p{Cf}`), such as a right-to-left override, and a path longer than 4096 UTF-16 units (`FILE_PATH_MAX`).
- At most 25,000 paths, 8 MiB of git output and 5s. Past a limit, the runner stops git, and the answer says `truncated: true`, with rows from the part that git listed. After 5s the list is empty.
- The runner keeps one list of each folder for 10s. Two reads in the 10s share one git run.
- The runner ranks the rows with fuzzysort 4.0.2 by the path. The web bundle does not grow, and each app gets the same rows.
- A pick puts the path in the message as text, so no message of the protocol changes. The hub path is the phone PR. Until then, the hub has no such path. The app takes a 404 as an empty list, and shows only threads.
- Claude Code, Codex, T3 Code, Zed and Cursor all leave out git-ignored files by default. Only T3 Code states a rule for links, and this is that rule (decision 0019).

### 5.26 The own folder of a thread

Reversible: a new path ([threads with no folder](../no-folder-threads/spec.md), section 4.3).

- `GET /v1/threads/:thread/home` answers `{ home: { path, files, more? } }`, or `{ home: null }` for a thread that has none. An unknown thread answers 404 `thread_unknown`.
- `files` counts the files in the folder and below it. The runner follows no link, and a link is no file. It stops at 10,000 files and says `more: true`.
- A hub sends `home.ask` down the line of the runner, only to a runner that names the feature `thread.home` in its `hello`, and waits 5s at most. With no line, or an older runner, `home` is null.
- A source that does not know the path answers 404. The app then shows no folder and no error.

### 5.27 The composer of a thread that does not exist yet

Reversible: three new paths and three optional fields. The new thread page has no `session` frame, so it reads here what a thread reads from its state.

- `attachments` of an entry of `GET /v1/providers` has the shape of `can.attachments`: the files that a thread of the provider takes, or `false`. An older runner leaves it out. The app then takes each file, and the runner checks it.
- `GET /v1/folder-files?folder=&q=` answers as section 5.25, for a folder. An empty or missing `folder` answers 400 `query_invalid`.
- `GET /v1/folder-commands?provider=&folder=` answers `{ commands }`: the last slash commands of the provider in the folder, from the memory of the runner. The list is empty until a thread of the provider ran there after the start of the runner. With no `folder`, it is the list of a thread with no folder.
- `GET /v1/folder-branch?folder=` answers `{ branch }`: the branch of the checkout, the base of a new worktree, the branches that it can start from, why no worktree can start, and `working`, the count of the threads that work in the checkout now. A thread works while a turn runs or waits for the owner, or while a background task runs. An idle or archived thread does not count, and neither does a thread in another worktree or in a repository inside this one. The list has the 1,000 branches with the newest commit, and always the current and the default one. The runner runs local git reads only, with no fetch. A git that does not read the checkout answers 503 `branch_failed`, never a null `branch`. A list that fails does not fail the read. When git cannot sort it by date (one branch points to a missing object), it comes in the order of the names. When git gives no list at all, it has the current branch alone. An empty or missing `folder` answers 400 `query_invalid`. The door serves this path too, so the page of another machine has it.
- `thread.create` takes an optional `expects`: what the branch chip showed at the press of Send. `picked` says that the owner picked the place, and `branch` is the branch name on the chip, left out when it showed none. The place itself is `worktree` of the command. The runner reads the branch of the folder again as the last step, and counts the threads that work there in one step with its own start, so of two starts at the same time the second one sees the first. It refuses with `place_moved` when the checkout is on another branch, or when a place that the owner did not pick would be another one now. A picked checkout starts while another thread works there. With a new worktree, `branch` is the base branch that the chip showed. A new worktree stays one when the checkout is free again. The refusal makes no thread, no worktree and no branch. Its `branch` has the present answer of `/v1/folder-branch`, so the app needs no second read. When git gives no branch, a picked checkout starts, and each other place is refused with `git_failed`. With no `expects`, the runner checks nothing. An older runner ignores the field and starts the thread.
- A folder that the owner does not trust gives an empty list, and a `branch` of null. A folder with no git has a `branch` of null too.
- A source that does not know a path answers 404. The app then shows no file rows, no slash menu and no branch chip.

### 5.28 A new thread through the hub

Reversible: two new paths, two new frames and one feature name. A phone or a browser on the hub starts a thread on a Mac with the same `thread.create` as the app on that Mac.

- `GET /v1/runners/:id/new-thread` answers `{ facts: { providers, repositories } }`: the lists of `GET /v1/providers` and `GET /v1/repositories` of the runner, with the trust marks. An ACP agent comes without its command, and a setup script without its steps.
- The hub stores none of it. It sends `new.ask` down the line, only to a runner that names the feature `thread.new` in its `hello`, and waits 10s at most. With no line, an unknown or older runner, or an answer over 1 MB, `facts` is null.
- With `facts` null, the app offers the folders and the providers of the threads that the hub holds for the runner, as the form of an automation does. The runner checks the folder again when the command comes.
- No path of the hub sets a trust mark (runner rule 9). A folder that the owner does not trust shows "Trust it on the Mac first", and send is off. The door of a runner takes a new folder while the owner lets it (runner spec 5.11).
- A `thread.create` that waits in the mailbox has no copy yet. The hub serves the thread from the command: `GET /v1/threads/:thread` gives its summary, and `GET /v1/threads/:thread/events` gives its state, with the command in `mailbox` and no entry. When the copy comes, the same stream goes on with `reset` and the entries. When the owner takes the command back, the stream ends after 10s.
- Such a thread is not in `GET /v1/threads` until the runner makes it.
- The answer to a `thread.create` that the runner accepts comes after the first write of the copy, or after 5s. So the app that opens the thread at once finds it.

### 5.29 The icon of a repository

Reversible: three new frames, with no new version and no feature name. The hub reads no GitHub for an icon ([remove the agents in code](../remove-agents-in-code/issues/10-icon-lookup-through-the-runner.md)).

- The runner reads the icon in the folder of a thread whose place has a `repository`. For a worktree of the runner, it reads the main checkout. With more than one folder, the folder of the newest thread that can be read counts.
- git lists the tracked files of the whole checkout. The best name wins (`favicon.svg`, then `icon.svg` or `app-icon.svg`, then `logo.svg`, then the same names and `apple-touch-icon` as a PNG or an ICO), then the fewest folders. Test, fixture and vendor folders do not count. The file must be an SVG, a PNG or an ICO of at most 256 KiB. Its first bytes give the type, not its name.
- A path that leads out of the checkout through a link is never read. A link to another file of the checkout counts only when git tracks that file.
- The runner sends `icons` after the `index` of each line, and again when the SHA-256 of a file changes. It reads each repository again once an hour, and at the first thread in a new folder.
- The hub answers `icon.want` when its copy has another hash or path. So the bytes cross the network once for each content. It never asks for a repository with an upload of the owner. After the owner removes an upload, it asks again.
- `icon: null` removes the icon on the hub, unless another open runner offers one. A repository that the runner cannot read is not in the frame, and the hub keeps its icon.
- The hub takes an `icon` only for a repository that the line offered, and checks the size and the type again. It skips a bad value and keeps the line open.
- An older hub skips `icons` (rule 7) and never asks. An older runner sends none, and the hub keeps each icon that it has.
- The runner fills an empty `place.repository` from the `origin` remote of the folder, at `thread.create` and once at its start for the threads that it holds. A name that the app sent stays. A folder with no `origin` on GitHub gets no name. The `thread.start` entry of an older thread does not change: its summary has the name.

### 5.30 The plan limits of a Mac

Reversible: one optional field, with no new version, frame, path or feature name. The owner decided on 2026-12-27 that a browser and a phone show the plan usage of the Mac ([remove the agents in code](../remove-agents-in-code/issues/08-usage-from-the-runner.md)).

- The `machine` frame carries `limits`: the list of `GET /v1/limits` of the runner (more drivers spec 5.8). It holds a provider, its windows and the time of the reading, and no account name, email or token.
- The hub keeps it with the last `machine` frame, and `GET /v1/runners` gives it to a signed-in device. So the last numbers stay when the Mac is off.
- The frame schema takes any value. A reader checks each provider and each window apart (`readPlanLimits` in `chat/protocol/limits.ts`), so a value that it cannot read hides only itself and closes no line.
- The plan is of an account and not of a Mac. With more than one Mac, the newest reading of each provider counts. A removed runner does not count.
- A number is live while the line of its Mac is open and its reading is younger than 15m. Else the app shows its age ("3h ago"). The runner asks Codex again after 10m, so a younger reading is current. A window past its reset time does not show.
- After a restart of the runner, the frame has no Claude windows until the next Claude turn, as on the Mac itself.
- An older runner sends no `limits`, and an older hub gives none. The app then shows no bar and no usage line.

### 5.31 The numbers of a machine

Reversible: one new path, with no new version ([desktop shell issue 24](../desktop-shell/issues/24-numbers-on-remote-machine-cards.md)). `GET /v1/machine` says how busy the machine of a runner is now. The schema is `machineNumbersSchema` in `chat/protocol/machine.ts`:

```json
{
  "runs": 2,
  "load": { "one": 5.9, "five": 3.28, "fifteen": 1.91, "cores": 12 },
  "memory": { "used": 5993695232, "total": 17179869184 },
  "disk": { "free": 105003438080, "total": 316464824320 }
}
```

- It is not a part of `GET /v1/info`. An app reads the info at a connect and keeps it in its saved copy, and the first answer can wait 3s for the GitHub sign-in. These numbers are old after some seconds.
- `runs` is always there. The runner leaves out each other part that it cannot read in 2s. A missing part is never 0.
- `runs` counts the turns that run, also one that waits for an approval. Sizes are bytes.
- `memory.used` leaves out what the system can take back. On Linux it is `MemTotal` less `MemAvailable`, as in `free`. On macOS it is the sum of the app memory, the wired memory and the compressor from `vm_stat`, as "Memory Used" of Activity Monitor.
- `disk` is the volume of the store or of the worktrees: the one with less room. `free` is what the user of the runner can write, as "Available" in `df`.
- In a container, the load and the memory are what `/proc` says there. In LXC with lxcfs, that is the memory of the container and the load of the host. In Docker, both are those of the host. The ARC of ZFS counts as used.
- The answer holds no path, no user name and no process name. The door serves it to a paired device, as it serves the limits.
- An older runner answers 404. The app then shows no numbers.

### 5.32 The diff of a changed file

Reversible: one new path, with no new version ([review screen issue 01](../review-screen/issues/01-diff-of-a-changed-file.md)). The `changes` of a session hold the list of the changed files and no diff text. `GET /v1/threads/:thread/diff?view=uncommitted|branch&path=<path>` gives the diff of one file of that list. The schema is `fileDiffSchema` in `chat/protocol/schema.ts`:

```json
{
  "path": "src/a.ts",
  "state": "text",
  "diff": "@@ -1,2 +1,2 @@\n one\n-two\n+2\n",
  "key": "650d55255d8086fc",
  "commit": "9c55e2d3521c0b6f3f2b7a1f5f0a9e4f6d1c2b3a",
  "head": "9c55e2d3521c0b6f3f2b7a1f5f0a9e4f6d1c2b3a",
  "cut": false
}
```

- `path` is the path as the list writes it, also for a name that git quotes. A path that the list of the view does not hold answers 404 `file_unknown`. The runner compares it as text with the list, so another path never reaches git or the disk. Another `view` or an empty `path` answers 400 `query_invalid`.
- The diff is what the list counts. `uncommitted` is the work tree against `HEAD`, and a file that git does not track is all added. `branch` is the work tree against the merge-base with the base branch.
- `diff` starts at the first `@@` line, with three lines of context and no `diff --git`, `---` or `+++` line. It is empty for a change with no line: a new empty file, a new mode, or in `branch` a commit that the work tree undoes.
- `state` is `text`, `binary`, `too_large` or `unreadable`. Only `text` has a `diff`. `too_large` is a file over 8MB on one side, a change that is too long to compare, or a change whose first changed line does not fit in the limit of `cut`. The list gives the first two no counts (`uncounted`).
- `cut` is true when the diff is over 20,000 rows or 1 MiB. It then ends at a whole row, and the last `@@` line counts only the rows that show. So the text is still a valid diff.
- `from` is optional. A new file has it when the runner pairs the file with a deleted file of the same view. It is the old path as the list writes it, and the diff is then against that file ([review screen issue 09](../review-screen/issues/09-renamed-files.md)). The list still holds both files, and a request for the old path still gives the whole deleted file. The runner pairs by equal content first, then by at least 50% equal lines. One deleted file goes to one new file at most, and each file gets the same answer whichever is asked first. A moved file with no other change is `text` with an empty `diff`, also when it is binary. An answer with no `from` is a new file, or comes from an older runner.
- `key` is a short hash. Two reads with the same `key` show the same change. For `text` it covers the diff and the modes, for `binary` the bytes, and for the other two the size and the times of the file.
- `commit` is the commit that the view compares against. `head` is `HEAD` at the read. Before the first commit, both are the id of the empty tree.
- git never compares a file on disk, because a filter of the agent could run (the top of `runner/thread/change-files.ts`). The runner reads both sides and makes the hunks. The counts are those of the list. git has a rule that moves a repeated line by its indent, and the runner has not. So the mark of such a line can stand at another place than in `git diff`.
- The runner reads at most two files at one time, and the others wait in one queue. The time limit of a changes read starts when a read gets its place. A dropped request leaves the queue. A git failure answers 503 `diff_failed` with one sentence.
- An app asks for at most 4 files at one time. The door serves the path to a paired device.
- An older runner answers 404 with another code. The app then says that this source shows no diffs.

### 5.33 The web servers of a thread

Reversible: one new path, with no new version ([the details card](../thread-screens/spec.md#518-the-details-card)). `GET /v1/threads/:thread/servers` lists the web servers that run in the folder of a thread, such as the dev server that its agent started. The schema is `threadServersAnswerSchema` in `chat/protocol/thread-servers.ts`:

```json
{ "servers": [{ "port": 5173, "command": "bun run dev" }] }
```

- A server belongs to the thread by the folder that it runs in, and not by the process that started it. A dev server outlives its shell, and then its parent says nothing. A server that the owner started in an own terminal counts too.
- A folder of another thread inside this folder keeps its own servers. Two threads in the same folder both show them.
- The list holds only a port that answers `GET /` on the loopback address with a page: a status under 400, or HTML. A database or a debug port does not show. `https` is true when only https answers.
- `command` is what started the server, with no folder before the program: `bun run dev`, and not the `vite` that it ran. This holds also when the tool listens in a child process of its own.
- The answer holds a port and no address, so a page never opens an address that another machine chose. An app links the port only for a thread of its own machine.
- The runner reads the ports when an app asks, and keeps one read for 2s. Nothing runs when no card is open. An app asks again after 5s while the card shows. A page that opens with the card asks one time before its log loads.
- Not found: a server in a container, and a server that runs in another folder.
- An unknown thread answers 404 `thread_unknown`. An older runner answers 404 too. The app then shows no server.
- The door serves the path to a paired device. The commands of an agent are already in the events.

## 6. The owner's decisions

Decided in reviews on 2026-12-19:

1. The runner owns its threads, and the hub has a copy (decision 0007).
2. The wire is plain events over HTTP and SSE, with a cursor (decision 0011).
3. The hub has a mailbox, and the runner has the queue. This replaces an older line, "the queue lives on the hub".
4. The order of the build is "Mac first". This build has one test from the later steps: a second reader copies a log, and a mailbox feeds it.
5. The wire is frozen while the specs are built. Work on the chat UI goes on. A change to `chat/protocol` goes through this spec.
6. The host runner moves to rule 1 last, in a spec of its own. Until then the hub serves the host runs of today through the session seam, as now.

Decided in the review of the runner issues on 2026-12-20:

7. The summary of a thread gets its schema, `threadSummarySchema`, with the fields of section 5.8, in a protocol change of its own (decision 5). A field can be added later (rule 7), but a wrong field cannot be taken back.
8. An app sends its version in the header `Protocol-Version: <n>`. A request with no header counts as version 1 (section 5.10).

The wire option that the owner picked in the architecture review says, in its own words: "Typed events. An app reads a stream (SSE) and sends commands with HTTP POST. A runner holds one WebSocket. Add runtime schemas and a version number." The same review says: "A command carries an id, so a retry does not run twice." So the runtime schemas, the version number and the rule of one effect are part of the pick, not of this draft alone. The text of the pick also names a WebSocket for the line of the runner (question 7.1).

### The reversible picks of the second round

Each one is a pick of this draft under the owner's rule: do what most comparable products do. The owner may change each one. Each is an optional field, a new frame, a new query parameter or a new path (rule 7).

1. **The cause of a `run.cancel`** is an optional field, `cause` (section 5.19).
2. **A `thread.create` with no mode** takes the default mode of the provider (section 5.20).
3. **A search of log text** is a new path, over an index that the runner can drop and build again (section 5.22).
4. **`latestEvent` is a kind and its values, not a ready line** (section 5.17). The table below holds the options.

The form of `latestEvent` is reversible only until a source sends it. After that, a new form needs a new field name, and the old field stays for the readers of today (rule 7). So the build of issue 10 fixes it.

| Option | Who does this | For | Against |
|---|---|---|---|
| **A kind and its values, and each app words the line** (the pick) | T3 Code (`latestVisibleMessage` is `{ id, role, text, updatedAt }`, and the client picks the words and the pill) | The row and the thread view use one word function, so they never differ. A change of words needs no new runner or hub. The phone can lay out a tool name and its argument in its own way | The client type in `gaps.ts` changes from text to an object, with its fake summaries. A kind that a reader does not know falls back to the title |
| A ready line with a cap of 160 characters | Codex app-server (`preview`, a string: "usually the first user message") | The client type stays text. A reader shows it as it is | The runner and the hub must hold the words of the step lines, and an old runner keeps old words. The words of the row and of the thread view can differ |

### The owner's picks of 2026-12-21 (second round)

The second round asked the owner six questions in section 7. The owner picked all six on 2026-12-21. Other files name them as questions 7.3, 7.4, 7.5, 7.7, 7.8 and 7.9, so they keep those numbers here. Each table keeps the options and the data. The column "Who does this" names the products that do that option, with a source in section 5.12.

#### Question 7.3: the unit of the tail read and of a history page

The owner's pick: whole turns. `tail=<n>` gives the last turns, and a history page gives `turns=<n>` turns with a stop at 1,000,000 bytes. The app opens a thread with the last 2 turns, and loads older turns 5 at a time (sections 5.13 and 5.14).

The hub copy keeps an index of turn starts for the pick (hub copy spec section 5.5). A change of unit later is a new parameter, and each source must serve both.

| Option | Who does this | For | Against |
|---|---|---|---|
| **Whole turns: `tail=<n>` turns, and pages of `turns=<n>` with a byte stop** (the owner's pick) | Codex app-server (`initialTurnsPage`, and `thread/turns/list` pages by turn), T3 Code (a window of turn items, with `historyCursor`) | The view, the fold and the owner label all work by turn. No page cuts a turn in half. The last turn is 1.6% of a long thread at the median | A long turn comes whole in the tail. The last turn is 100 KB at the 90th percentile |
| A count of entries: `limit=<n>` by `seq` | Happy (`before_seq` or `after_seq`, 1 to 500), OpenCode (messages with `limit` and a cursor) | Simple on each source. The size of a page is known | A page can cut a turn in half, so the view must wait for the rest of the turn before it folds it |
| A count of bytes | No product checked | Each page is the same size on the wire | A page cuts a turn and even an entry in half. No product checked does it |

#### Question 7.7: the form of the summary facts

The owner's pick: six flat fields that the source works out: `seenSeq`, `stateSince`, `latestEvent`, `lastResult`, `lastCardAnswer` and `limit` (section 5.17).

A field on the wire stays for good (rule 7). The pick fixes six names that the client and the hub copy spec use already. A review of the pick added two rules: `seenSeq` is state of the reader, not a fact of the log, and `latestEvent` has a form and a cap (section 5.17).

| Option | Who does this | For | Against |
|---|---|---|---|
| **Six flat fields that the source works out** (the owner's pick) | T3 Code (`latestVisibleMessage`, `status`, `pendingRuntimeRequest`, `lastError` on the thread shell), Codex app-server (`preview` and `status` on a thread) | The client types them already (`gaps.ts`), and the hub copy spec plans to fill them. A field stays small. One function in `chat/protocol` keeps the runner and the hub the same | Six more optional fields on each summary: about 300 bytes, plus `latestEvent` (about 360 bytes for plain text, at most about 1 KB) |
| The last entries of the thread in the summary. Each reader works out the rest | No product found | No new rule on the source | A summary grows with each entry that it holds. Each reader must hold the rules of the screens |
| One nested object `last` with the same facts | No product checked | One field on the wire | A change of one fact sends the whole object. The client types flat fields today |

#### Question 7.4: the size limit of an entry

The owner's pick: 64 KiB. The runner cuts a larger value and keeps the whole value in a file (section 5.15).

An entry never changes after the runner wrote it (rule 5). So a cut is for good in each log and each copy, and a later limit does not bring back the cut part.

| Option | Who does this | For | Against |
|---|---|---|---|
| **64 KiB, cut, and the whole value in a file of the runner** (the owner's pick) | OpenCode (50 KiB or 2,000 lines, then the whole output goes to a file), Claude Code (about 30,000 characters, then a file path and a preview) | A batch of 1 MB holds at least 15 entries. The whole value stays in a file, so nothing is lost. With no image, about 0.02% of real items are over 64 KiB | It needs the file store of the runner (runner spec section 5.9). The whole text costs one more read |
| 256 KiB, cut, with no file | No product checked | No file store. With no image, no real item is over it: the largest is 144 KB | The middle of a longer value is lost for good. A batch of 1 MB holds only 3 such entries |
| No limit at write, and a clip on the wire with a path for the whole value | T3 Code (it keeps each item whole and clips on the wire) | The log keeps each byte | The largest real item is 1.49 MB, larger than a batch of 1 MB. Each copy holds the whole value |

Issue 06 measured 838 bytes as the largest event of the recordings. The recordings are too short to set a number, so the data of real use (section 5.12) decided.

#### Question 7.5: the seen mark outside the log

The owner's pick: a `seq` that the runner and the hub keep in step, with a `seen` frame on the line (section 5.16).

Two stores that only grow cannot give back a mark that went too far. The push of the hub reads the mark, so the pick decides which pushes the owner gets.

| Option | Who does this | For | Against |
|---|---|---|---|
| **A `seq` that the runner and the hub keep in step, with a `seen` frame on the line** (the owner's pick) | Codex app-server (one read mark for each thread on its server, `ThreadReadState`). No product checked has two stores to keep in step | Each device and the push of the hub see one mark once the line is open. A drop or a repeat loses nothing: the larger number wins | One more frame on the line. A mark that the phone writes reaches the Mac only when its line is open |
| A `seq` that each source keeps alone. The app takes the larger | No product checked | No frame | The hub pushes for a failure that the owner saw on the Mac |
| The time of the last visit | T3 Code (`lastVisitedAt` on the server, which wins over a local mark) | One field, with no `seq` | It needs one clock. The phone, the hub and the Mac each have their own |

The mark stays outside the log. A mark in the log would need a command for each view, and it would wait in the mailbox while the Mac sleeps.

#### Question 7.8: when the source sets the "needs you" mark

The owner's pick: the rule of the screens, on the summary alone (`needsYouOf`, with the seen mark, section 5.18).

The mark on the wire decides each push of the hub. A phone of an older version reads it as it is.

| Option | Who does this | For | Against |
|---|---|---|---|
| **The rule of the screens on the summary alone (`needsYouOf`, with the seen mark)** (the owner's pick) | T3 Code (the client picks its status pill from fields of the server, `resolveThreadStatusPill`) | The push of the hub, the Mac list and the phone list agree. A cut turn that waits and a limit stop get a push | It reads the summary facts of section 5.17 |
| An open card only (the state `waiting`) | Codex app-server (the flags `waitingOnApproval` and `waitingOnUserInput` on a thread) | It needs no other field | No push for a cut turn, a limit stop or a failed turn |
| The rule of today (`waiting` or `failed`) | This runner (`summaryOf` in `runner/core/core.ts`) | Built | The hub pushes for a failure that the owner saw on the Mac. It never pushes for a cut turn that waits |

#### Question 7.9: does the list give archived threads

The owner's pick: not by default. `archived=only` gives the Archived view (section 5.21).

The pick changes what a reader of today gets with no parameter. The only such reader is the app of this repository.

| Option | Who does this | For | Against |
|---|---|---|---|
| **Not by default, with `archived=only` for the Archived view** (the owner's pick) | Codex app-server (`archived` on `thread/list`: none or false gives the others), Claude Code desktop (an Archived tab) | In a real store, 99% of threads are out of the active list. The default list is about one hundredth of the full list | A reader of today with no parameter loses the archived threads |
| All threads with the archived mark, as today | OpenCode (the session list gives both when the filter is left out) | No change | The full list is about 100 times the list that the sidebar shows, and the hub sends 200 on a page |
| A separate path for archived threads | T3 Code (archived threads in an array of their own, not a path of their own) | Two lists that never mix | A second page path and a second stream for each source |

## 7. Open questions

The second round has no open question. Questions 7.1 and 7.2 of the first round stay open, each with a recommendation. The hub copy spec takes them up.

1. **The line of the runner: one WebSocket, or HTTP requests with an SSE stream?** The text of decision 0011 says that a runner holds one line that it opens. The review named a WebSocket. A WebSocket carries the live deltas in both directions on one connection. Its known flaw is a socket that died in sleep and gives no close event, and a Mac sleeps. Recommendation: a WebSocket, with `ping` and `pong`, because rule 5 makes a dead line cost only one new connection. No measurement exists for either choice.
2. **Does a waiting command expire?** A message that waits three days for a Mac then starts work with no warning. Recommendation: no expiry in the first build. The app shows each waiting command and lets the owner take it back. No data.
3. **The unit of the tail read and of a history page.** Decided on 2026-12-21: whole turns. Section 6 keeps the options and the data (the picks of the second round). Sections 5.13 and 5.14 give the design.
4. **The size limit of an entry.** Decided on 2026-12-21: 64 KiB, cut, and the whole value in a file of the runner. Section 6 keeps the options and the data (the picks of the second round). Section 5.15 gives the design.
5. **The seen mark outside the log.** Decided on 2026-12-21: a `seq` that the runner and the hub keep in step, with a `seen` frame on the line. Section 6 keeps the options and the data (the picks of the second round). Section 5.16 gives the design.
6. **A question from the agent to the owner.** Claude, Codex and ACP each have one. Decided on 2026-12-21, in the build of the first Mac app: an event `question`, closed by an event `question.update`, and a command `question.answer` (sections 5.2 and 5.5). They follow `approval`, `approval.update` and `approval.answer`, and fit rule 7. The question has the shape of the AskUserQuestion input of the Agent SDK, so the Claude driver passes it on with no map. A skip is the answer `skip`, not a command of its own, so one command id covers each way to close the card. The Claude driver gives a skip to the agent as a denied call with a message that says that the owner skipped the question. A reply `{ skipped: true }` skips one question of the card, and the agent gets a sentence that says so for that question. The Agent SDK also documents an `unanswered` annotation behind the capability `ask_user_question_unanswered_v1`, and a later driver change may use it. The schema does not hold `header` to 12 characters: the agent is told the limit, but Claude Code does not check it, so a reader cuts a longer header.
7. **The form of the summary facts.** Decided on 2026-12-21: six flat fields that the source works out. Section 6 keeps the options and the data (the picks of the second round). Section 5.17 gives the design.
8. **When the source sets the "needs you" mark.** Decided on 2026-12-21: the rule of the screens on the summary alone (`needsYouOf`, with the seen mark). Section 6 keeps the options and the data (the picks of the second round). Section 5.18 gives the design.
9. **Does the list give archived threads?** Decided on 2026-12-21: not by default, with `archived=only` for the Archived view. Section 6 keeps the options and the data (the picks of the second round). Section 5.21 gives the design.

## 8. Waves

No time is given: no measured base exists for one.

The issue files cover only the parts that no open question in section 7 changes. Each part below rests on a pick of the owner (section 6), or on a reversible pick of the second round.

| Issue | What it builds | Why no open question changes it |
|---|---|---|
| [01](issues/01-schemas-and-version.md) | The version, the info type, a schema for each event and frame that exists | The pick names runtime schemas and a version |
| [02](issues/02-commands-and-receipts.md) | The commands and the receipt, with the rule of one effect as a pure function | The pick names a command id and one effect |
| [03](issues/03-entries-and-thread-events.md) | The entry, `thread.start`, `thread.update`, the state fields of the hub, the approval options | Rule 1 and the copy of decision 0007 |
| [04](issues/04-mailbox-states.md) | The mailbox states as a pure function | The mailbox of decision 0007 |
| [05](issues/05-copy-rules.md) | The frames of the line of the runner and the rules of the copy as pure functions, with the contract test that uses no socket | Decision 0007, and section 6 item 4. The rules are the same over a WebSocket or over HTTP |
| [06](issues/06-fixtures-and-measures.md) | The fixtures, the skip of an unknown event, the measurement of the check on 5,000 entries and of the largest event | A measurement holds under each answer of question 7.4 |

The second round has an issue file for each part. Each issue file names its dependencies inside this spec and across specs. Issues 13 and 14 wait for the end of the "tools for threads" build, which edits `chat/protocol/`, `runner/server/server.ts` and `runner/core/list.ts`.

| Issue | What it builds | It waits on |
|---|---|---|
| [07](issues/07-tail-and-pages.md) | The tail read, the `gap` frame and the history pages on the runner, and the thread view that opens with 2 turns and loads 5 more at a time (sections 5.4, 5.13 and 5.14) | None |
| [08](issues/08-entry-limit.md) | The size limit of an entry on the runner: the cut, `cut` on the event, the file of the whole value, `messageFits` and `message_too_large` (sections 5.1 and 5.15) | Runner issue 09 (the file store) |
| [09](issues/09-seen-mark.md) | The seen mark: `seen_seq` in the store, `PUT /v1/threads/:thread/seen` on the runner, `seenSeq` on the summary, the `seen` frame and its rule, and the write of the app (sections 5.8 and 5.16) | None inside this spec. Hub copy issues 03 to 05 send the frame |
| [10](issues/10-summary-facts.md) | The summary facts: four facts of the log in `summaryFacts` of `chat/protocol`, the kinds of `latestEvent`, and `stateSince` from the state change (section 5.17) | Issue 09, for `seenSeq` |
| [11](issues/11-needs-you.md) | The "needs you" mark: `needsYouOf` in `chat/protocol`, and the runner sets `needsYou` with it (section 5.18) | Issues 09 and 10 |
| [12](issues/12-archived-filter.md) | The `archived` filter of the list and its stream, and the Archived view on `archived=only` (section 5.21) | None |
| [13](issues/13-cancel-cause-and-default-mode.md) | The `cause` of `run.cancel` (section 5.19) and a `thread.create` with no mode (section 5.20) | The end of the "tools for threads" build |
| [14](issues/14-log-search.md) | The search of log text: the path, the FTS5 table of the runner and the palette part (section 5.22) | Issue 12. The end of the "tools for threads" build |
| [15](issues/15-cut-on-screen.md) | The size limit on the screens: "Show the whole output" and "Send as a file" (section 5.15) | Issue 08 |

These parts wait for other specs or for the owner's approval of this spec:

| Part | It waits for |
|---|---|
| The `notes` field of `user.message` | The notes spec |
| The client: the seven functions send commands, the mailbox states of a sent message | The owner's approval of this spec. It changes how the run page sends |

| Wave | Issues |
|---|---|
| 1 | Issue 01: the version, `GET /v1/info` as a type, and a schema for each event and frame that exists. Issue 02: the commands and the receipt, with the rule of one effect as a pure function |
| 2 | Issue 03: the entry, the thread events and the state fields. Issue 04: the mailbox states as a pure function |
| 3 | Issue 05: the rules of the copy as pure functions, with the contract test that uses no socket |
| 4 | Issue 06: the fixtures, and the measurement of the check on 5,000 entries |
| 5 | Issues 07, 08, 09 and 12. They do not depend on each other. Issue 08 starts when runner issue 09 lands |
| 6 | Issue 10, after issue 09. Issue 15, after issue 08. Issues 13 and 14, when the "tools for threads" build ends |
| 7 | Issue 11, after issue 10 |
| Later | The client: the seven functions send commands, the mailbox states of a sent message. Each waits on a spec in the table above |

## 9. Done when

1. Each recording under `tests/fixtures/sdk` maps to events that pass the schemas.
2. Each fixture of the new folder passes or fails as its name says.
3. The contract test copies a log of at least three turns to a second reader in batches, with a drop in the middle and a command from the mailbox, and the copy equals the log.
4. The same command two times gives one effect and the same receipt. The same id with another body is refused.
5. A reader of version 1 keeps and skips an event type that it does not know, and its cursor moves on.
6. The run page shows a host run as before. The browser tests pass with no change to a test.
7. `bun preflight` passes.

## 10. Out of scope

- The runner, its log on disk and its drivers: the runner spec.
- The copy in Postgres, the routes of the hub and push: the spec of the hub copy.
- The sign-in of a device and the pairing of a runner: the sign-in spec.
- The shape of a note: the notes spec.
- Child threads and the tools for threads: the spec of those tools. `thread.start` only names a parent.
- A move of a thread to another runner.
- A restore of a log from its copy, after a runner lost its disk.
- The snooze and the pin of a thread: the screens decide them.
- The limits of a subscription: the spec of the drivers.
- Second round. A seen mark that goes back ("Mark as unread"). Two stores that only grow cannot take it back. A later round can add a local "unread" mark on top.
- Second round. The worktree fields of the summary (files not committed, commits to push): the runner spec second round, its section 5.15.
- Second round. The hub copy additions: hub copy issue 01 edits this spec for them in its own pull request. They are the version range, the runner name, the `machine` frame, the `from` of a device and the close codes.
- Second round. The `notes` field of `user.message`: notes issue 01. The fields of the sign-in: sign-in issue 03.
- Second round. The search index of the hub, and the hub side of the history pages: the hub copy spec.
- Second round. The quota of the Mac account as one view, and the list of modes of a driver: the drivers spec. `GET /v1/providers` already gives the modes.
- Second round. The other runner settings, such as keep-awake and the resume of a cut turn. They joined the settings path of tools issue 07 in PR 603 (section 5.11 of the tools spec).
