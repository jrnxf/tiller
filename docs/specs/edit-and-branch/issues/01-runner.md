# The branch in the runner

Status: built on 2026-12-31, in pull request 1313. The app shows nothing of it before [issue 02](02-app.md).

Spec: [edit and branch](../spec.md), section 5. Needs: nothing.

## What

1. The command `thread.branch` makes a new thread. It names the first thread (`source`) and the `seq` of a message of the owner in it (`entry`). `thread` is the id of the new thread. The door takes it from a paired device.
2. `can.branch` is true for an agent that can branch: Claude and Codex. A new `user.message` that starts a turn has `branchable: true`. A steer and a message from before this change do not, and the runner refuses them.
3. The new thread is a copy of rows. Its first entry is a new `thread.start` with `branchOf` (`thread`, `entry`, `copied`). The entries from 2 to `copied` keep their old places and times. One transaction writes the thread, so a failure leaves nothing.
4. The new thread takes the folder, the agent and the settings that the first thread has now. The command has no field for them, so a branch is never wider than its first thread.
5. The copied entries are no news and no spend of the branch. It has no queue, no task, no open question, no mark and no pull request link of the first thread.
6. The driver gets `fork(point, title)`. Claude copies the session file with `forkSession()`. Codex uses `thread/fork` with `lastTurnId`, in a process of its own. For the first message the session is empty.
7. A message in the copied part of a branch forks the first thread, because the copy can have other message ids.
8. The two threads share a worktree. The archive of the last one removes the folder, and an unarchive of either one brings it back for both. A delete keeps the folder while another thread has it.
9. Two presses, or a retry, of one command make one thread.

## Limits

- A turn that "Send now" stopped must end before its next message can branch. The runner says so (`turn_running`).
- When the last thread that is not archived is deleted, and an archived one shares its worktree, the folder stays until the archived one is deleted, or is archived again.
- A thread with no folder has a folder of its own, and so has its branch. Files that the agent wrote there do not go with it.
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
