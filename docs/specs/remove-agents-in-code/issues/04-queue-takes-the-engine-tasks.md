# The queue takes the tasks of the engine as data

Status: built in PR 1127. Changed from the plan: see "What changed from the plan".

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 4.

## What

1. `platform/triggers/queue.ts` keeps the lock, the release of dead workers, the heartbeat, the cron start and the four tasks of automations. It names no task of the agents in code.
2. A new option of `startTriggers` carries what the engine adds: a list of tasks (a name and a handler), the cron lines, a function that records the missed slots after the cron start, and a function that the stop awaits. With none, the queue runs the tasks of automations only.
3. A new file of the agents in code, `platform/triggers/engine-tasks.ts`, builds that option from the registry, the executor, the ticket parts and the pull request reader. It holds the code that leaves `queue.ts`: the schedule slot, the finding job, the propose job, the dispatcher tick with its "say it once" log, and the pull request sweep, with the rule that a propose and a tick never run at the same time.
4. The old reminder task (`REMINDER_TASK`) stays in `queue.ts` for now. Its wake half takes the executor through an option, not through an import (issue 05).
5. `platform/main.ts` builds the option and passes it. This is the only change there.
6. `scripts/cut-list/products.ts` lists the new file under the engine. `couplings.txt` loses the 8 lines of `queue.ts`.

## Why

Automations need the queue. Today `queue.ts` imports the tickets, the findings, the pull request states, the schedules and the executor, so the engine cannot go while the queue stays.

## Files

`platform/triggers/queue.ts`, `platform/triggers/engine-tasks.ts` (new), `platform/main.ts`, each test that calls `startTriggers` (`rg -l startTriggers --glob '*.test.ts'`), `scripts/cut-list/products.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `queue.ts` imports no file that `bun scripts/cut-list.ts --files` marks `goes`.
- The start order in the comment at the top of `queue.ts` still holds: the lock, the release, the heartbeat read, `beforeSlots`, the queue, the missed slots, the heartbeat write.
- A queue with no engine option starts, fires an automation and stops. A queue with the option runs each task of today.
- `bun preflight` passes.

## Tests

1. New: "a service with no agents does not fire an automation", in `platform/triggers/automation.test.ts`. It starts the queue with no engine option and waits for the run of a due automation.

None is deleted. The tests of the schedule, the dispatcher and the sweep keep their place and pass the engine option.

## Size

About 350 lines, most of them moved.

## Dependencies

- Issue 01.
- It can run at the same time as issues 03, 05, 08, 09 and 10. Issue 05 changes the reminder task in the same file: merge `origin/main` before the last preflight.

## What changed from the plan

1. The function that the stop awaits is two: `close()` at the start of the stop, so that no new tick, propose or sweep starts, and `settled()` after the worker has ended. The queue did both before.
2. The cron lines are a function, not a string. A bad line must stop the start after the lock and before the heartbeat, as before. A test of `schedule.test.ts` guards this.
3. The wake of the old reminder task is the field `wake` of the same option. With no option, a due wake finds no agent and ends as `failed`, and a push fires as before.
4. `couplings.txt` loses the 8 lines of `queue.ts` and gets one: `platform/main.ts` to `platform/triggers/engine-tasks.ts`.
5. `scripts/fake-service.ts` and `tests/support/ticket-service.ts` call `startTriggers` too, so they pass the option.
