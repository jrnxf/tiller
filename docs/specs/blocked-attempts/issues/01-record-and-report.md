# Record the blocks and report them

Status: built in PR 341.
The table, the detection in `platform/blocked/` and `tiller blocked` are on main. PR 412 added the push for a new refused host.

Spec: [blocked attempts](../spec.md).

## What

1. Add the table `blocked_attempts` (migration `0073_blocked_attempts.sql`).
2. Write a row where the service detects each block: a Bash exit code 127, a Bash exit code 137 with a rise of the kill count, a deny of the policy hook, a refusal of the address guard, and a refused line of the egress log at the end of the workspace.
3. Add `tiller blocked [--days N] [--kind <kind>]`. It also reads the denials of the owner from `approvals`.

## Why

A regex over `run_events` found "command not found" in 22 of 192 runs. A regex is fragile, so the service records each block where it knows it.

## Acceptance check

- `tiller blocked` prints one line for each kind and subject, with runs, hits and the last time.
- `bun preflight` passes.

## Tests

1. "a command that is not in the image is missing from the blocked report"
2. "a refused host is missing from the blocked report"

## Dependencies

None.
