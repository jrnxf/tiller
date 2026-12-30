# The lifetime of a worktree

Status: built.

Wave 8. Spec: [the runner](../spec.md), rule 10, section 5.12 ("The lifetime"), and the owner's pick of question 7.4 (section 6, the picks of the second round).

## What

1. The protocol addition of spec section 5.15 that this issue needs: the refusal code `worktree_gone` in `REFUSAL` of `chat/protocol/commands.ts`.
2. The archive. A `thread.update` with `archived: true` on a worktree thread waits for the end of the turn that runs. Then it stops each background task of the thread with `endTasks` of issue 15, because a dev server never ends by itself. Then the runner keeps each change in git and removes the folder:
   - The size limit. Before the snapshot, the runner sums the sizes of the untracked files that git does not ignore (`git ls-files -o --exclude-standard -z`). Over 1 GiB in all, or with one file over 100 MiB, it takes no snapshot and keeps the folder. The thread is archived, and the summary keeps `removed: false`. The limit is reversible pick 13 of the spec.
   - With changes, it writes a commit of the whole tree, tracked and untracked files, through a temp index (`GIT_INDEX_FILE`), with the HEAD as parent. It keeps that commit in the ref `refs/tiller/snapshots/<thread>`, and in the `worktrees` row. It uses no stash: the stash list is shared by all worktrees of a repository.
   - Then `git worktree remove --force`. The branch stays. The row gets the time of the removal.
   - A failure of the snapshot keeps the folder. The archive then fails, and the thread stays as it was. The runner never removes a folder whose changes it did not keep (spec rule 10).
3. The unarchive. A `thread.update` with `archived: false` makes the worktree again on its branch, with `git worktree add <folder> <branch>`. With a snapshot, it puts back only the paths that the snapshot changed:
   - It lists them with `git diff --name-only -z --no-renames <snapshot>^ <snapshot>`.
   - It restores them with `git restore --source <snapshot> --worktree --pathspec-from-file=- --pathspec-file-nul`. `git restore` refuses a restore with no path, and a restore of the whole tree would undo each commit that landed on the branch after the archive.
   - A changed file comes back changed, a deleted file is deleted again, and an untracked file comes back untracked.
   - A path that a commit after the archive also changed keeps the file of the branch. The runner finds such paths with `git diff --name-only <snapshot>^ HEAD`. Then it keeps the ref and logs the paths. With no such path, it deletes the ref.
   - Then the runner copies the listed ignored files and starts the approved setup steps, as for a new worktree ([issue 30](30-worktree-setup.md)). The snapshot keeps no ignored file, so the unarchive needs both.
4. The delete. A `thread.delete` of a worktree thread removes the folder and the ref. The branch stays: a pull request may need it.
5. A folder that the owner removed by hand. At the start of the runner and at each command of the thread, the runner finds a missing folder. It runs `git worktree prune` and sets `removed` in the summary. A new message in that thread gets the refusal `worktree_gone`. An unarchive makes the worktree again.
6. The order of the steps. Each step that changes git runs in the serial lane of the thread (spec rule 3), and writes its row change after git is done. A crash between the snapshot and the removal leaves both the folder and the ref. The next archive finds the ref and writes a new one over it.

## Why

The owner picked that an archive takes a snapshot, then removes the worktree, and that an unarchive restores it. So no dialog asks at an archive, no change is lost (spec rule 10), and the disk holds only the worktrees of live threads. The Codex app and Conductor do the same (spec section 2).

## Acceptance check

- An archive of a worktree thread with an untracked file, a changed file and a deleted file removes the folder. An unarchive brings back all three changes (spec section 9, item 12).
- A commit that lands on the branch while the thread is archived stays after the unarchive. A file that both the commit and the snapshot changed keeps the file of the commit, and the ref stays.
- An archive of a clean worktree removes the folder and writes no ref.
- An archive while a turn runs waits for the end of the turn, and then removes the folder.
- An archive while a dev server runs in the background stops the server, and then removes the folder. Issue 15 adds tasks. Until it lands, only the turn counts.
- An archive with an untracked file of 101 MiB keeps the folder and writes no ref.
- A snapshot that fails leaves the folder and its files as they were.
- After a delete, the folder and the ref are gone, and the branch still exists.
- A folder removed by hand gives `removed: true` in the summary, and a new message gets `worktree_gone`. An unarchive makes it again.
- `bun preflight` passes.

The tests use a real git in a temporary folder, as in issue 13.

## Tests

1. "an archive of a worktree loses an untracked file"
2. "an archive removes a worktree whose snapshot failed"
3. "an archive takes the stash of another worktree of the repository"
4. "a message to a thread whose worktree the owner removed starts in a missing folder"
5. "an unarchive undoes a commit that landed on the branch"
6. "an archive of a thread with a dev server never ends"

## Files

New: `runner/worktrees/snapshot.ts`. Changed: `runner/worktrees/git.ts` and `runner/worktrees/place.ts` (issue 13), `runner/thread/host.ts`, `runner/core/core.ts`, `runner/core/list.ts`, `runner/store/schema.ts` (if the row needs a field that issue 13 did not add), `chat/protocol/commands.ts`.

## Dependencies

Inside this spec: issue 13 (the worktree place and the `worktrees` table). Issue 15 for `endTasks`, the stop of the background tasks at an archive.

Across specs: none. The archive button belongs to the thread screens spec.

## What the build left

- The copy of the ignored files and the setup steps at an unarchive wait for [issue 30](30-worktree-setup.md), which is not built yet. The unarchive makes the folder and puts back the snapshot. Issue 30 adds both steps to the make of a worktree, and the unarchive gets them from there.
- The archive calls `endTasks` of the driver, which exists already (issue 15).

## What it does not do

- A file that git ignores, such as `node_modules`, is not kept. An unarchive does not bring it back (spec section 5.12).
- A cap on the count of worktrees. The owner did not pick it (section 6, question 7.4).
