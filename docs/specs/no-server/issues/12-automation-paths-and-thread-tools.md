# The automation paths and the thread tools

Status: built in PR 1161. Changed from the plan:

- The paths answer on the socket. The door lists none of them until PR 1160 is merged. It needs one line for each path, and it must take a request with no body for pause, resume, run, restore and the deletes.
- A change of an automation is its own frame of the list stream, `automations`, with no automation in it. The app reads the automations again.
- The tools have no pairing check, so each agent of the owner gets them. The client of the hub for the tools is gone. Only the report of the GitHub events still goes to the hub.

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
