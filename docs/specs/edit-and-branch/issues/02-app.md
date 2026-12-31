# Branch from here in the app

Status: built on 2026-12-31, in pull request 1322.

Spec: [edit and branch](../spec.md), section 6. Needs: [the runner](01-runner.md).

## First, in the runner

These points come from the second check of [issue 01](01-runner.md). They are built.

1. The git commands of the thread itself count, so its own push stops its archive.
2. The stop of the runner waits up to 20s for a branch in work.
3. When a child waits for an approval, the refusal of an archive says "Answer it or stop it".
4. When a commit waited for the removal of the folder, its refusal says that the folder is gone.

## What

1. "Branch from here" in the ⋯ menu under a message of the owner. The button shows on hover and on focus, and always on a touch screen. A long press on the message opens the same menu there. It takes the place of the text selection, so the menu has "Copy message" too.
2. The menu shows only when `can.branch` is true and the `user.message` has `branchable: true`. A steer has no menu.
3. A press sends `thread.branch` with a new thread id, opens the new thread, and puts the text, the files and the notes of the message in its composer. On a desktop the field has the focus.
4. While the runner works, a mark turns in the place of the ⋯ button, and nothing moves. A second press does nothing. After a lost answer, "Try again" sends the same command, so there is one new thread. When the owner went to another page meanwhile, a toast says "The branch is ready", with "Open".
5. After the copied turns, the new thread shows "Branched from <title>", with a link, and under it "The files are as they are now, not as they were then." The title is the one of now. An archived thread keeps its link. For a deleted one the line says "Branched from a deleted thread".
6. A refusal shows its plain sentence in a toast. The toast has "Try again" when a second press can help.
7. The menu of the row in the sidebar has "Open the first thread".
8. A copied turn has no "Retry".
9. The fake source takes the command, and has a fixture of each state of the first thread.

The first thread shows nothing new. A reload or a change of the thread drops the files from the draft, as for each draft. The words and the notes stay.

## Why

The owner wants to say a message again in other words, and to keep the first thread.

## Acceptance check

- A press opens a new thread with the conversation before the message, and with the message in the composer.
- The first thread has the same entries as before.
- A thread of an ACP agent, a thread of an older runner and an old message show no item.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

- "I pressed Branch from here, and my message was gone from both threads." With "The connection dropped, I pressed again, and I had two branches." it is `e2e/branch-message.spec.ts`.
