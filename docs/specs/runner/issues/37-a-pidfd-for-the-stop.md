# A pidfd for the stop

Status: built in the PR of branch `fix/pidfd-stop`. The step 1 gate passed on both targets (see "Step 1 results").

On Linux, `stop` checks the runner of the run file, then signals its pid. A pid that the system gives to another process between the check and the signal gets the `SIGTERM`. This issue holds a pidfd across that gap, so the signal reaches only the process that the check saw. Spec: [the runner](../spec.md), section 5.19. Code: `stopRunner` in `runner/remote/start.ts`, on main 16bfeec55.

Each claim below names its basis: read, measured or not measured.

## Why

- **The gap.** `stopRunner` (line 435) runs the check at line 438. `runState` reads the start time of the pid with `ps -o lstart=` (`processStart`, line 175) and its binary from `/proc/<pid>/exe` (`processBinary`, line 200, the read at line 204). Line 475 then sends `process.kill(run.pid, "SIGTERM")`. The check waits for the `ps` child process, so time passes between the two lines. If the runner ends in that time, and the system gives its pid to a new process, the new process gets the signal. Basis: read.
- **The spec promise.** Section 5.19 says: "A pid that the system gave to another process gets no signal." (`docs/specs/runner/spec.md:733`) That holds at the time of the check, not at the time of the signal. Basis: read.
- **The risk.** The window is the time between the check at line 438 and the kill at line 475. A hit needs three events in that window: the runner ends, the system reaps it, and the system gives its pid to a new process. Basis: read. How often this happens is not measured.

## Facts

