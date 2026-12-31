# Branch from here in the app

Status: not built.

Spec: [edit and branch](../spec.md), section 6. Needs: [the runner](01-runner.md).

## First, in the runner

These points come from the second check of [issue 01](01-runner.md). They are built.

1. The git commands of the thread itself count, so its own push stops its archive.
2. The stop of the runner waits up to 20s for a branch in work.
3. When a child waits for an approval, the refusal of an archive says "Answer it or stop it".
4. When a commit waited for the removal of the folder, its refusal says that the folder is gone.

## What

1. "Branch from here" in the menu of a message of the owner. It shows on hover and on focus, and in the long-press menu on the phone.
2. Show it only when `can.branch` is true and the `user.message` has `branchable: true`. A steer has no item.
3. A press sends `thread.branch` with a new thread id, opens the new thread, and puts the text, the files and the notes of the message in its composer.
4. The new thread shows "Branched from <title>. The files are as they are now, not as they were then." at the place `branchOf.copied`.
5. A refusal shows its plain sentence.
6. The fake source takes the command, for the fixtures.

The first thread shows nothing new.

## Why

The owner wants to say a message again in other words, and to keep the first thread.

## Acceptance check

- A press opens a new thread with the conversation before the message, and with the message in the composer.
- The first thread has the same entries as before.
- A thread of an ACP agent, a thread of an older runner and an old message show no item.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

- "I pressed Branch from here, and my message was gone from both threads."
