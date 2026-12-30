# The commit step stays when every uncommitted row is in a closed folder

Status: built in PR 1031. Found in the review of PR 1020 (should 2 and nit 3). PR 1020 leaves closed-folder rows out of the commit dialog. It does not change the step.

Spec: [the owner's git buttons](../../owner-git/spec.md), sections 5.1 and 5.2.

## What happens

1. The panel step (`gitStep`, `chat/client/thread-panel.ts:553`) is "Commit" when the uncommitted view has any row. A staged edit or a staged removal of a file in a folder that git cannot search (mode 000 or 644) is such a row: it has the `unsearchable` mark. The commit dialog leaves that row out (PR 1020). When every row is like it, the dialog says "Commit 0 files", with Commit off and no draft. Push and Create PR never show while the folder stays closed.
2. A rename across a closed folder (`git mv sub/g.txt g.txt`, then `sub` at mode 000) gives two rows. The dialog lists `g.txt` and leaves out `sub/g.txt`. The commit then holds `g.txt` and keeps `sub/g.txt`: the tree holds both files, so the commit holds half of the rename. The source half stays staged, and the note counts it. No data is lost.

Before PR 1020 both cases ended in a refusal of the whole commit ("A ticked path is a folder, or git cannot read it"). PR 1020 also drops an unchanged file in a closed folder from the uncommitted view (the runner's internal `unknown` mark), so a closed folder of unchanged tracked files no longer keeps the step on "Commit". The branch view keeps such a row only when a commit of the branch changes the file, so the folder gives no false "Create PR" either.

An unstaged edit in a closed folder also has the `unknown` mark, so the uncommitted view gives no sign of it. Git cannot commit it while the folder stays closed. The panel shows no hint that a closed folder exists, except as rows of the branch view.

## What to do

1. In `gitStep`, count only the rows that the dialog can commit: not `unreadable`, not `unsearchable`. When none is left and `more` is 0, go on to the push and pull request steps.
2. For the rename, find what comparable products do with a staged rename whose source git cannot stat, and follow it. Measure it in a real repository first.

## Acceptance check

- A place whose only uncommitted rows are in a closed folder, with commits ahead, shows "Push".
- `bun preflight` passes.

## Tests

One unit test in `chat/client/thread-panel.test.ts`, named for the bug: "a place whose only uncommitted rows are in a closed folder shows the push step".

## Dependencies

PR 1020.

<!--
Sources of each fact:
- The dead-end dialog and the rename half commit: measured in the review of PR 1020 (real git 2.54 repository, readChanges + ownerCommit), on its head 6427d88f9.
- gitStep counts every uncommitted row: read, chat/client/thread-panel.ts:553.
-->
