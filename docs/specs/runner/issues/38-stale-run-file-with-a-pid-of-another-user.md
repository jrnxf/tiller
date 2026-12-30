# A stale run file whose pid now belongs to another user blocks every stop

Status: done in PR 955. EPERM on signal 0 also counts as another user, so a host with `hidepid`, where ps cannot see the pid, is covered. A stop as root skips the uid check, because root may stop the runner of any user. Measured before the fix on macOS 26 (uid 501): a run file with pid 1 (root) got `start-changed` on each stop, because `lsof -a -p 1 -d txt -Fn` prints nothing for a process of another user. So macOS had the bug as well, and one uid check by `ps -o uid=` covers both systems.

Spec: [the runner](../spec.md), section 5.19, the start and stop commands (added by PR 816).

## What happens

The runner ends, and its run file stays. Later the system gives the same pid to a process of another user. Then on Linux:

1. `ps` gives a start time that differs from the run file, so the state is `gone` (`runner/remote/start.ts:237`).
2. `mayRunRunner` reads `/proc/<pid>/exe` (`runner/remote/start.ts:204`), which gives EACCES for a process of another user. So the binary is null.
3. A null binary counts as "may run the runner" (`runner/remote/start.ts:262-266`), so `stop` answers `start-changed` and keeps the run file (`runner/remote/start.ts:449-458`).
4. Each later `stop` gives the same answer. The remove script stops first, and a `start-changed` answer makes it exit 3 (`desktop/main/remote/install.ts:287-289` and `:308-314`). So the remove always refuses too.

The owner cannot remove the runner from that machine until the pid ends or someone deletes the run file by hand.

## What to do

On Linux, when the uid of the pid (from `/proc/<pid>/status`) is not the uid of the command, count the runner as gone. A runner that `start` started runs as the same user, so a process of another user cannot be it.

On macOS, it is unknown whether `lsof` gives the binary of a process of another user. Measure it, and apply the same rule there if `lsof` gives no binary.

## Acceptance check

- On Linux, a run file whose pid is a live process of another user: `stop --json` gives `ok: true`, and the run file is gone.
- A run file whose pid is our own runner with a changed start time still gives `start-changed`, as today.
- The remove script then removes the runner binaries.

## Tests

One test in `runner/remote/start.test.ts`, bug name "a stale run file whose pid belongs to another user gives start-changed on every stop". The test can use pid 1 when pid 1 belongs to another user. It skips as root. It also skips on Linux when pid 1 has the uid of the test, as in a container that runs the tests as non-root (runner issue 40).

## Dependencies

PR 816 (merged) added the start and stop commands in `runner/remote/start.ts`. Runner issue 37 changes the same `stopRunner`. The one that lands second rebases on the other.

<!--
Sources of each fact:
- start-changed on every stop for a pid of another user's process, /proc/<pid>/exe gives EACCES, the binary is null, the remove always refuses: measured by the PR 816 round 4 re-check with pid 1 and a ps that fails. The real-ps path was only read by the reviewer.
- The error is on the safe side, and the behavior is old: the round 4 re-check says so.
- The proposed fix (uid from /proc/<pid>/status): the round 4 re-check's proposal.
- runState gives gone when the start time differs: read, runner/remote/start.ts:237 on origin/main 16bfeec55.
- processBinary reads /proc/<pid>/exe and gives null on any error: read, runner/remote/start.ts:200-208 on origin/main 16bfeec55.
- A null binary makes mayRunRunner true, and stop answers start-changed and keeps the run file: read, runner/remote/start.ts:254-266 and :449-458 on origin/main 16bfeec55.
- The remove script exits 3 on start-changed, and runs stop_runner before rm: read, desktop/main/remote/install.ts:287-289 and :308-314 on origin/main 16bfeec55.
- Section 5.19 is the start and stop commands: read, docs/specs/runner/spec.md:724 on origin/main 16bfeec55.
- Whether lsof gives the binary of another user's process on macOS: unknown.
- Pid 1 can have the uid of the test in a container that runs the tests as non-root: from the PR 816 review, read, not measured here. The skip rule is in runner issue 40.
-->
