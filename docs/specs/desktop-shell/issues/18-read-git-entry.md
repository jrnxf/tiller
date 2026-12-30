# 18 — Read a `.git` entry the way git reads it

Status: built in PR 1004. Reproduced on main 28ed344b1: a thread in a folder below a dangling `.git` link, or below an empty `.git` folder, in a repository could not open its Changes row, because the walk stopped at the stray entry. The owner and mode rule for folders above the thread folder was in topOf already (`unshared`).

Known gaps:

- `GIT_OBJECT_DIRECTORY` and `GIT_DIR` in the runner's environment are not read, and `core.worktree` is not read. Each only narrows the top, as above.
- Git stops its walk at a change of file system (`GIT_DISCOVERY_ACROSS_FILESYSTEM`), and topOf does not. A `.git` on another file system above the thread folder can still widen the top when the owner and mode rule lets it. The fix is small (compare `stat(dir).dev` with the thread folder's), but it would make the disk image test pass at the mount point, so that test would no longer prove the owner rule. Making a disk image whose root another uid owns, with a repository of this user inside, hung `hdiutil create -srcfolder` on the Mac.
- An invalid `.git` file (empty, or a `gitdir: ` that names no repository) makes git stop with "invalid gitfile format". The walk passes over it, so the thread has no Changes rows to open in any case.

The walk in topOf accepts any `.git` entry: an empty file, a dangling link, or a folder that git would not read. Such an entry can sit below git's real top. Then a Changes row resolves from the wrong folder. It shows "The file is gone.", or it opens a different file of the thread at the joined path.

A `.git` entry above the thread folder can also widen the top. Another user can add one to a folder that they own, with any mode, or to one that group or others can write, such as `/private/tmp` or `/Users/Shared` (mode 1777). So topOf widens above the thread folder only when each folder from the folder with `.git` down to the thread folder, both included, has this user or root as its owner, is not writable by group or others, and has no sticky bit. Else the top is the thread folder. The sticky bit gives no write access by itself, so it only narrows the top. These checks do not stop other users where an ACL lets them write, or on an external disk that ignores owners. They do not stop the agent of the thread, which runs as this user. OpenSSH refuses an `authorized_keys` file in a similar way when `StrictModes` is on: `safe_path_fd` guards it (`auth2-pubkeyfile.c`), and `safe_path` in `misc.c` refuses the file when it or a folder above it, up to the home folder, has a group or other write bit (`022`), or an owner that is not the user or a system account such as root (`platform_sys_dir_uid`). OpenSSH does not check the sticky bit. Neither check reads ACLs. A 0755 folder with an ACL that lets everyone add a file or a subfolder takes a `.git` from another user, and that `.git` widens the top. macOS mounts an unknown HFS+ volume on an external disk with owners ignored by default (`man hdiutil`, PERMISSIONS VS. OWNERS). There each folder reads as owned by the user who reads it, so every user can write a folder that its owner can write (not tested on a device). A disk image is different: each folder reads as owned by the user who attached it. An agent that can write a folder above its thread folder that only the owner can write, such as the parent folder of its project, still widens the top. The sandbox write rules of the runner decide whether it can.

The runner takes its top from `git rev-parse --show-toplevel`, which reads `core.worktree`. Each case below only narrows the top:

- A bare dotfiles repository with `core.worktree` set to `~` and no `.git` in `~`: git finds no repository, and the thread has no Changes rows. With `GIT_DIR` in the runner's environment, git's top is `~`, the walk finds no `.git`, and every row resolves from the wrong folder.
- A `.git` folder whose `core.worktree` names a folder above it: git's top is above the walk's folder, so each row resolves from the wrong folder.

With a line, `openInEditor` sends the scheme URL through `shell.openExternal`, so LaunchServices picks the app again and does not use `appPath`. The window is milliseconds long, and an app that registers the scheme already gets every link of that scheme.

1. Accept a `.git` folder only when git would accept it. `HEAD` must hold a valid ref (`ref: refs/…`, a link into `refs/`, or an object id), and `objects` and `refs` must exist under the common folder. This is what `is_git_directory` in git's `setup.c` checks.
2. Accept a `.git` file only when it is a regular file that starts with `gitdir: ` and names a folder that passes the same check. A relative path resolves from the file's folder. This is what `read_gitfile_gently` in `setup.c` checks.
3. Run no git. A repository can set a program in its config.
4. The other way is to have the runner send its top in the thread summary. That changes chat/protocol, so it is not the first choice.

Tests: "a stray .git entry below the repository does not break a Changes row", and "a FIFO in a .git folder above the thread hangs Open in".