- **pidfd_open and pidfd_send_signal.** `pidfd_open` came in Linux 5.3 and `pidfd_send_signal` in Linux 5.1. Each man page says that glibc provides no wrapper, so a caller uses `syscall(2)`. Basis: read, [pidfd_open(2)](https://man7.org/linux/man-pages/man2/pidfd_open.2.html) and [pidfd_send_signal(2)](https://man7.org/linux/man-pages/man2/pidfd_send_signal.2.html), Linux man-pages 6.20. But glibc 2.36 added `pidfd_open` and `pidfd_send_signal` as functions. Basis: read, [glibc NEWS](https://sourceware.org/git/?p=glibc.git;a=blob;f=NEWS), Version 2.36. Which glibc the hosts run is not measured.
- **Why a pidfd closes the gap.** The man page of `pidfd_send_signal` says that a PID file descriptor is "a stable reference to a specific process", and "if that process terminates, pidfd_send_signal() fails with the error ESRCH". A plain pid can be recycled, so "the sender may accidentally send a signal to the wrong process". Basis: read, the same page.
- **The arguments.** With `info` as a null pointer, `pidfd_send_signal` acts as `kill` from the caller. `flags` 0 is valid for both calls. Basis: read, the same pages.
- **The syscall numbers.** `pidfd_send_signal` is 424 and `pidfd_open` is 434, in the [x86_64 table](https://raw.githubusercontent.com/torvalds/linux/master/arch/x86/entry/syscalls/syscall_64.tbl) and in the [generic table](https://raw.githubusercontent.com/torvalds/linux/master/include/uapi/asm-generic/unistd.h). Basis: read. That arm64 uses the generic table was not read from the arm64 files.
- **macOS has no pidfd.** The STANDARDS line of both man pages says "Linux". So the Mac host (the `arm64` target of `scripts/build-runner.ts`) and every test on a Mac keep the gap. Basis: read.
- **Bun has no pidfd call.** On Bun 1.4.5, no key of `Bun`, of `process` or of `os` names a pidfd. `process` has only `kill` for a signal. Basis: measured (on a Mac). So the call needs `bun:ffi`: the functions of glibc 2.36 or newer, or else the raw syscalls through `syscall(2)` of libc.
- **`bun:ffi` is experimental.** The Bun docs say: "`bun:ffi` is **experimental**, with known bugs and limitations. Do not rely on it in production." They name a Node-API module as the stable path. Basis: read, [Bun FFI](https://bun.sh/docs/api/ffi).
- **`bun:ffi` in a compiled binary.** The FFI page says nothing on `bun build --compile`. Whether `bun:ffi` works in the compiled binary of `linux-x64` and of `linux-arm64` is not measured. Bun's own FFI test opens `libc.so.6` with `dlopen` under `bun test` (read, [ffi.test.js](https://github.com/oven-sh/bun/blob/main/test/js/bun/ffi/ffi.test.js)), not in a compiled binary.
- **`syscall(2)` takes a variable count of arguments.** A `dlopen` symbol of `bun:ffi` has a fixed list of arguments. Basis: read, [Bun FFI](https://bun.sh/docs/runtime/ffi): each symbol declares one `args` array of types, and the page names no variadic form. Whether a fixed list works for `syscall` on x64 and on arm64 is not measured. The two glibc functions take a fixed list, so they avoid this question. Basis of the last sentence: read, [`sys/pidfd.h`](https://sourceware.org/git/?p=glibc.git;a=blob;f=sysdeps/unix/sysv/linux/sys/pidfd.h;hb=glibc-2.36) of glibc 2.36.
- **The Linux targets use glibc.** `bun-linux-x64` and `bun-linux-arm64` link glibc. Basis: read, [Bun executables](https://github.com/oven-sh/bun/blob/main/docs/compiler/executables.mdx).
- **CI.** The `check` job runs `bun run check` on `ubuntu-latest`. The `runner-linux` job builds the three targets and runs only the `linux-x64` binary. No job runs the `linux-arm64` binary. Basis: read, `.github/workflows/ci.yml`.

## What

1. **The gate: measure `bun:ffi` in the compiled binary.** Write a throwaway probe, not committed. It opens libc with `dlopen`, starts a child process, and calls `pidfd_open(pid, 0)`, then `pidfd_send_signal(fd, 15, null, 0)`. It tries the glibc functions first, and uses `syscall(434, pid, 0)` and `syscall(424, fd, 15, null, 0)` only if libc has no such symbol. Then it starts a second child, opens its pidfd, lets the child end, reaps it, and sends again. Build the probe with the Bun version of `package.json` and the `bun build` options of `scripts/build-runner.ts`, for `linux-x64` and for `linux-arm64`. Run each binary on a Linux host of its CPU. It passes when, on both targets:
   - `pidfd_open` returns a descriptor of 0 or more,
   - the first send returns 0, and the child ends by `SIGTERM`,
   - the send to the reaped child returns -1 with `errno` `ESRCH`.

   Record the outputs, the Bun version, the kernel version and the glibc version in this file. If a step fails on either target, record the output and close this issue as won't-do.
2. **The stop on Linux.** In `stopRunner`, on Linux only:
   - Open the pidfd of `run.pid` first.
   - Then run `runState`. The check then sees the process that the pidfd holds, or a new process that fails the check.
   - Send `SIGTERM` through the pidfd, then close it. If the runner ends after the check, the send fails with `ESRCH`, and no process gets the signal.

   This order is a design. It is not measured.
3. **The errors.**
   - `ESRCH` from `pidfd_open`: no process has the pid, so the runner is gone. This is the `gone` path of today: `mayRunRunner` gets `ESRCH` from signal 0 (line 259), and the stop removes the run file (line 460). Basis: read.
   - `ESRCH` from the send: the runner ended after the check. This is the `ESRCH` path of today (line 477).
   - `ENOSYS` (a kernel older than 5.3), or a failed `dlopen`: use `process.kill` as today. Which kernels the hosts run is not measured.
4. **macOS.** No change. Section 5.19 gets one sentence: on macOS, a gap stays between the check and the signal.

Keep the `bun:ffi` part in one small module that only the Linux path calls.

## Step 1 results

Measured on 2026-12-26 with Bun 1.4.5 (the version of `package.json`), probe built with `bun build --compile --target=bun-linux-x64` and `--target=bun-linux-arm64`. Each run printed: `pidfd_open` gave a descriptor of 0 or more, the first send gave 0 and the child ended by `SIGTERM`, and the send to the reaped child gave -1 with `errno` 3 (`ESRCH`).

| Target | Host | Kernel | glibc | Path | Result |
| --- | --- | --- | --- | --- | --- |
| linux-x64 | a Linux host | 7.0.2 | 2.41 | glibc functions | pass |
| linux-x64 | Debian bullseye container on that host | 7.0.2 | 2.31 | `syscall(2)`, 5 `i64` arguments | pass |
| linux-arm64 | Debian trixie container in an arm64 Linux VM | 6.8.0 | 2.41 | glibc functions | pass |
| linux-arm64 | Debian bullseye container in that VM | 6.8.0 | 2.31 | `syscall(2)`, 5 `i64` arguments | pass |

So a fixed list of 5 `i64` arguments works for the variadic `syscall` on both CPUs (measured). The acceptance check of the compiled binary ran with a throwaway runner whose `process.kill` path threw: `stop --json` gave `"stopped":true` on `linux-x64` (the Linux host) and on `linux-arm64` (the trixie container), so the signal went through the pidfd. Basis: measured.

## What it does not do

- The wait after the signal (lines 484-488). It reads the pid again, but sends no signal.
- A wait on the pidfd for the end of the runner, in place of the poll.
- A Node-API module. It needs a native build for each target.
- macOS. It has no pidfd.

## Acceptance check

- Step 1 is in this file, with its outputs for `linux-x64` and `linux-arm64`. If it failed, the issue is closed as won't-do, and nothing else below applies.
- On Linux, the test of "Tests" passes in the `check` job. On a Mac it skips.
- The stop tests of `runner/remote/start.test.ts` pass on Linux and on a Mac.
- The compiled `linux-x64` binary stops a runner with `stop --json` through the pidfd. The `linux-arm64` binary does the same on an arm64 Linux host. No CI job runs the `linux-arm64` binary, so that check is by hand and goes in the pull request.
- `bun preflight` passes.

## Tests

1. "on Linux, the stop does not signal a process that took the pid of the runner after the check". The test opens the pidfd of a child process, lets the child end, reaps it, and shows that the send fails. A plain test cannot make the system give the pid to a new process, so it proves the guard on the reaped child. Linux only.

## Dependencies

Runner 38 also changes `stopRunner` and `runner/remote/start.ts`. Runner 40 changes `readInfo` in the same file, which `stopRunner` calls. Each one that lands later rebases on the ones before it. PR 816 added `stopRunner` and issue 36.
