# Start the remote runner in a user scope, so a logout does not end it

Status: built in the PR of branch `fix/remote-runner-user-scope`. The owner asked for this follow-up after PR 816.

Spec: [the runner](../spec.md), section 5.19, the start and stop commands (added by PR 816).

## What happens

The Mac app starts the runner over ssh with `exec "$BIN" start --json` (`desktop/main/remote/install.ts:239` and `:266`). `start` detaches the runner with `setsid` (`runner/remote/start.ts:6-8` and `:390-391`), but `setsid` does not move a process out of its cgroup. So the runner stays in the session scope of the ssh login. On a Linux host with `KillUserProcesses=yes`, logind ends that scope at logout, and the runner dies, with linger on or off.

## Research

Each item below was read in its source. None was measured here.

- systemd-run(1), v257, example 5: `systemd-run --scope --user screen` runs a process that is "not part of the session scope".
- logind.conf(5): `KillUserProcesses=yes` "will break tools like screen and tmux, unless they are moved out of the session scope".
- The Arch Wiki (Systemd/User), Debian bug 825394 and the Fedora change KillUserProcesses_by_default all give `systemd-run --user`, with or without `--scope`.
- Linger alone does not keep a plain process alive (Arch forum thread 294348). With linger off, `user@.service` ends at the last logout.
- VS Code Remote-SSH: issue microsoft/vscode-remote-release#1037 says the server dies under `KillUserProcesses`. A maintainer wrote "Maybe we can detect when this systemd option is set and use `systemd-run`." The issue closed as stale.
- code-server runs as a systemd user unit. Zed starts its remote server with a plain spawn on Unix. JetBrains keeps its agent for an idle timeout after a disconnect.
- `systemd-run --user` needs `XDG_RUNTIME_DIR` or `DBUS_SESSION_BUS_ADDRESS` (systemd `bus-util.c` and `sd-bus.c`).
- Some LXC hosts have no user manager. There the call fails with "Failed to connect to bus: No medium found" (a Proxmox forum report).

This repository already starts Claude Code in a user scope with `systemd-run --user --scope --collect`, and checks the private socket of the user manager first (runner spec section 5.3, `docs/specs/runner/spec.md:249`). Basis: read.

The most common approach: start the process as a user unit (`systemd-run --user`, as a scope or a service) with linger on.

## Measured

A measure on a Linux build machine, in a throwaway container with systemd, with PR 816 at head 3f52985e and the real runner:

1. With `KillUserProcesses=yes` and linger on, `systemd-run --user --scope --quiet --unit=<u> <bin> start --json` keeps the runner alive after logout. It was alive at 0s, 5s and 30s, in `user@1000.service/app.slice/<u>.scope`. The JSON line came back. No outer detach is needed: `--scope` returns when `start` returns.
2. With linger off, the runner died before 30s, because `user@1000.service` stopped.
3. Only the plain foreground form keeps the exit code of `start` and the error text of `systemd-run`. The forms with `setsid` always exit 0. One of them gave empty output when no bus existed.
4. With no `XDG_RUNTIME_DIR` and no `DBUS_SESSION_BUS_ADDRESS`, the call exits 1 with "Failed to connect to user scope bus via local transport: $DBUS_SESSION_BUS_ADDRESS and $XDG_RUNTIME_DIR not defined …". In a normal login, `XDG_RUNTIME_DIR` is set, and the call works through `/run/user/1000/systemd/private`, even with no user D-Bus.
5. A second start with the same unit name fails with "already loaded", exit 1.
6. `stop` and the remove script work with the runner in a scope. `stop --json` gave `stopped: true`, and the scope unit went away. The remove script removed `~/.tiller/runner` and kept `store.db`. With a runner from another binary, it exited 3 and ran no `rm`.

For the two rows with a user bus, the measure installed `dbus-user-session` inside the throwaway container.

## What to do

1. On Linux, when `systemd-run` exists, start the runner with the plain foreground form: `systemd-run --user --scope --quiet --unit=<u> <bin> start --json`. Use it in both start scripts of `desktop/main/remote/install.ts`. Keep the exit code and the stderr of the call, so the app shows the real error.
2. **The unit name.** The same name twice fails with "already loaded". Give each start a unique name (for example with the pid of the shell or a random part), or check for a running runner first and skip the start. Say which in the pull request.
3. **No `XDG_RUNTIME_DIR`.** The call then fails with "Failed to connect to user scope bus via local transport: …". Add a fallback: when `XDG_RUNTIME_DIR` is unset and `/run/user/<uid>` exists, set it to that folder and try again (not measured). Else, or when `systemd-run` is missing or fails to reach a bus, start the runner as today, and keep the logout notice of PR 816. Show the error text of `systemd-run` in the log of the start.
4. **Linger.** A scope lives past logout only with linger on. Decide in the pull request whether the app turns linger on (`loginctl enable-linger`) or asks the owner to. It is unknown whether `loginctl enable-linger` works with no root on each host. Measure it.
5. **The JSON line of `start --json`.** `runRemote` writes the line with `process.stdout.write` (`runner/remote/start.ts:517`), in its own short-lived process, outside `useLog`. So the stdout error listener of `useLog` (PR 836) does not cover it. If ssh closes before the line is written, the start process can die from EPIPE while the runner it started lives. Add an error listener on stdout in `runRemote`, or say in the pull request why none is needed.
6. Update the logout notice and section 5.19: with a scope start and linger on, a logout does not end the runner. Runner issue 40 changes the same notice text. The one that lands second rebases on the other.

## How it was built

Measured on 2026-12-26 in a Debian trixie container with systemd 257, sshd, polkitd 126 and `KillUserProcesses=yes`, with a linux-arm64 runner built from main and the start script of this branch:

