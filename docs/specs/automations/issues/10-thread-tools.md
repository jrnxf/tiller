# The thread tools

Status: built in PR 1058. Changed from the plan:

- Each tool that takes a time has an optional input `timeZone`, for a zone or a city that the owner named. Without it, an older app that sends no zone could never make a reminder: the sentence of the spec tells the agent to ask, and the answer had no place to go.
- A `change` with a new time keeps the zone of the automation. When the device is in another zone, the tool asks for `timeZone`, so "make it 10" never moves a Paris time to New York.
- `list` also gives the time now in the zone of the owner. Without it, the agent reads the clock of the machine for "tomorrow".
- A turn that an automation, the watch or another thread started has no words of the owner. In it, only `list` and `pause` work, so no automation makes more automations. The spec said nothing about this.
- A reminder works in each thread mode, because it runs no agent. An automation needs a mode that may change things. An ACP agent has no ranks, so its threads make reminders and no automations.
- The runner checks the live mode of the thread for a `change` and a `resume` too. The service has no copy of a new thread yet.
- The default mode is the narrower of the thread mode and the default of the owner. A thread in a worktree gives its automation the main checkout, because the worktree goes with its thread. Another repository must be one that the owner trusts on that machine.
- The `automation.link` entry has the turn of its call, unlike a `reminder` entry. It holds at most 2,000 characters of the prompt. A pause or a resume that changes nothing writes no entry.
- The runner asks the service only over the credential of an open hub line. With no open line, the tool says that the hub cannot be reached.
- The thread view shows nothing for the entry yet. The tool step shows as each step does. The receipt card is issue 11.
- Each tool refuses an input field that it does not know. A real run gave `change` a field with another name, and the agent told the owner of a change that never came. `change` takes `text` for a reminder and `prompt` for an automation, as `remind` and `automate` do.
- No migration.

Wave 3. Spec: [automations](../spec.md), section 5.12.

## What

1. The tool server `automations` in `runner/tools/`, with the tools of spec section 5.12. It is served only when the runner is paired with a hub.
2. A new optional field on the draft of a message: the IANA time zone of the device. Each app sets it. Update the protocol spec.
3. The tools take the zone of the owner message of the turn. With none, they fail with the sentence of spec section 5.12. They never read the clock of the machine.
4. The tools call the API with the runner credential (`runner/hub/`).
5. The mode of a new automation is at most the mode of the thread (`runner/tools/modes.ts`).
6. Each act writes an `automation.link` entry with the fields after it, and for a change the fields before it.
7. The server text of spec section 5.12: when to remind, when to automate, and to change an earlier one in place of a second one.

## Why

This is the sentence flow. It designs out the wrong zone and the twin.

## Acceptance check

- The bug tests below pass.
- In a real thread, the sentence of the spec gives one reminder, and "make it evenings" changes it.
- `bun preflight` passes.

## Tests

1. "a sentence in a thread on a UTC machine makes a UTC reminder"
2. "a later sentence makes a twin"
3. "a thread in a narrow mode makes an automation in a wider mode"
4. "a thread with no hub offers the automation tools"

## Dependencies

The API.
