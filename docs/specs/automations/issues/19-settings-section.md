# The Automations section of Settings

Status: built. Changed from the plan:

- The service changes nothing when a limit gets lower, so the section says it. Under the setting, a line names each active automation that breaks it, with a link, and what happens to it (spec section 5.10). It stays until nothing breaks the limit.
- The same line is under the permission mode, because a narrower mode makes the runs of a wider automation fail.
- The permission mode has one row for each provider with ranked modes, Claude and Codex. The API holds one mode for each provider: the default of a new automation, and the widest that one can have.
- "Runs on" and "Time zone" show what a new automation takes, with no control. No setting holds them: the form and the device give them.
- "Alert when a run waits on you" shows "Always". The service has no setting that turns it off.
- The words of the first two limits also say what holds for a GitHub event.

Wave 4. Spec: [automations](../spec.md), sections 5.10 and 5.15.

## What

1. A section "Automations" in the settings dialog, as the approved mock: the group "Limits" and the group "Defaults for a new automation".
2. It reads and writes `/v1/automations/settings`.
3. "Change your limits" of the limit message opens the dialog at this section.

## Why

The limits are the owner's own defaults, so the owner must be able to change them.

## Acceptance check

- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a lower limit leaves an automation that breaks it with no notice"

## Dependencies

The API. The settings dialog of decision 0022, which is a build of its own.
