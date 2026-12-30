# 19 — Add a machine over SSH

Status: built in the pull request that adds this file. Spec section 5.26.

Spec: [the desktop shell](../spec.md), sections 5.13, 5.23, 5.24 and 5.26. Runner: [section 5.19](../../runner/spec.md), and [issue 36](../../runner/issues/36-darwin-arm64-asset.md). Decision: [0020](../../../decisions/0020-runners-on-other-machines.md).

## What

1. Machines gets "Add over SSH" in the shell. Its sheet asks for a host as ssh takes it (`user@host` or a name of `~/.ssh/config`), then shows four steps as the main process runs them: connect, check, download and start.
2. A host that ssh does not know stops at the connect step with its fingerprint. "Trust and connect" lets ssh write `known_hosts`, and only for the fingerprint that the owner saw.
3. A changed host key, a refused sign-in, a host that does not answer, a host that the runner does not support, a missing release, a failed download and a checksum that does not match each stop with what to do.
4. The install puts the runner of the app version in `~/.tiller/runner/versions/<version>/` after a check against `SHA256SUMS`, and runs `start --json`.
5. Each machine gets a card after This Mac, with its state, Reconnect, "Remove from this Mac…" and "Remove the runner from the host…". The list survives a restart of the app.
6. The runner gets `start --json` and `stop --json` (runner spec 5.19), so a host with no launchd or systemd unit can run it in the background.
7. The release carries `tiller-runner-darwin-arm64`, built on Linux (runner issue 36).

## Why

The owner wants threads to run on other machines (decision 0020). A runner on a host needs a binary, a start that outlives the SSH session, and a host key that the owner trusts. The tunnel and the pairing build on this, so they come in the next pull request.

## Acceptance check

- In the hidden check, a new host shows its fingerprint and `known_hosts` stays empty. After "Trust and connect", `known_hosts` holds the host, the four steps are done, the check step names the system, the runner runs, and the card reads "Runner up". After a restart of the app, the card reads "Runner up" again.
- Over a real `sshd` (`TILLER_SSH_TEST=1`), an unknown key gives `unknown-key`, the app reads the fingerprint that `ssh-keygen -l` gives, a wrong fingerprint is refused, and the right one makes ssh write `known_hosts`. Then a connect with `BatchMode=yes` works.
- A changed host key gives `changed-key`, which has no trust button.
- `start --json` gives one JSON line and leaves a detached runner. `stop --json` stops only a runner of its own binary.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

- `desktop/e2e/ssh-machine.spec.ts`: the add, with a fake ssh that runs the real scripts in a temp home.
- `desktop/main/remote/ssh.test.ts`, `trust.test.ts`, `install.test.ts`: the arguments of ssh, the askpass, the probe and the scripts.
- `desktop/main/remote/ssh.real.test.ts`: behind `TILLER_SSH_TEST=1`.
- `runner/remote/start.test.ts`: the start, the stop and the run file.

## Later

- The tunnel to the socket of the runner, the numbers on the card and the pairing with the hub: the next pull request of the remote runner build.
- A Mac host over SSH is not measured yet (runner issue 36).
