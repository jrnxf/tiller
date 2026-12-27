# Reminders in the runner

Status: not started.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. The clock fires a reminder: one line in its thread and one push, with no model turn, by the rules of `platform/automations/act-reminder.ts`.
2. The line and the push agree after a restart between them.

## Why

It is the light kind of automation.

## Acceptance check

- A reminder sends one push and adds one line, with no model turn.

## Tests

- "my reminder came two times"
- "a reminder used my subscription"

## Dependencies

11, 06.
