# Three paths that the runner decodes as UTF-8 with loss

Status: done in PR 994. Item 1 measured on main 28ed344b1: a `.gitmodules` path `sub\xff` gave `paths: ["sub\uFFFD"]`, and the deny rules of the Claude driver named that folder with no warning. Now `submodulePaths` decodes each value with `fatal: true`, and one that fails goes to `refused`, so the driver warns. Item 2 measured on a Linux host (ext4, git 2.54.0): a file `bad\xff.txt` alone gets no row on main, because the lstat of the lossy name finds no file. With a second file `bad\uFFFD.txt`, the list showed two `bad\uFFFD.txt` rows. Now each path decodes with `fatal: true`, and one that fails gets no row, as a path with a control character gets none. Item 3: no change, as step 3 says. The fix of item 2 gives no shared helper: the watcher takes its names from `fs.watch` as text, not from a git output, and a wrong match costs at most one read or a 5s wait for the safety read.

Spec: [the thread protocol](../spec.md), section 5.25 (the file list) and section 5.3 (the changes of the place). Item 1 belongs to [the runner](../../runner/spec.md). This folder holds the issue because two of the three items are here.

## What happens

A path on disk is bytes, and it need not be UTF-8. Each of these reads decodes git or file system names as UTF-8 with no error mode. A byte that is not UTF-8 turns into U+FFFD, so the text names another path.

1. **The `.gitmodules` paths.** `submodulePaths` (`runner/github/git.ts:871-906`) reads the paths of `.gitmodules` through `git`. The output is decoded with `new TextDecoder().decode` (`runner/github/limited.ts:103`). `runner/drivers/claude/later-run.ts:446` then works with a path that names no folder. The effect there is not measured.
2. **The @ file list.** `runner/files/file-list.ts:275` decodes the list with `Buffer.toString("utf8")`. The row shows a wrong name. Whether a pick of that row then fails is not measured.
3. **The watcher of the changes view.** The watcher gives `fs.watch` names as text (`runner/thread/changes.ts:1740`). The `git check-ignore` call of the watcher gets those names (`runner/thread/changes.ts:1608-1613`). It sends them as UTF-8 text on its stdin (`runner/thread/changes.ts:1612`). So a path that is not valid UTF-8 may not match its ignore rule. A wrong match only starts a read, or misses one. The safety read every 5s (`runner/thread/changes.ts:1377`) covers a miss.

## Why

Item 1 can name a wrong path of the work tree. Its effect is not measured. Items 2 and 3 are cosmetic, or cost one extra read.

## What to do

1. For item 1, decode each path with `new TextDecoder("utf-8", { fatal: true })`, as `hookNames` does (`runner/github/git.ts:119`). Put a path that fails in `refused`, not in `paths`.
2. For item 2, decode each path on its own with `fatal: true`. Leave out a path that fails, or show it with a mark. Say which in the pull request, with what comparable products do, or say that no data exists.
3. For item 3, make no change unless the fix of item 2 gives a shared helper. Say so in the pull request.

## Acceptance check

- A `.gitmodules` path that is not UTF-8 goes to `refused`, not to `paths` with U+FFFD.
- A file whose name is not UTF-8 shows in the @ list as the pull request chose, or is left out.
- `bun preflight` passes.

## Tests

One runner test, bug name "a .gitmodules path that is not UTF-8 names another folder". A Mac disk may refuse a name that is not UTF-8 (not measured), so the test may skip on macOS. No test for items 2 and 3: the effect is cosmetic.

## Dependencies

PR 850 (merged) reads the names of the changes view as bytes. It did not change the three reads of this issue (read on 195be5f48).

<!--
Sources of each fact:
- submodulePaths reads .gitmodules through git: read, runner/github/git.ts:871-906 on origin/main 195be5f48.
- git output is decoded with new TextDecoder().decode (no fatal mode): read, runner/github/limited.ts:103 on origin/main 16bfeec55.
- later-run.ts calls submodulePaths: read, runner/drivers/claude/later-run.ts:446 on origin/main 16bfeec55. The effect of a wrong path there: not measured.
- The @ file list decodes with Buffer.toString("utf8"): read, runner/files/file-list.ts:275 on origin/main 16bfeec55. The name shows wrong: read. A failed pick: not measured.
- The watcher turns names into text and passes them to check-ignore: read, runner/thread/changes.ts:1740 and :1608-1613 on origin/main 195be5f48.
- check-ignore gets the paths as UTF-8 text on stdin, so a path that is not valid UTF-8 may not match: read, not measured, runner/thread/changes.ts:1612 on origin/main 195be5f48.
- The safety read every 5s: read, runner/thread/changes.ts:1377 on origin/main 195be5f48.
- hookNames decodes with fatal: true: read, runner/github/git.ts:119 on origin/main 16bfeec55.
- A Mac disk (APFS) refuses a name that is not UTF-8: not measured here.
-->
