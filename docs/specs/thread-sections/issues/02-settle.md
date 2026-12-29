# Settle

Status: done.

Wave 2. Spec: [thread sections](../spec.md), sections 4.1, 4.2, 4.7, 4.9 and 4.10. Needs: task 1.

## What

1. Add the columns `settled_at`, `settled_seq`, `returned_at` and `kept_seq` to the `threads` table of the runner store, with Drizzle.
2. The same store step settles old threads once, by the rule of spec 4.7.
3. Add the summary fields `settled` and `returnedAt` to `threadSummarySchema`. Both are optional.
4. Add the command `thread.settle` to `chat/protocol/commands.ts`. The runner writes the row and sends a summary frame. It writes no entry to the log.
5. A settle of a parent settles each child that is not archived.
6. The runner clears a settle whose `settled_seq` is under the `newsSeq` of the thread, at its next write to the row.
7. The list store gets `settle` and `unsettle`. Each patches the row before the receipt and puts it back on a refusal.
8. The sidebar shows the Settled section: 10 rows, then "Show more" adds 25.
9. The row menu: "Settle" replaces "Dismiss", and a settled row offers "Un-settle". "Settle" is off while a turn runs.
10. Add the commands `settle` and `unsettle` to `web/src/lib/keys.ts`, with the settle key of spec 8.
11. The toast of a settle and of an archive has an "Undo" action for 5s.
12. A runner that refuses the command as unknown gives the toast "Update tiller on this machine".

## Why

"Done" becomes a stored fact that each device reads. Without the one-time settle of old threads, each old thread lands in the active list on the day of the update.

## Files

- `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/store/store.ts`, `runner/thread/host.ts`.
- `chat/protocol/thread.ts`, `chat/protocol/commands.ts`.
- `chat/client/threads/store.ts`, `web/src/components/row-menu.tsx`, `web/src/components/thin-sidebar.tsx`, `web/src/lib/keys.ts`.

## Acceptance check

- A settle moves the row to "Settled" at once. A second window shows it there with no action.
- A message to a settled thread brings it back: under "Working" while the turn runs, then at the top of the active list.
- A quiet run of an automation leaves a settled thread under "Settled".
- "Un-settle" puts the thread at the top of the active list.
- "Undo" within 5s takes the row back to the top of the active list. A row that was snoozed before gets its snooze back.
- After the store step, no thread whose last entry is older than 7 days is in the active list. A thread that runs is not settled by the step.
- The seen mark and the place of a thread do not change by a settle.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

- Runner, on the store and the host: "I settled a thread, the agent answered my next message, and the thread stayed under Settled."
- Runner: "A quiet automation run pulled a settled thread back into my active list."
- Runner: "A settle made the thread unread." The test asserts that `seq` and `lastAt` of the summary do not change.
- Store step: "After the update, every old thread sat in my active list."

No browser test.
