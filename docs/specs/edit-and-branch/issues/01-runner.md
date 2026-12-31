# The branch in the runner

Status: built on 2026-12-31, in pull request 1313. The app shows nothing of it before [issue 02](02-app.md).

Spec: [edit and branch](../spec.md), section 5. Needs: nothing.

## What

1. The command `thread.branch` makes a new thread. It names the first thread (`source`) and the `seq` of a message of the owner in it (`entry`). `thread` is the id of the new thread. The door takes it from a paired device.
2. `can.branch` is true for an agent that can branch: Claude and Codex. A new `user.message` that starts a turn has `branchable: true`. A steer, a `/compact` and a message from before this change do not, and the runner refuses them. Claude writes the summary before the message of `/compact`, so a branch there would not hold the conversation that its log shows.
3. The new thread is a copy of rows. Its first entry is a new `thread.start` with `branchOf` (`thread`, `entry`, `copied`). The entries from 2 to `copied` keep their old places and times. One transaction writes the thread, so a failure leaves nothing.
4. The new thread takes the folder, the agent and the settings that the first thread has now. The command has no field for them, so a branch is never wider than its first thread. A retry in the branch does not use the options of one copied message.
5. The copied entries are no news and no spend of the branch. It has no queue, no task, no open question, no mark and no pull request link of the first thread.
6. The driver gets `fork(point, title)`. Claude copies the session file with `forkSession()`. Codex uses `thread/fork` with `lastTurnId`, in a process of its own. For the first message the session is empty. The runner checks the first thread before the copy and again after it. When the second check or the store refuses, `dropFork(data)` removes the copy, and only the copy.
7. A message in the copied part of a branch forks the first thread, because the copy can have other message ids.
8. The two threads share a worktree. The archive of the last one removes the folder, and an unarchive of either one brings it back for both. A delete keeps the folder while another thread has it. When it cut the setup script, another thread of the folder runs the script again.
9. No archive removes a folder where another thread works: an archived one or a child, in a turn or in a git command of the owner. The runner refuses the archive (`turn_running`) and names the thread. It does not see a git command of the thread that it archives: a push of that thread does not stop the archive. A delete does the same, but the turns of its own children stop. Background tasks and setup scripts of the idle threads end before the removal. A turn that starts during a removal waits for it, and then says that the folder is gone.
10. An archived thread that shares its worktree takes no `turn.retry` and no message of an agent (`worktree_gone`). A message of the owner takes it out of the archive first, as before.
11. Two presses, or a retry, of one command make one thread.

## Limits

- A turn that "Send now" stopped must end before its next message can branch. The runner says so (`turn_running`).
- When the last thread that is not archived is deleted, and an archived one shares its worktree, the folder stays until the archived one is deleted, or is archived again.
- A thread with no folder has a folder of its own, and so has its branch. Files that the agent wrote there do not go with it.
- A crash of the runner between the copy and the write of the thread leaves the copy with the agent. A normal stop can leave it too, because the stop does not wait for a branch in work.
- A Codex sub-agent that outlived its turn does not stop an archive while it waits for no approval, and the runner does not end it before the removal.
- A terminal of a child thread does not stop the archive of the folder of its parent.
- A delete of the first thread takes its copies of images. The log of the branch keeps the images, but the agent cannot open the old copies again.

## Files

- `chat/protocol/commands.ts`, `schema.ts`, `session.ts`, `quiet-run.ts`, `summary-facts.ts`.
- `runner/thread/branch.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/store/store.ts`.
- `runner/drivers/claude/fork.ts`, `runner/drivers/codex/fork.ts`, `runner/queue/types.ts`, `runner/queue/queue.ts`.
- `runner/worktrees/folder-lane.ts`, `lock.ts`, `snapshot.ts`, and `runner/server/door-paths.ts`.

## Acceptance check

- The first thread has the same entries after a branch, also while its turn runs.
- The agent of the branch knows what stands before the message, and nothing after it.
- `bun preflight` passes.

## Tests

`runner/core/branch.test.ts`, on the real core and store with a fake driver, and a real git for the worktree. Each title names its bug.