1. With linger on, the start printed `scope kept`. The runner lived at 0s, 5s and 30s after the ssh session ended, in `user@1000.service/app.slice/tiller-runner-<pid>-<time>.scope`.
2. With linger off, a runner in a scope was gone at 30s: the user manager stops after the last session and takes each scope in it. So with linger off the script starts the runner as before and prints `scope no-linger`, and on a `KillUserProcesses=no` host the runner keeps running as on main (choice, from the review: a scope there would end a runner that lives now). Basis: measured for the scope, read for the user manager stop.
3. A second start while the runner ran gave `started: false` with no "already loaded": each start names its unit `tiller-runner-<shell pid>-<time>` (choice: a unique name).
4. A start with `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` unset took `/run/user/1000` and ran in a scope.

After the review moved the scope behind linger and a `systemctl --user show-environment` probe, the final `start_runner` ran over a plain ssh command session on a Linux host with linger on, with a binary that printed its cgroup and exited 4. With `XDG_RUNTIME_DIR` set and with it unset, it printed `scope kept`, the binary ran in `user@1000.service/app.slice/tiller-runner-<pid>-<time>.scope`, and RC was 4. With no `XDG_RUNTIME_DIR` and no `/run/user` fallback, the probe fails with the same "Failed to connect to user scope bus" line as `systemd-run`. A second review found that a `systemd-run` that fails before `start` runs (such as systemd 232, which has no `--collect`) left the host with no runner. So the inner shell writes a mark file before it runs `start`: with no mark, the script starts the runner as before, and a `start` that ran in the scope never runs twice. The final function ran again on the Linux host with the same result.
5. `stop` gave `stopped` and the scope unit went away. The remove script removed `~/.tiller/runner` and kept `store.db`.
6. **A start that finds the runner running.** It does not move the runner, so the app keeps the scope that it saved at the start that started it (choice, from the review). A runner that an older app started stays in its session scope until it next starts.
7. **Linger (choice: the app does not turn it on).** A plain user over ssh ran `loginctl enable-linger` with rc 0 while polkitd ran: the systemd 257 policy has `allow_any yes` for `set-self-linger`. With no polkitd, it failed with "Could not enable linger: Access denied". The `service` command does not turn linger on either (spec section 5.18), and Claude Code desktop documents the limit. So the card names `loginctl enable-linger`, and `sudo loginctl enable-linger <user>` for a host with no polkit.
8. **The JSON line (item 5).** No listener is needed now: the script runs `start` in a `$(...)` capture, so the stdout of `start` is a pipe to the shell, not to ssh. The shell holds that pipe until `start` ends. Basis: read.

## Acceptance check

On a Linux host with `KillUserProcesses=yes`:

- With linger on, the runner lives 30s after the ssh session ends, in a `.scope` unit under `user@<uid>.service`.
- A second start, while a runner runs, does not fail with "already loaded".
- With `XDG_RUNTIME_DIR` unset, the start takes the fallback, and its log names the error of `systemd-run`.
- `stop` and the remove script work as before.
- With linger off, the app still shows the logout notice.

## Tests

- "a second start with the same unit name fails with already loaded": one test of the start script, with a fake `systemd-run` that fails on a name it saw.
- "a start with no XDG_RUNTIME_DIR fails with no fallback": one test of the start script, with a fake `systemd-run` that prints the bus error and exits 1.
- "the setsid form hides the exit code of start": one test that a failed `start` gives its exit code and its error text to the app.
- The logout itself needs a real systemd and logind. Record it as a measure in the pull request, not as a CI test.

## Dependencies

Runner issue 40 changes the same notice text. The one that lands second rebases on the other. PR 816 (merged) added the start and stop commands, the start scripts and the logout notice.

<!--
Sources of each fact:
- The Mac app runs `exec "$BIN" start --json` over ssh: read, desktop/main/remote/install.ts:239 and :266 on origin/main 16bfeec55.
- start detaches with detached: true (setsid): read, runner/remote/start.ts:6-8 and :390-391 on origin/main 16bfeec55.
- The runner already starts Claude Code in a user scope: read, docs/specs/runner/spec.md:249 (section 5.3) on origin/main 16bfeec55.
- setsid keeps the parent's cgroup scope: measured by the PR 816 round 4 re-check (a Bun.spawn child with detached: true kept its parent's scope).
- The runner dies at logout with KillUserProcesses=yes, linger on or off: measured in podman with systemd 257 and sshd with UsePAM yes, read in docs/specs/runner/spec.md:737 on origin/main 16bfeec55.
- PR 816 reads KillUserProcesses with busctl and shows a notice: read, desktop/main/remote/install.ts:53 and :100, and web/src/components/machines/ssh-machine-sheet.tsx:393-395, on origin/main 16bfeec55.
- Each research item: read by the Option B researcher in its source (man pages from the v257 XML sources, the wiki, bug and forum pages, the issue thread, the Zed source file crates/remote_server/src/server.rs).
- Measured items 1 to 6, and the dbus-user-session install inside the container: measured by the Option B start measure on a Linux build machine, PR 816 head 3f52985e. The full error text after "not defined" is in that report and not in this file's source: unknown.
- runRemote writes with process.stdout.write outside useLog: read, runner/remote/start.ts:517 on origin/main 16bfeec55.
- If ssh closes first, only the start process dies and the runner lives: read, the coordinator's analysis of the PR 836 review. Not measured.
- PR 836 adds the stdout error listener in useLog: read, runner/main.ts:103-109 on origin/main 16bfeec55.
- The fallback with XDG_RUNTIME_DIR=/run/user/<uid>: not measured.
- Whether loginctl enable-linger works with no root on each host: unknown.
-->
