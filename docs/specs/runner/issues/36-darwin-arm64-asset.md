# The darwin-arm64 release asset

Status: built in the pull request that adds this file. Spec sections 5.18 and 5.19. Two checks wait (see "Later").

A Mac on Apple silicon that the Mac app adds over SSH needs a runner binary in the release. PR 805 ran a `darwin-arm64` binary built on Linux on a Mac (copied with `scp`): it had no quarantine attribute, an ad-hoc linker signature, and it served its socket. So the Release workflow and the `runner-linux` job of CI now build it with the Linux ones. No job runs on a macOS runner.

## What it does

1. The Release workflow builds `tiller-runner-darwin-arm64` (target `arm64` of `scripts/build-runner.ts`) with the two Linux binaries, and `SHA256SUMS` has three lines.
2. The `runner-linux` job of CI builds the three targets and checks that `SHA256SUMS` has three lines. It runs only the Linux x64 binary.
3. There is no `tiller-runner-darwin-x64`. An Intel Mac gets "unsupported" at the check step.

## The measure

Run on 2026-12-24 at the tree of this pull request, built on a Linux build machine (x86_64) with Bun 1.4.5.

- **Build.** 2 targets in 8.5s and 3 targets in 15.9s with a warm cache. In CI the `runner-linux` job took 5m49s with 2 targets (on main), and 9m26s and 7m40s with 3 targets on two runs of this pull request (measured, from CI). Both runs are under the 15m limit of the job and the 20m limit of the release job.
- **Fetch on a Mac (macOS 26.6.2), with no ssh.** `curl` on the Mac fetched the file over HTTPS through a reverse proxy on a Linux build machine, in front of a short-lived file server there, bound to 127.0.0.1, into a temp folder: 225,499,650 bytes. `xattr -l` showed only `com.apple.provenance`, no `com.apple.quarantine`. `shasum -a 256 -c` gave OK. `codesign -dv`: `flags=0x20002(adhoc,linker-signed)`.
- **Start and stop on the Mac, with a temp HOME.** `start --json` gave `{"ok":true,"status":"up","managed":"plain","started":true,…}` in 2.1s, and the runner had parent pid 1. A second `start --json` gave `started:false` with the same id. `stop --json` gave `{"ok":true,"status":"down","stopped":true}`. The pid was gone and the run file was removed.
- **Over ssh to the build machine (Linux x86_64, OpenSSH 10.0p2), with a temp HOME and a temp `UserKnownHostsFile`.** `start --json` in the first ssh call gave `started:true`. The runner ran in its own session (its session id was its pid). In a second ssh call, the runner still ran, `start --json` gave `started:false`, and `stop --json` gave `stopped:true`.
- **The real sshd test** (`TILLER_SSH_TEST=1`) passed on the Mac (OpenSSH 10.3p1) and on the build machine (OpenSSH 10.0p2). The host key prompt of 10.3p1 has a colon after "key fingerprint is", and the one of 10.0p2 has none. The askpass takes both.

Not measured: a Mac over ssh. No Mac here accepts a key login yet, and the measure makes no change to the owner's ssh setup.

## Later

- [ ] Repeat the fetch, `xattr -l`, `shasum -a 256 -c`, `start --json` and `stop --json` on the first release that holds the asset.
- [ ] Run `start --json` and `stop --json` on a Mac over ssh, once the owner allows a key login there.

## Acceptance

- [ ] The `runner-linux` job builds three targets, `sha256sum --strict -c SHA256SUMS` passes, and the file has three lines.
- [x] A `darwin-arm64` binary built on Linux, fetched over HTTPS, has no quarantine attribute, matches `SHA256SUMS`, starts with `start --json` and stops with `stop --json` on a Mac.
