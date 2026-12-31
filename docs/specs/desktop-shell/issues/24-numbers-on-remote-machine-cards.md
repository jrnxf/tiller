# A machine over SSH shows its state and no numbers

Status: built in PR 1221. The runner part is built in PR 1200.

Spec: [the desktop shell](../spec.md), section 5.24, the gaps (the row "The numbers of a machine over SSH"), and section 5.26, a machine over SSH. The answer of the runner: [the thread protocol](../../thread-protocol/spec.md), section 5.31.

## What happens

The Machines card of a machine over SSH shows the state of the last connect, the host, the system, the CPU and the runner version. It shows no numbers: no live runs, no load, no memory and no disk. The card of This Mac lists its live threads, and shows no load, no memory and no disk.

## Why

The owner cannot see if a remote machine is busy or full before starting a thread on it.

## What was measured

Step 1 of the plan, on Linux in an LXC container with 12 processors:

- `GET /v1/info` gave the kind, the id, the name, the versions, the GitHub sign-in and `checksRunnerId`. It gave none of the four numbers.
- One read of `GET /v1/machine` takes 0.4ms over the socket (median of 300, the slowest 1% took 0.7ms). `/proc/meminfo` is half of it.
- `os.totalmem()` gave 31 GiB in a container of 16 GiB, so the runner reads `/proc/meminfo`.
- The route answers through a real `sshd`, the connection of the app and its bridge. It also answers a paired page at the door. A page with no credential gets 401.

## Changed from the plan

- The numbers are not in `GET /v1/info`. They have a route of their own, `GET /v1/machine`. An app reads the info at a connect and keeps it in its saved copy, so numbers there would be old.
- The tunnel is on main (`desktop/main/remote/tunnel.ts`), so nothing blocks this ticket.
- The card of This Mac showed no load, no memory and no disk, so there was no example to follow. The owner picked four labeled numbers with bars on mocks. Both cards show them.
- A runner with no such route shows no row and no text. The mock had the line "Numbers need a newer runner."
- A number that the runner leaves out keeps its label and says "Unknown", with no bar.
- The page reads the numbers each 5s. Linux makes a new load average in that time, and one read takes 0.4ms.
- The disk counts in blocks of `frsize`, as `df` does, not `bsize`.

## What is left

Compare `memory` with Activity Monitor on a Mac. The formula comes from `vm_stat.c` of Apple and from the reader of the Stats app. No Mac was at hand to run it.

Not measured: Docker, and a machine with ZFS.

## Acceptance check

- The card of a machine over SSH with a runner up shows live runs, load, memory and disk.
- A machine that is down shows its state and no stale numbers.
- A number that the runner leaves out does not show as 0.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

- `web/src/api/machine-numbers-view.test.ts`: a disk with some MB left says "0 GB free", and a number that the runner left out reads as 0.
- `runner/system/machine.test.ts`: a healthy Mac looks full, a missing line reads as 0, and a hung disk holds the answer.
- `runner/server/door.test.ts`: a phone gets 404 for the numbers.
- `runner/server/server.test.ts`: a machine with a turn that runs says that it runs nothing.
