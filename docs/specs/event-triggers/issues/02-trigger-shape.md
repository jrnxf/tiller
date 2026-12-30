# The trigger shape

Status: built in PR 1084. Changed from the plan:

- The table needed a migration, with no change of a column. A check of 0089 refused an active automation with no `next_at`. Migration 0095 makes it hold for a time trigger only. So the door takes 0096, and fold and fire takes 0097.
- The events, the report and its answer, the text cleaner, the key and the words of an event are here too (`chat/protocol/automation-events.ts`), because three tasks share them. The checks of a repository name and of a branch name are in `chat/protocol/repository-name.ts`.
- The schemas write a repository name and a label in lowercase, in a trigger and in an event. The key and the filter then compare plain text. The cost: the words show `octo/shop` for a name that the owner wrote as `Octo/Shop`.
- `check.failed` with `pullRequests` takes `from` too. Spec section 5.10 needs it for a pull request from a fork. With no `pullRequests`, `from` is refused.
- The schema refuses an event that has no fact that its filter needs, such as `writer` for an opened issue. An absent `mine` would let an automation start itself.
- An event has no time zone. The daily cap counts the 24h before the run, and the title of a run has the day in UTC.
- The receipt shows the words of the trigger and no Next line. Its editor shows the words with no time controls, and a sentence with a time still changes the trigger. The form comes in its own task.
- An older runner or an app that is still open cannot read a list that holds an event trigger. The line stays open, and a card shows its entry.

Wave 2. Spec: [event triggers](../spec.md), sections 5.1 and 5.13.

## What

1. `automationTriggerSchema` in `chat/protocol/automation.ts` takes the kind `event`, with the source `github`, the four events and the filter of spec section 5.1. A filter field that its event does not use is refused.
2. The words of an event trigger, in the same file as the words of a schedule: "When a pull request opens in owner/name", and the four other sentences of spec section 5.1.
3. `POST` and `PATCH /v1/automations` take an event trigger. They check the repository name with the check of `runner/github/client.ts` (`parseRepository`), moved to the protocol folder so both sides share it.
4. The store: an automation with an event trigger has no `next_at` and no job in the queue. A save, a pause, a resume and a restore remove a job that an earlier time trigger left.
5. The limit check of a save (automations spec 5.10) skips the gap between due times for an event trigger. The limit of active automations counts it.
6. `GET /v1/automations` gives the words of the trigger, and no next times.
7. "Run now" works for an event trigger, with no event.

## Why

Each other task reads or writes this shape. The record must take it with no change of a column, as the automations spec promised.

## Acceptance check

- An automation with each of the four events saves, reads back and shows its words.
- A time automation that changes to an event trigger has no job left in the queue.
- `bun preflight` passes.

## Tests

1. "a change from a time to an event leaves a job that fires at the old time"
2. "a label trigger with no label name saves"

## Dependencies

None.
