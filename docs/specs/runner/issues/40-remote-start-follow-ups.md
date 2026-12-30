# Three follow-ups of the remote runner start

Status: done in PR 960. Measured before the fix: with a socket that takes each connection and never answers, `startRunner` with a 500ms start wait returned after 5005ms. After: within the wait plus at most 1s, the least time of the last read, so a runner that serves late but answers slowly is not stopped. Item 3 skips by `ps -o uid= -p 1`, which works on Linux and macOS, not by `/proc/1`.

Spec: [the runner](../spec.md), section 5.19, the start and stop commands. The notice is in [the desktop shell](../../desktop-shell/spec.md), section 5.26, a machine over SSH.

These three items are small, and they touch the start and stop commands. One pull request can fix all three.

## 1. The logind drop-in file must end in `.conf`

### What happens

Three texts tell the host admin to put `KillUserProcesses=no` in a file under `/etc/systemd/logind.conf.d/`. The sheet says "a file under", and both specs say "a drop-in file under":

- the notice of the machine card (`web/src/components/machines/ssh-machine-sheet.tsx:395`),
- the desktop shell spec (`docs/specs/desktop-shell/spec.md:690`),
- the runner spec (`docs/specs/runner/spec.md:737`).

logind reads only the files of that folder whose names end in `.conf`. An admin who picks another name sees no change.

### What to do

Change the three texts to name the rule and an example: "a file whose name ends in `.conf` under `/etc/systemd/logind.conf.d/`, such as `90-keep-processes.conf`".

## 2. One read of the runner can run 5s past the start wait

### What happens

`startRunner` sets one wait for the whole command (`runner/remote/start.ts:347-349`). Section 5.19 says: "One call waits up to 15s in all for a runner to answer on its socket." (`docs/specs/runner/spec.md:728`)

Each `readInfo` call has its own limit of 5s (`INFO_TIMEOUT_MS`, `runner/remote/start.ts:49` and `:278`). `startRunner` calls it at `runner/remote/start.ts:354` and `:384`, and `waitUp` calls it at `:337`. None of them checks the time that is left. So a read that starts near the end of the wait can end up to 5s after it.

### What to do

Pass the deadline to `readInfo`, and give the fetch this signal: `AbortSignal.timeout(Math.min(INFO_TIMEOUT_MS, Math.max(0, until - performance.now())))`. Keep the 5s limit for the read of `stopRunner` (`runner/remote/start.ts:463`), which has no such wait.

## 3. A test assumes that pid 1 belongs to another user

### What happens

The test "a live pid of another user keeps its run file when ps fails" (`runner/remote/start.test.ts:525-559`) writes a run file with pid 1. It skips only as root (`runner/remote/start.test.ts:527`). In a container that runs the tests as a user that is not root, pid 1 can belong to that same user. Then signal 0 gives no `EPERM`, `/proc/1/exe` is readable, and the test fails.

### What to do

Also skip the test on Linux when `statSync("/proc/1").uid === process.getuid()`.

## Acceptance check

- The three texts name the `.conf` rule and the example.
- With a socket that accepts a connection and never answers, `start --json` ends within the start wait plus 1s.
- The pid 1 test skips in a container whose pid 1 has the uid of the test, and runs on a normal Linux host.
- `bun preflight` passes.

## Tests

- Item 2: one test, bug name "a read of a runner that does not answer runs 5s past the start wait". It uses a short `startWaitMs` and a socket that never answers, and checks the time of the call.
- Items 1 and 3: no new test. Item 3 fixes a test.

## Dependencies

Runner issue 37 changes `stopRunner`, which calls `readInfo` (`runner/remote/start.ts:463`). The one that lands second rebases. Runner issue 39 changes the same notice text. The one that lands second rebases on the other. Runner issue 38 adds a test that uses pid 1, so it uses the skip rule of item 3.

<!--
Sources of each fact:
- stopRunner calls readInfo: read, runner/remote/start.ts:435 and :463 on origin/main 16bfeec55.
- The three texts name a file under /etc/systemd/logind.conf.d/ with no .conf rule (the sheet says "a file under", both specs say "a drop-in file under"): read, web/src/components/machines/ssh-machine-sheet.tsx:395, docs/specs/desktop-shell/spec.md:690 and docs/specs/runner/spec.md:737 on origin/main 16bfeec55.
- logind reads only *.conf files in logind.conf.d: read, logind.conf(5) on man7.org (the SYNOPSIS lists /etc/systemd/logind.conf.d/*.conf).
- The notice is in desktop shell section 5.26: read, docs/specs/desktop-shell/spec.md:690 sits under the 5.26 heading (:682) on origin/main 16bfeec55.
- One wait for the whole command: read, runner/remote/start.ts:347-349 on origin/main 16bfeec55.
- The 15s quote of section 5.19: read, docs/specs/runner/spec.md:728 on origin/main 16bfeec55.
- INFO_TIMEOUT_MS is 5_000 and readInfo uses it: read, runner/remote/start.ts:49 and :278 on origin/main 16bfeec55.
- The readInfo calls in the start: read, runner/remote/start.ts:337, :354 and :384 on origin/main 16bfeec55. The review cited :353 and :382.
- A read can end up to 5s past the wait: read, not measured.
- The pid 1 test and its skip: read, runner/remote/start.test.ts:525-559 and :527 on origin/main 16bfeec55.
- Pid 1 can have the uid of the test in a container that runs the tests as a user that is not root: from the review of PR 816, read, not measured.
-->
