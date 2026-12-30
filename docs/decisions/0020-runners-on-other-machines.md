# 0020: Runners on other machines

Status: the owner picked each option on 2026-12-24. The first pull request of the build (PR 805) added the release assets. The add over SSH and the `start` and `stop` commands come in the pull request that adds this file ([desktop shell issue 19](../specs/desktop-shell/issues/19-ssh-machine.md)). The tunnel, the automatic reconnect, the update at connect, the hub pairing and the folder of a new thread come in the next pull request.
Option 2 changed on 2026-12-24 after a measurement: linger does not keep the runner (runner spec 5.19).
Option 2 changed again on 2026-12-28: a Linux host with an active automation gets a systemd user service (runner spec 5.20). A host with no automation keeps the plain process.

Amended on 2026-12-28. No hub exists, so an added machine pairs with none. The Mac app reads it over SSH (decision [0024](0024-tiller-needs-no-server.md)).

## Question

The Mac app adds a Linux box, a home server or another Mac over SSH, and runs threads there. These choices last:

1. Which runner build does a host get, and how does it check the file?
2. How does the runner keep running on the host?
3. Where do trusted host keys live, and what happens when a key changes?
4. Where does the binary live on the host?
5. What does "remove" remove?
6. Does a Mac host get its own binary?

## The data

What comparable products do, read on 2026-12-24: [Claude Code desktop SSH](https://code.claude.com/docs/en/desktop-ssh), T3 Code ([tunnel.ts](https://github.com/pingdotgg/t3code/blob/3998999397dddbb47ef1111bf93c06b4191929bd/packages/ssh/src/tunnel.ts), [command.ts](https://github.com/pingdotgg/t3code/blob/3998999397dddbb47ef1111bf93c06b4191929bd/packages/ssh/src/command.ts), [remote-access.md](https://github.com/pingdotgg/t3code/blob/3998999397dddbb47ef1111bf93c06b4191929bd/docs/user/remote-access.md)), [Zed remote development](https://zed.dev/docs/remote-development) and [VS Code Remote-SSH](https://code.visualstudio.com/docs/remote/ssh).

| Choice | Who does this |
|---|---|
| The build of the host | The exact version of the client: Zed ("The version must exactly match"), T3 Code (`versions/$T3_ARCHIVE_VERSION`), VS Code (a server for each client build) |
| The checksum | T3 Code: the host downloads `SHA256SUMS` itself. The others do not say |
| Keep running | No service manager in any of the four: T3 Code (`nohup`), Claude Code desktop (a helper that "doesn't stop on its own"), Zed (a daemon), VS Code (a server that the client starts) |
| Host keys | Zed and VS Code show the prompt of `ssh`, so `ssh` writes its own file. Claude Code desktop takes a `yes` in a terminal. T3 Code writes nothing |
| A changed key | T3 Code stops and shows the fix. Claude Code desktop has "Trust new key" |
| The folder on the host | A folder for each version in the home folder, in all four: `~/.t3/runtime/versions/`, `~/.zed_server/`, `~/.vscode-server/`, `~/.claude/remote/srv/` |
| Remove | VS Code has a separate "Uninstall VS Code Server from Host". Claude Code desktop gives steps by hand |
| A Mac host | T3 Code ships a macOS archive for Apple Silicon only |

## Decision

1. **The release asset of the app version**, with `SHA256SUMS` that the host downloads itself. A download that does not match is removed.
2. **A plain process that the app starts at each connect**, with `tiller-runner start --json`. No launchd job and no systemd unit. The restart rule resumes a cut turn at the next connect. A Linux host whose logind ends the processes of a session at logout (`KillUserProcesses=yes`) gets a notice that names `KillUserProcesses=no` as the fix. Linger does not keep the runner, because it stays in the session scope of the ssh login (measured, runner spec 5.19). The app does not change the logind settings.
3. **The owner's own `known_hosts`, written by `ssh`** after the owner compares the fingerprint in the app. A changed key stops, and the app shows the `ssh-keygen -R` line. The app writes no SSH file.
4. **`~/.tiller/runner/versions/<version>/`**, one folder for each version. The store stays in the data folder of runner spec 5.2, so each version shares it. The version orders runners (`Bun.semver.order`), and the build is only logged. A host never gets a runner older than the newest one that served its store: `start --json` of an older version starts nothing (runner spec 5.19).
5. **Two actions**: "Remove from this Mac" and "Remove the runner from the host". The store of the host always stays.
6. **`tiller-runner-darwin-arm64`, built on Linux.** It ran on a Mac (PR 805 and [runner issue 36](../specs/runner/issues/36-darwin-arm64-asset.md)). No macOS runner job builds it.

## The options

| Option | Why it lost, or won |
|---|---|
| The release asset of the app version | Picked. What Zed, T3 Code and VS Code do. An app packed between releases meets a release with no asset, and the sheet says so |
| The Mac builds the Linux binary and uploads it | About 200 MB for each target in the app |
| The checksum pinned in the app at pack time | A dev build has no list |
| A user service (launchd or `systemctl --user`) | No product of the four uses one. The service command of the runner stays for an owner who runs it by hand (runner issue 32) |
| A file of trusted keys in the app | Two products of three that trust in the app use the store of `ssh` |
| A "Trust new key" button | `ssh` gives no prompt for a changed key, so the app would edit the owner's `known_hosts` |
| One folder, replaced at each update | The four products keep a folder for each version |
| One remove that also deletes the store | The threads of the host would go |
| A macOS runner job that builds and signs ad hoc | About 10 times the cost of a Linux minute for each release, and the binary built on Linux ran |

## The reach

The app runs `ssh` with the owner's config, keys and agent, as a terminal would. It adds `BatchMode=yes`, strict host key checking, no forwarding and no TTY. Each script is fixed text on stdin. The host runs the runner as the owner's user there, with no sudo.

## What can reverse it

A host that must bring its runner back after a reboot with no connect. An automation is that case, and runner spec 5.20 holds the change for Linux. A Mac host keeps the plain process. A Mac host over SSH is not measured yet (runner issue 36).
