# Steps in the pane

Status: in review.

Wave 3. Spec: [the settings dialog](../spec.md), section 5.3, pick 4.

## What

1. Pair a machine and Add over SSH open in the pane as a detail (`machines/pair-machine`, `machines/add-over-ssh`), with the crumb, in place of a sheet over the dialog.
2. A confirm (remove a machine, remove the runner, leave the hub) stays an alert dialog over the settings dialog.
3. Add a repository opens the folder dialog of the system, then "Trust this folder?". That question is a confirm with one path, so it stays an alert dialog, as item 2 says.

## Why

A dialog over a dialog is a layer on a layer: two backdrops, two focus traps and two Esc handlers (decision 0022). A step in the pane has one.

## Acceptance check

- Each step works as before, and its back crumb returns to its section.
- Esc in an alert closes the alert only.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None new. The SSH machine and new folder browser tests follow the step into the pane.

## Dependencies

Issue 02.
