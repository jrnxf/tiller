# The API and the CLI

Status: built in PR 280.

Wave 2. Spec: [reminders](../spec.md), section 4.8.

## What

1. `platform/http/routes/reminders.ts` with the four routes of spec section 4.8, each with `acceptsRunsToken: true`, added to `defaultRoutes`.
2. The status codes of spec section 4.8.
3. `tiller reminders add|list|move|cancel` in the CLI, next to `tiller runs`, through the service client. It reuses the `at` parser of the remind tool, or the same rules. It imports no npm packages.
4. `--at` with no offset uses the time zone of the machine that runs the CLI. The CLI sends UTC.
5. The CLI usage text and `docs/agents.md` (or the CLI part of the README) describe the command.

## Why

The owner and Claude sessions set reminders from outside a run.

## Acceptance check

- The bug test below passes.
- `tiller reminders add --at 2m --text test` against a local service makes a pending row and a job.
- `bun preflight` passes, with the no-packages test.

## Tests

1. "the CLI sets a reminder at the wrong hour"
2. "a runs-token peer reads the note of a reminder"

## Dependencies

The reminder store. The remind tool if the `at` parser is shared; otherwise none.

## Changes to the plan

1. The push link of `add` is `--link`, not `--url`. Each client command (`tiller runs`, `tiller tickets`) already takes `--url` for the address of the service, and one flag cannot mean two things.
2. The API takes no `key`. A key finds the first set of a replayed tool call, and a set from outside a run is not replayed.
3. The CLI sends a duration as written, and the service turns it into a time. With a UTC time made from the clock of the CLI, `--at 1m` reached the service a few milliseconds under its 1-minute limit and was refused. A date and a time still go in UTC.
7. A time with no offset that the local clock skips (the hour lost to summer time) is refused, with a hint to write an offset. A time that the clock shows twice takes the first of the two.
4. A move checks the new time with the same limits as a set: 1 minute to 366 days from now.
5. A path id that is not a UUID answers 404, as an unknown id does, and not a database error.
6. A push on a service with push off answers 400, as the remind tool refuses it.
8. The note and the input of a reminder go only to the owner. A caller with the runs token is a peer, so each reminders route answers it without the two fields. The note is for run B and the owner's screen (spec section 3).
