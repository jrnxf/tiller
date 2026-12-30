# The line count follows a swapped link, or waits on a FIFO

Status: done in PR 984. Measured on main 28ed344b1 before the fix: with a loop that swaps the file for a link by rename, 25 of 151 reads showed the line count of the target outside the work tree. With a FIFO, the first read never ended. After the fix: 0 of 175 and 0 of 199, and no read waits. `countFile` opens with `O_NOFOLLOW | O_NONBLOCK`, and reads only the regular file with the device and inode that the `lstat` saw, so a folder swapped for a link reaches nothing outside either. A changed file throws, so the memo keeps no uncounted result. `unreadable` drops its link branch (step 4, first choice). Still open, read and not measured: a tracked file goes to `countAgainstBlob`, whose `git diff --no-index` reads the path itself, so a FIFO swapped in there waits until the time limit of the read (the read then ends with a timeout). `dropSameBinaries` hands paths to `git hash-object` after an `lstat` in the same way. Found in the review of PR 826.

Spec: [the thread protocol](../spec.md), section 5.3, "The changes of the place". The fields are `added`, `removed` and `uncounted`.

## What happens

The runner counts the lines of an untracked file itself:

1. `countAll` checks the path with `lstat`, and skips a path that is not a plain file or a link (`runner/thread/changes.ts:898-908`).
2. `countFile` then opens the path by its name with `open(path, "r")` (`runner/thread/changes.ts:793-794`).
3. It reads up to the size that the `lstat` gave (`runner/thread/changes.ts:795-802`).

An agent can put another file at the path between step 1 and step 2:

- **A link.** The open follows it. The runner counts the lines of the target, up to the size of the old file. The target can be a file outside the work tree that the runner user can read. The row then shows a count of that file.
- **A FIFO.** An open for read of a FIFO with no writer waits until a writer opens it. `countFile` takes no signal, so the time limit of the read does not reach the open. Whether the read then ends is not measured.

A second, smaller flaw is in the same area. `unreadable` keeps only a row whose new mode starts with `10` (`runner/thread/changes.ts:1168`). Git gives a link the mode `120000`. So the `isSymbolicLink()` branch at `runner/thread/changes.ts:1182` runs only when the path turns into a link after git lists it. Its doc comment (`runner/thread/changes.ts:1153-1159`) reads as if a link can reach that check.

## Why

The changes view must show what the work tree holds. A count of a file outside the work tree tells the owner something false. A count that waits with no end can stop the changes view from updating.

## What to do

1. In `countFile`, open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` from `fs.constants`.
2. Then `fstat` the open handle. Count only a regular file. Read at most the smaller of the `fstat` size and the `lstat` size, so the byte budget holds.
3. A link then fails with `ELOOP`, and a FIFO is not a regular file. Both give `uncounted`, as other failures of the count do today (`runner/thread/changes.ts:926-931`).
4. In `unreadable`, remove the link branch, and fix the doc comment. Then a path that turns into a link after the diff counts as one that the runner cannot open, and its row stays uncounted. Or keep the branch with a comment that names the race. Say which in the pull request.

## Acceptance check

- A link that takes the place of the file after the `lstat` gives an uncounted row. The count of the target never shows.
- A FIFO that takes the place of the file after the `lstat` gives an uncounted row, and the read ends.
- `bun preflight` passes.

## Tests

One runner test, bug name "the line count follows a link or waits on a FIFO that replaced the file after the lstat". The swap needs a race, so the test may fake the `lstat` result with `mock.module`. If no stable test fits, say why in the pull request.

## Dependencies

Thread protocol issue 21 changes the docs of `uncounted`, and can land in the same pull request. Thread screens issue 20 changes `readOnce` in the same file. PR 850 (merged) changed `countFile` to take a path as bytes (`runner/thread/changes.ts:793`). It also changed the path of the `lstat` in `countAll` and in `unreadable` (`fsPath`, `:560`). The race stays: `countFile` still opens the path by name with `open(path, "r")` (`:794`). Owner-git issue 07 changes `noFilters` in the same file. PR 859 (merged) changed `noFilters` in the same file. Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- countAll lstats the path and skips a path that is not a plain file or a link: read, runner/thread/changes.ts:898-908 on origin/main 195be5f48.
- countFile opens the path by name with open(path, "r") and reads up to the lstat size: read, runner/thread/changes.ts:793-802 on origin/main 195be5f48. The PR 826 review cited :713-714 on the PR head.
- countFile takes no signal: read, its signature at runner/thread/changes.ts:793 on origin/main 195be5f48.
- A failed count gives uncounted: read, runner/thread/changes.ts:926-931 on origin/main 195be5f48.
- An open for read of a FIFO waits for a writer, and returns at once with O_NONBLOCK. O_NOFOLLOW fails with ELOOP on a link: read, POSIX open().
- The swap of a link or a FIFO between the lstat and the open: the PR 826 review's described path (read). Not measured.
- Whether the read ends when an open waits on a FIFO: not measured.
- unreadable keeps only a new mode that starts with 10: read, runner/thread/changes.ts:1168 on origin/main 195be5f48.
- Git gives a link the new mode 120000 in `git diff --raw`: measured, git 2.54.0 on a Mac (":100644 120000 ... T a.txt").
- The link branch at :1182 and the doc comment at :1153-1159: read on origin/main 195be5f48.
- PR 850 changed the type of countFile and the lstat paths (fsPath at runner/thread/changes.ts:560), and countFile still opens by name at :794: read on origin/main 195be5f48.
-->
