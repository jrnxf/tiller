# The Automations screens on the runner source

Status: items 1 and 4 built in PR 1168. Items 2 and 3 wait for the saved copy (issue 08) and the outbox (issue 09). Changed from the plan:

- A machine is each source of the thread list that is a runner. The app follows one runner today, so the list joins two or more only after issue 17 adds the sources. The screens need no change for that.
- Until item 2 is built, a machine that does not answer gets one line with its name. The rows that it gave before stay, with their buttons off.
- Until item 3 is built, the form cannot pick a machine that is off, and a change for it is refused. It never goes to another machine.
- An edit cannot move an automation to another machine.
- The count shows the limit of active automations only with one machine, because each machine has its own.
- At the door, the default permission mode shows as text, because the runner refuses its change there.
- The service names no automation read in the `Link` header of a page. That header can send no protocol version, and the page now reads its runners.

Where the rest goes:

- Item 2: the read of one list, `automationsQuery` in `web/src/api/automations.ts`. `awayWords` in the same file is the line that the time of the last step replaces.
- Item 3: the writes in the same file, `makeAutomation`, `actOnAutomation` and `changeAutomation`. The second test below goes with it. `RunnerControl` in `form-fields.tsx` turns a machine that is off away.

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
