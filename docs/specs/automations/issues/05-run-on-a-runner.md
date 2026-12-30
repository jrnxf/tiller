# The run on a runner

Status: built in PR 1051. Changed from the plan:

- A runner names what it knows in a new optional list, `features`, of its `hello`. The hub keeps it in `hub_runners` (migration 0092). A run in a thread that exists needs the feature `turn.setup`. Without it, the run fails with `runner_too_old`, also for `continue`. The API does not refuse the result place at a save: only the fire checks it, because the runner can update between the two.
- `message.send` also gets `options`: the model, the effort and the mode of one turn. An automation can continue the owner's own thread, whose mode can be wider than the mode of the automation. The options of the thread stay.
- The service checks the mode again at the start of each run. The runner does not check it against the owner's default, because it holds no copy of that setting.
- The first message has no quiet line. The line names the `quiet` tool, which no thread has yet. The issue of the quiet runs adds both, in `platform/automations/first-message.ts`.
- The note block is there when the automation holds a note. The issue of the note only has to store it.
- A run that a limit or a restart cut has failed, unlike the label of a thread. A run that the owner stopped has `ran`, with the detail "You stopped the run.".
- The start is the time of the receipt, also when the message then waits in the queue of the thread.
- A run also makes a new thread when the owner changed the Mac, the folder or the provider of the automation. The API clears the stored thread when the folder changes, as it does for the Mac.
- A fresh session of Claude ends the background tasks of its thread, because one process serves one thread. The log says so.
- An open run on a Mac that went offline stays open until the Mac is back or the owner removes it. Each later due time is `skipped`.
- The act, the first message and the tracker are in `platform/automations/act-run.ts`, `first-message.ts` and `track.ts`. The tracker takes the refused commands of a run out of the mailbox.

Wave 2. Spec: [automations](../spec.md), sections 5.4, 5.5 and 5.11.

## What

1. The act of a run: build the first message (the prompt, the note block, the quiet line) and send the command of the result place of spec section 5.4.
2. The new optional field `session: "fresh"` on `message.send`. The runner starts a new session of the provider for that turn in the same thread. Update the protocol spec. The service offers this result place only for a runner whose version knows the field.
3. A new thread of a run gets the title "<name>, <date>" and the stored thread id for `continue` and `fresh_session`.
4. The run tracker: after each write of the copy of a thread that a run uses, set the start from the receipt, the late mark, and the outcome from the end of the turn (`ran`, `failed`).
5. A thread that is gone: the next run starts a new one. An archived thread loses its archive mark.

## Why

This is where the clock meets the work: the service fires, and the runner that the owner named runs the thread.

## Acceptance check

- The bug tests below pass against the fake runner of the hub tests.
- A run on a real runner shows in the list with its title and its sender.
- `bun preflight` passes.

## Tests

1. "a fresh session run sees the turns of the run before it"
2. "a run on a deleted thread fails for ever"
3. "a late run shows as on time"
4. "a failed run shows as ran"
5. "a run that works shows as never started after a lost line"
6. "a run in a thread of the owner runs in the mode of the thread"
7. "a restart puts a fresh run in the old session"
8. "a retry of a run ignores what the owner picked since"

## Dependencies

The fire task. The service as a sender.
