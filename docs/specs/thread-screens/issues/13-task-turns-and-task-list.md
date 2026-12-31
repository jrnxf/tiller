# The task turn, the task list and its stop

Status: built in PR 929. "The rows that name the task" below is newer, and replaces the words of the lines in items 1, 5 and 6. The "1 task" chip sits beside the status of the row in the thread lists, as Claude Code puts its count of background work in a status area, and the pending option shows as one line under the composer, not one line under each control. The stop line is written only when the stop took effect, also when the agent takes it late, a stop sent again writes no second line, a stop that the summary does not take in 15s shows "Running" in the age cell of the row and lets the owner send it again, a stop sent again always reaches Claude Code, the screen reader hears "Stopped" only at that line, a resume that ends tasks writes `tasks.ended` (reason `resume`), and a stop or a `tasks.ended` does not move the thread up the list. On the phone list the chip sits on the owner line.

Later wave. Spec: [the screens of a thread](../spec.md), sections 5.3, 5.7 and 5.14. Runner spec sections 5.13 and 5.15.

## What

1. **The task turn marker.** A turn whose `run.start` has `origin: "task"` has no message of the owner. In place of the bubble, the turn starts with one quiet line, such as "A background task ended." The fold, the steps and the answer show as in any turn. A value of `origin` that the app does not know shows as a turn with no origin.
2. **The live task list.** The thread panel (section 5.7) gets a "Background tasks (n)" section from `tasks` of the summary. One row for each task: the kind (`shell` or `agent`), the description and the age from its start time. A kind that the app does not know shows as a task with no kind. With no live task, the section does not show. The section updates when the summary drops a task.
3. **A stop control.** Each row has a stop button that sends `task.stop` with the id of the task. The row shows as pending until the summary drops the task. A task that the list no longer holds gets a receipt with no effect, so a second click does no harm.
4. **The owner label.** A thread with live tasks and no turn is idle. A small mark, such as "1 task", can show beside the label. Pick its place in the mock of this issue.
5. **A line for a stop.** The thread host writes a small log entry after `Query.stopTask` returns: the task id and its description. The conversation shows "You stopped `bun run dev`." as a system line (section 5.3). See "The pick of the stop entry" below.
6. **A line for tasks that a new process ended.** A message of the owner after a change that needs a new process ends the live query and its background tasks (runner spec 5.13). A task turn that cannot run safely does the same. The thread host writes a small log entry with the tasks that ended and why: an option change that needs a new process, a mode that Claude Code refused, or a link in place of the folder of the copies. The conversation shows a system line, such as "The new model needed a new process. It ended 1 background task: `bun run dev`." The owner must see why a task went away.
7. **A line for a pending option.** An option change that needs a new process (runner spec 5.13) waits for the next message of the owner, and the live query and its tasks run on until then. While the change waits, one quiet line shows under the composer control of that option, such as "Applies with your next message". The line goes away when the next message starts the new process.
8. **The fake source** gets one thread with two live tasks (one `shell`, one `agent`) and one thread whose last turn has `origin: "task"`. It answers `task.stop` as the runner does: it drops the task from the summary and writes the stop entry. It also gets one thread with a pending option change.

The entries of items 5 and 6 and the pending option of item 7 are protocol additions, in `chat/protocol/`, with fixtures and their lines in the protocol spec. Item 7 needs a field of the summary, such as an optional `pending`: the options that wait for a new process (`model`, `mode`, `effort`), set by the thread host when an option change needs a new process and cleared when the next message starts it. A reader skips an entry or a field that it does not know.

## The pick of the stop entry

`task.stop` writes no log entry now (the review of PR 600 accepted this for that PR). The pick is the small entry of item 5. The data: the recording `tests/fixtures/sdk/live-query.jsonl` holds a `task_notification` with the status `stopped`, and the Claude driver starts no turn for a stopped task (the measure of runner issue 15). So with no entry, a stop leaves nothing in the log, and the log cannot tell a stop of the owner from a task that ended by itself.

## Why

With PR 600, the agent reacts to the end of a long build in a turn of the thread. But the app shows that turn as a turn with no message, and the owner cannot see or stop a task in the background. Claude Code shows its background tasks with a count in its footer, lists them in a dialog, and lets the owner stop one there.

## Acceptance check

- The fake-source thread with a task turn shows the marker line in place of a bubble.
- The fake-source thread with two tasks lists both in the thread panel, with kind, description and age.
- A click on stop drops the row, and a second click before the drop does no harm.
- A stop leaves "You stopped …" in the conversation. A message after a change of the model leaves the line of item 6 when it ended a task.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a task turn shows the marker line in place of a bubble"
2. "a stop shows the task as pending until the summary drops it"
3. "a stop entry shows as a system line that names the task"

All three are unit tests of the view model. Score a browser test before you add one (`AGENTS.md`).

## Dependencies

Runner issue 16 (PR 600): `origin` on `run.start`, `tasks` on the summary and the `task.stop` command. Issues 01 and 05 of this spec: the thread view and the thread panel.

## The rows that name the task

The line "A background task ended." did not say which task, and nothing opened. These rules hold for each quiet row of a thread.

- The row says what happened and names its subject. The verb is first, with no emphasis: "Finished: run the full import", "Failed: run the test suite", "Stopped: start the dev server", "Ended to change the model: bun run dev", "Approved: run bun test".
- The row opens its evidence in place: the command, the exit code, the end of the output and the time that it ran. A row with nothing to open has no chevron.
- One row for each task. Two tasks that end together have two rows over one answer.
- The icons are bare: a terminal for a finished task, a red X for a failed one, a small open square for a stopped one.
- On hover, the text goes to the foreground color and no background shows. The time shows only on hover or focus. The chevron always shows.
- Under a message, copy, reply and the time show on hover or focus, and always on touch, as in T3 Code. A message of the owner has no reply.
- A turn of the agent with no row of its task, such as one in an older log, keeps the marker "A background task ended." A turn that opened for the card of a sub-agent of Codex (`origin: "approval"`) has no marker: the sub-agent still works.
