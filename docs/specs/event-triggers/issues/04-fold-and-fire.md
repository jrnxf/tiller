# Fold and fire

Status: built in PR 1095. Changed from the plan:

- The settle is a job of the queue (`platform/automations/settle.ts`). The door and the run tracker add the job in their own transaction (`wakeEventsIn`). So the settle has the retries, the push and the mailbox of each other fire, a fire that fails does not make the runner report the same events for ever, and a stop of the service loses nothing. The door has no work after its commit.
- The same job wakes when the first event that waits gets 12h old. Without it, an event that waits for the owner is `missed` only at the next report.
- The reason of a `missed` row is that of the wait, not always `runner_away`: an event that waited for the owner says `waits_on_you`.
- `automation_runs` gets `event_words` and `catch_up` beside `events`. `detail` cannot hold the events, because the end of the run writes its answer there.
- A pause and a change of the trigger end the wait of the events (a `skipped` row, reason `changed`). A delete keeps them for a restore. The time of the last resume is stored, so events of a pause that the runner never saw start nothing.
- A reminder on an event with no thread takes a `runner`. The API refuses an event trigger with no runner.
- The run does not get the events in its first message yet. `AutomationFire.events` holds them for the event block.

Wave 2. Spec: [event triggers](../spec.md), sections 5.8 and 5.12.

## What

1. The settle of an automation with an event trigger, in the transaction of the door, in the order of spec section 5.8: too old, a run works or waits or its command waits, the daily cap, else one run with each event that waits.
2. The settle also runs when a run of the automation ends. The run tracker (`platform/automations/track.ts`) calls it.
3. A run of events goes through the act of a run (`platform/automations/act-run.ts`), with the events in its fire. The command, the mailbox, the check of the mode and the 12h take-back are the ones of a time trigger.
4. `automation_runs` gets the column `events`. `detail` holds the first event in words. A run of two or more events after an absence of the runner gets the mark "catch-up".
5. A `missed` row counts the events that were more than 12h old, with the reason `runner_away`, and sends one push. A `skipped` row counts the events over the daily cap.
6. A command of an event run that is taken back after 12h puts its events in the `missed` row.
7. A reminder with an event trigger: one push and one line for each settle, with the line of spec section 5.8. No model runs.

## Why

This holds the two rules that the owner fixed for each automation: one catch-up run, and no second run beside the first. An event during a run must wait, not vanish.

## Acceptance check

- The bug tests below pass with a test clock.
- An automation at its daily cap writes one `skipped` row for ten events.
- `bun preflight` passes.

## Tests

1. "a night of sleep starts one run for each event"
2. "a pull request that opens during a run gets no run"
3. "a second run starts while the first waits on the owner"
4. "an event of two days ago starts a run" (one test with the first)
5. "reports and settles at one time start two runs or lose an event"
6. "ten events over the daily cap fill the history with ten rows"
7. "the events of a command that its Mac never took are lost"
8. "an automation starts for an event from before its pause ended"
9. "a settle that fails on each try leaves its events for ever"
10. "a reminder on an event does not say what happened"
11. "a reminder on an event saves with no Mac that reads GitHub"

## Dependencies

The door.
