# The install refusal always says "Set TILLER_RUNNER_DATA"

Status: done in PR 879. Found in the review of PR 780. The logs path now names `TILLER_RUNNER_LOGS`. A bad path from `XDG_STATE_HOME` gets that text too, not `XDG_STATE_HOME`: a set `TILLER_RUNNER_LOGS` wins over the default at an install (`runner/systemd/unit.ts:227-229`), so it fixes that case too.

Spec: [the runner](../spec.md), section 5.18, the service command.

## What happens

`unitSafe` refuses a path that a systemd unit cannot hold. Its text always ends with "Set TILLER_RUNNER_DATA to a folder without them." (`runner/systemd/unit.ts:117`).

`install()` calls it for the data path and for the logs path (`unit.ts:259-260`). The logs path comes from `TILLER_RUNNER_LOGS`, the pin in the unit, or the default (`unit.ts:229`). On Linux, the default logs folder comes from `XDG_STATE_HOME` (`defaultLogFolder`, `runner/launchd/paths.ts:41-52`). So a bad logs path, or a bad `XDG_STATE_HOME`, gets a text that names the wrong variable.

## Why

The owner sets `TILLER_RUNNER_DATA` as the text says, and the install fails again with the same text.

## What to do

Pass the source of the path to `unitSafe`, and name it in the text: `TILLER_RUNNER_DATA`, `TILLER_RUNNER_LOGS`, `XDG_STATE_HOME`, or the unit that pins the path.

## Acceptance check

- A bad logs path from `TILLER_RUNNER_LOGS` gets a text that names `TILLER_RUNNER_LOGS`.
- A bad default path from `XDG_STATE_HOME` gets a text that names `XDG_STATE_HOME`.
- `bun preflight` passes.

## Tests

One runner test, bug name "a bad logs path tells the owner to set TILLER_RUNNER_DATA".

## Dependencies

[Issue 53](53-refused-install-leaves-an-empty-data-folder.md) changes the same `install()` function. Either can land first.

<!--
Sources of each fact:
- The refusal text: read, runner/systemd/unit.ts:113-120 on origin/main 78884c641.
- install() checks data and logs: read, runner/systemd/unit.ts:256-260 on origin/main 78884c641.
- Where the folders come from: read, runner/systemd/unit.ts:219-230 and runner/launchd/paths.ts:41-52 on origin/main 78884c641.
-->
