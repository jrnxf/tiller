# A machine over SSH shows its state and no numbers

Status: open. Comes from the plan of the remote runner build. Measure first. Not built. Blocked on 2026-12-26: the tunnel to the remote socket is not on main (e79e35b04). `desktop/main/remote.ts` runs one ssh call for each step and holds no forward, so no route reaches `GET /v1/info` of a remote runner yet.

Spec: [the desktop shell](../spec.md), section 5.24, the gaps (the row "The numbers of a machine over SSH"), and section 5.26, a machine over SSH.

## What happens

The Machines card of a machine over SSH shows the state of the last connect, the host, the system, the CPU and the runner version. It shows no numbers: no live runs, no load, no memory and no disk (`docs/specs/desktop-shell/spec.md:644` and section 5.26, the card).

The gaps table names the source of the numbers: `GET /v1/info` of the runner, through the tunnel to its socket. The tunnel comes in the next pull request of the remote runner build (`spec.md:644`).

## Why

The owner cannot see if a remote machine is busy or full before starting a thread on it.

## What to do

This is decided. The numbers come in a follow-up after the first pull request of the remote runner build. They show on the Machines card, from `GET /v1/info` of the runner through the tunnel.

1. Measure first: which route gives the numbers. The plan of the remote runner build marks it not measured. Check what `GET /v1/info` gives today, and what it lacks.
2. Show the numbers on the card of a machine over SSH, as the card of This Mac shows them.
3. Update the gaps row at `spec.md:644` and section 5.26.

## Acceptance check

- The card of a machine over SSH with a runner up shows live runs, load, memory and disk.
- A machine that is down shows its state and no stale numbers.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

No new test until step 1 picks the route. Then one test of the read of the numbers, if it holds real logic.

## Dependencies

Waits for the tunnel to the socket of the remote runner, the first pull request of the remote runner build.

<!--
Sources of each fact:
- The card has no numbers: read, docs/specs/desktop-shell/spec.md:644 and :691 (section 5.26, the card) on origin/main 78884c641.
- The source of the numbers and the tunnel: read, docs/specs/desktop-shell/spec.md:644 and :684 on origin/main 78884c641.
- The decision and the route not measured: from the plan of the remote runner build.
-->
