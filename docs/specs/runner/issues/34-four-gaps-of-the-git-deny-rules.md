# Four gaps in the git deny rules of the Claude driver

Status: partly done in PR 949. Case 4 is closed for the `gitdir:` line and the `commondir` file through a link, and for the `.git` link that git cannot read: the walk also pins the real path that the kernel opens, a `.git` link that loops gets its own rule, and a link to a folder that does not exist yet also pins that folder. Case 3 is closed for the five missing patterns of a submodule git folder, under `.git/modules/` and under `.git/worktrees/*/modules/`. These stay open, and each needs a design of its own:

- Case 1 needs the read to open files outside the home folder and the checkout. A rule there can also deny a system file that the owner edits.
- Case 2 needs a parse of each command line (`core.fsmonitor`, `core.sshCommand`, filter drivers) into a program path. A shell command has no single program path.
- The rename part of case 3 and the moved-in folder need a rule that holds a folder whatever its name. An `Edit` deny pattern matches only a path.
- The bare repository part of case 4 needs a warning path that the walk does not have now.

The Claude driver passes `Edit` deny rules from `denyLaterRun` in `runner/drivers/claude/later-run.ts` (issue 26), so that a thread cannot write a git file that runs code later, outside the sandbox. The spec of the runner lists the gaps of those rules under "These gaps stay" (section 5.9). The last four bullets of that list are open in the code. The rules do not use the path helpers of `runner/repositories/path.ts`.

## The gaps

1. **A file that an included file outside the home folder and the checkout names.** `readIncludes` follows `include.path` and `includeIf.<condition>.path` from the global, system and repository configs. At depth 1 or more it skips each file whose real path is not under the home folder or a top of the checkout (`if (depth > 0 && !inOpen) continue`, `later-run.ts:584`). The files that such a file includes get no rule.
2. **A program that a config names by a path that a thread can write.** `core.fsmonitor`, `core.sshCommand` and a filter driver can name a program by its path. No rule covers that path. The only fsmonitor entry in the rules is the hook name `fsmonitor-watchman` (`later-run.ts:83`).
3. **A submodule git folder under `.git/modules/`, and a folder that a thread moves in.**
   - `ANY_DEPTH` (`later-run.ts:125-143`) holds the hooks, `config`, `commondir` and `alternates` of `.git/modules/**`. It has no pattern for the `config.worktree`, `worktrees/*/gitdir`, `branches/`, `remotes/` or `info/grafts` of a submodule git folder.
   - A rename of the folder above these paths gets past the patterns.
   - Exact rules go only to the submodules that `.gitmodules` names (`later-run.ts:402-417`).
   - A folder that a thread moves in from outside, with a `.git` of its own, gets past the nested patterns (`later-run.ts:418-422`). With a new gitlink in the index and no `.gitmodules` entry, the superproject's `git status` then runs the `core.fsmonitor` of that `.git` (measured below).
4. **A bare repository as the cwd, a `gitdir:` line through a link, and a `.git` link that loops.** `walkGitEntries` (`later-run.ts:660`) reads each `.git` above the cwd.
   - It resolves the path of a `gitdir:` line as text, with `resolvePath(folder, gitDir)` (`later-run.ts:687`). The kernel resolves `..` after the link. So the rule can go to a folder that git never opens.
   - It tests each `.git` with `statSync`, through `isFolder` and `isSmallFile` (`later-run.ts:725-755`). For a link that loops, `statSync` throws, both return false, and the entry gets no rule.
   - A bare repository as the cwd gets no warning when its relative `core.hooksPath` gets no rule.

## Measured

Throwaway repositories on a Mac, with git 2.54.0 and Bun 1.4.5, measured case 4 and the moved-in folder of case 3:

- **`gitdir: link/../x`.** The setup: `r/.git` is a file that holds `gitdir: link/../x`, `r/link` is a link to `../far/deep`, and `far/x` is a bare repository from `git init --bare`.
  - `path.resolve("<abs>/r", "link/../x")`, the call of line 687, gives `<abs>/r/x`. That folder does not exist.
  - `git -C r rev-parse --absolute-git-dir` prints `<abs>/far/x`.
  - So git reads the config and hooks of `far/x`, and the rules name `r/x`.
- **A `.git` link that loops.** The setup: `loop/.git` is a link to `.git`.
  - `statSync("<abs>/loop/.git")` throws `ELOOP`.
  - `git -C loop status` fails with "error reading" that `.git`.
- **A folder that a thread moves in.** The setup: `super` is a repository with one commit. `outside/inner` is a repository with one commit, and its `.git/config` sets `core.fsmonitor` to a script that makes a marker file. Then `mv outside/inner super/inner` and `git -C super add inner`.
  - The index of `super` holds a gitlink, `160000 5951f896ac32d00d533f9725dd0652c9fd548cba 0 inner`, and `super` has no `.gitmodules`.
  - No marker exists before the next command. `git -C super status --short` prints `A  inner`, and the marker exists after it.
  - So the superproject's `git status` runs the `core.fsmonitor` of the moved-in `.git`.

The bare-repository part of case 4 and cases 1 and 2 are not measured. Case 3 is measured only for the moved-in folder.

## Acceptance check

- Each of the four cases gets a rule, or stays in the spec list with a measured reason.
- Each rule that closes a case comes with a test of that case.

## Dependencies

Issue 26 (the deny rules of files that run code later).
