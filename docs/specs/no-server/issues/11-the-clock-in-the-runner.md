# The store and the clock of automations in the runner

Status: not started.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. A step of the runner store for the automations, their runs, their asks, their notes, the settings with the limits, and the last tick. Take the shape from `platform/db/schema.ts`, with no column that only the hub needs.
2. A `runner/clock/` module. One timer ticks each minute, compares the last tick with now, and gives each due slot once. Missed slots fold into one run. A slot more than 12h late is recorded as missed and starts nothing.
3. A run starts its thread through the core of the runner, with no mailbox. The run row and the start agree after a crash at any point.
4. The runner reads its own log to settle a run: started, asks, ended, quiet, note. An automation starts no run while its last one works or asks.
5. The module has the interface `AutomationApi` of `runner/hub/automations.ts`, plus run now, history and restore. This issue opens no path.

## Why

Automations work with no server.

## Acceptance check

- A slot fires once, also after a restart between the row and the start.
- Missed slots fold into one run. A slot more than 12h late starts nothing.
- A rule keeps its time zone across both changes of daylight saving.

## Tests

- "my morning report ran two times after a restart"
- "my Mac slept for a night and started 8 runs"
- "a run from yesterday started this evening"
- "an automation started again while its last run waited for my approval"

## Dependencies

10.
