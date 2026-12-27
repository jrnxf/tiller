# The Automations screens on the runner source

Status: not started.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. The Automations page, the form, the receipt in a thread and the settings read each connected machine and join the lists. Each row names its machine when there are two or more.
2. The saved copy keeps the list of automations of each machine. A machine that is off shows it, with the time when it was last in step.
3. A change for a machine that is off waits in the outbox, shows as waiting, and can be taken back.
4. The screens of "no hub" go.

## Why

The owner makes and reads automations with no server.

## Acceptance check

- The page lists the automations of each connected machine.
- The sentence, the summary and the save work in the Mac app and at the door.

## Tests

- "an automation that I made for one machine ran on the other"
- "I paused an automation while my Mac was off and it ran in the morning"

## Dependencies

08, 09, 12.
