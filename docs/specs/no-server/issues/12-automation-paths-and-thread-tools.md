# The automation paths and the thread tools

Status: not started.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.3 and 5.8.

## What

1. The runner serves `/v1/automations` and its parts with the same bodies as `platform/http/routes/automations.ts`, on the socket and at the door.
2. The tools of a thread (`runner/tools/automations.ts`) call the clock in the same process, not the hub.
3. A change of an automation reaches each open list through the event stream of the list.

## Why

The screens and the agents need the clock.

## Acceptance check

- Each act of the page works against the runner: make, change, pause, resume, run now, delete, restore, history, settings.
- An agent makes an automation with no hub paired.

## Tests

- "the agent says that it needs a hub to make a reminder"
- "I paused an automation on the phone and it still ran"

## Dependencies

11, 03.
