# The trigger list for the runner

Status: built in PR 1087. Changed from the plan:

- No runner names `triggers.github` yet. The runner names it when `openHubLine` gets a holder of the list (`runner/events/triggers.ts`), and the loop passes the first one. So no state of `main` says that events work before the reads exist. Until then each event automation shows the state "too old".
- The state of item 5 is in the API: `eventTrouble: "runner_too_old"` on the automation. The sentence on the screen comes with the receipt, the list and the detail view.
- The list has a `checks` part for `check.failed`: the default branch, the named branches and the pull requests. An event name and a list of branches cannot tell these apart.
- The hub reads the triggers after each change of an automation, and sends a list only when it differs from the last one on that line. A failed read closes the line, so the runner connects again and gets the list.
- The runner tells "no list yet" from "an empty list". Only the empty one may clear what it remembers of its reads. Else a restart would drop the events of the time that it was off.

Wave 2. Spec: [event triggers](../spec.md), sections 5.11 and 5.13. It changes the thread protocol, so it goes through the protocol spec (decision 0014, item 5).

## What

1. A new frame from the hub to the runner, `triggers`, in `chat/protocol/line.ts`: for the source `github`, each repository with its events and its branches. It holds no prompt and no id of an automation.
2. A new feature name in `RUNNER_FEATURES`: `triggers.github`. The hub sends the frame only to a runner that names it in `hello`.
3. The hub sends the frame after `welcome`, and after each write that changes the list: a save, a pause, a resume, a delete, a restore, and a change of the runner of an automation.
4. The list holds only active automations whose runner it is. An empty list is sent too, so the runner stops its reads.
5. An automation with an event trigger whose runner does not name the feature shows the first state of spec section 5.11. It stays active and starts nothing.
6. Keep the schema of the frame loose, and refuse a bad value in the runner with a log line. A frame that the schema rejects closes the whole line.

## Why

The runner must read only what an active automation needs, and stop at a pause with no poll of the service.

## Acceptance check

- A pause of the one automation of a repository sends a list with no entry for it.
- A runner with no feature gets no frame, and its line stays open.
- `bun preflight` passes.

## Tests

1. "a paused automation still costs a read each minute"
2. "an older runner closes its line on the new frame"

## Dependencies

The trigger shape.
