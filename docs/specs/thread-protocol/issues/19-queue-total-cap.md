# Cap the total size of the queue

Status: built in PR 1103. Changed from the plan: no real queue was measured, so the cap comes from the frame limit. The state that goes to the hub also shortens a queue that was over the cap before the update.

Follow-up of [issue 08](08-entry-limit.md) (the entry limit) and [issue 18](18-commands-only-on-change.md) (the commands only on change).

`queued` in the state has a size limit for each message, but no limit on how many messages wait. Each message must fit the entry limit of 64 KiB (`ENTRY_MAX_BYTES`, `chat/protocol/session.ts:185`), which `refuseLargeMessage` checks (`runner/core/core.ts:274`, called at `:760`). The owner fills the queue, and so do the notices of other threads (`from` at `session.ts:356`, sent by `runner/tools/thread.ts:49`, `runner/tools/pr.ts:477` and `runner/core/children.ts:149`). The runner sends the whole queue in each state. 64 waiting messages of 64 KiB are 4,194,304 bytes, the frame limit of the hub (`platform/hub/line.ts:65`). So about 64 such messages close the hub line with 1009, and the line opens and closes again without end, as a 5 MB model list did before the model and mode caps. It is reproduced: with 70 waiting messages, the line opened 7 times in 10s, and the hub never kept the state.

Fix: a cap on the total bytes of `queued`, as JSON UTF-8. A `message.send` that would pass it gets a refused receipt, as the entry limit does. The runner never cuts the words of the owner. A notice from another thread gets a tool error that the sending thread sees. No data exists for real queue sizes, so measure some before you pick the cap. A test: "a full queue does not close the hub line", with 70 messages of 64 KiB.

## What was built

1. `QUEUE_MAX_BYTES` in `runner/queue/size.ts`: 2 MiB (2,097,152 bytes) for all the messages that wait in one thread, as JSON in UTF-8. That is about 32 messages of the largest size.
2. A `message.send` or a `turn.retry` that would wait over the cap gets a refused receipt with `queue_full`. The check runs before anything changes. A message that does not wait has no check: a steer, a Send now while new runs are not paused, and a send to an idle thread.
3. When no turn runs and the start of the oldest message failed, only a new send starts it again. So that send does not count the oldest message, which leaves the queue as it starts. When the start fails again, the queue is at most one message over the cap.
4. `fitState` in `runner/queue/size.ts` bounds the state that goes to the hub at 4 MiB less 16 KiB.

## The sums

The frame limit is 4,194,304 bytes. The other parts of the state, at their caps:

| Part | Bytes | From |
|---|---|---|
| The model, mode and effort lists | 393,216 | 3 lists of `CHOICE_LIST_BYTES_MAX`. The effort list gets its cap in [issue 20](20-effort-choices-cap.md) |
| The slash commands | 65,536 | `COMMAND_LIST_BYTES_MAX` |
| The changes | 674,400 | 600 paths (200 in each of `uncommitted`, `branch` and `filtered`) of 1,024 bytes, the longest path of macOS, and 150 bytes of marks for 400 rows |
| The draft of a commit or a pull request | 475,136 | 400 paths of 1,024 bytes, and 64 KiB for the text. The text has no cap: a small model writes it |
| Sum | 1,608,288 | |

The frame less that sum leaves 2,586,016 bytes. A cap of 2 MiB plus one message of 64 KiB over it (item 3) is 2,162,688 bytes, so about 420 KB stay free. On Linux a path can have 4,096 bytes, and the sum can then pass the limit. `fitState` covers that case while the queue holds enough to shorten.

This is not measured on real queues. No real queue sizes exist in the repository.

## A queue that is over the cap already

A runner from before the cap can hold one. It loads whole, and each message starts whole and in order, one for each turn. A new message is refused until the queue is under the cap. While the state is too large for the line, the hub gets each row of the queue, but only the first 200 characters of the last ones, with a line that says that the runner holds the whole message. The line stays open. The rows stay, because the hub reads a missing row as a message that left the queue. An app on the Mac itself reads the runner, not the hub, and shows each message whole.

## What it does not do

- A notice that the runner itself sends (the end of a child thread, or a failed check of a pull request) has no tool call that can show an error. When the queue is full, the runner logs the refusal, as for each other refused notice, and does not send it again.
- `fitState` shortens only the queue. A state that is over the limit with an empty queue still closes the line.

## Tests

1. "a full queue does not close the hub line" (70 messages of 64 KiB)
2. "a queue from before the cap closes the hub line or loses a message"
3. "a full queue whose start failed can never start again"
