# The reminder store

Status: built in PR 272.

Wave 1. Spec: [reminders](../spec.md), sections 4.1, 4.2 and 4.4.

## What

1. A migration with the `reminders` table of spec section 4.1, its CHECK constraints and its two indexes. Take a number above every migration on `main`.
2. The same migration adds `reminder` to the `runs.trigger_kind` CHECK.
3. The Drizzle table in `platform/db/schema.ts`, and query functions in `platform/db/reminders.ts`: set, move, cancel, get, list for the screens, and count pending for one agent.
4. Set, move and cancel each run in one transaction with their graphile-worker call (`add_job` or `remove_job`), as in spec section 4.4. The raw SQL call carries an `tiller/no-raw-sql` disable comment with its reason.
5. The `reminder()` trigger in `platform/define/triggers.ts`, with an optional zod `input`, exported from `@jrnxf/tiller/define`. Agent validation accepts it.
6. One shared check function for a set: the time, the text, the URL, the note, the agent and its `reminder()` input. The tool, the API and the fire task all use it.
7. `reminder` is a valid run trigger kind in `platform/db/runs.ts`. A test holds that `isInteractive` is false for it.

## Why

The three later tasks all need the row, the job and the check. The transaction makes the row and its job agree after any crash (spec fact 3).

## Acceptance check

- The three bug tests below pass against a real Postgres with the graphile-worker schema.
- `bun preflight` passes.
- `docs/agents.md` documents `reminder()` in its Triggers section.

## Tests

1. "a reminder is lost when the service stops between the row and its job"
2. "a cancelled reminder still fires"
3. "a moved reminder fires at its old time"
4. "a run that a reminder started is read as a chat of a person"

## Dependencies

None.

## Changes to the plan

Found while building it, 2026-12-11.

1. The migration is `0064_reminders.sql`. `main` gained `0063_ticket_pause_and_wait.sql` after the spec was written.
2. The `add_job` and `remove_job` calls need no `tiller/no-raw-sql` disable comment. They go through `tx.execute(sql\`...\`)`, as `scheduleSpecPropose` in `platform/db/ticket-watches.ts` already does, and the rule reports only a `.query()` call. A disable comment that matches no finding fails lint.
3. On an agent with a `workspace`, `reminder()` needs a fixed `workspace.repository`, as `schedule()` does. A wake names no repository, so on an agent with none the submit of run B would fail with `no_repository`. The agent definition refuses it at load. Replaced on 2026-12-12: a wake now stores its repository (item 8 of the changes in the fire task issue).
4. The cap of 20 pending reminders is two counts: the pending wakes of the target agent, and the pending pushes that the runs of an agent set. A set checks the count that it adds to. A push that a person sets has no cap.
5. The store keeps the wake input as given, not the output of its zod schema. The fire task checks it again, and a schema with a transform need not take its own output.
