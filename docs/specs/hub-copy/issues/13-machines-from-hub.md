# Machines reads the runners from the hub

Status: built in PR 991 (stacked on PR 967).

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), sections 5.4 ("Update this Mac"), 5.8 (Machines), 5.12 and 5.13 (the `machine` frame).

## What

1. `GET /v1/runners`: each runner with `id`, `name`, `version`, `open`, `heardAt`, `removed`, `threads` (the count of copies), `waiting`, and `machine` or null.
2. The hub keeps the last `machine` frame of each runner in `hub_runners.machine`.
3. The Machines cards read `GET /v1/runners`: each runner, its version, line open, last heard, and live turns, CPU, memory and disk from the last `machine` frame.
4. The card of a runner whose line is closed shows "2 messages wait", and a link to each thread.
5. The card shows "Update this Mac" while its runner speaks less than the highest version of the hub.
6. A line that closes (the Mac sleeps) does not wake a stream or bump `change`, so phones show `owner.open: true` until the next write. On a close, bump `change` of each copy of that runner, so the list streams send `owner.open: false`.

## Why

The phone and a browser see each Mac from the hub, with no line to the Mac (spec section 5.12). The desktop shell spec owns the Machines screen. This issue adds the source of its runner cards.

## Acceptance check

- A runner card shows the numbers of the last `machine` frame, and "Last heard 2m ago" when its line is closed.
- "2 messages wait" equals the count of `waiting` rows of that runner.
- Each time in the UI has no space between the number and the unit.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "the waiting count of a runner card counts commands of another runner"

## Files

Changed: `platform/http/routes/` (a runners route beside the access paths), `platform/hub/line.ts` (store the `machine` frame), `platform/db/copy.ts`, `web/src/routes/machines.tsx`, `web/src/api/machine-view.ts`.

The sign-in issue 08 adds "Pair a machine" and "Remove from the hub" to the same screen. Merge the base before review.

## Known gaps

- Items 1 and 2 came before this issue: issue 09 built `GET /v1/runners`, and the hub copy store already kept the last `machine` frame in `hub_runners.machine`. This issue adds `waitingThreads` (at most 5, with `waitingThreadsMore` for the rest, which the card shows as "and 3 more") to each runner and the highest version of the hub (`version`) to the list. Migration 0090 adds `hub_runners.line_change`.
- A link to a waiting thread with no copy (a `thread.create` that waits), or with no title, says "New thread": the hub reads the title from the copy only. A thread that the Mac deleted says "Deleted thread".
- A closed line shows a dash in each number, with "Last heard 2m ago" in the card head: the numbers are live, and the hub does not show old ones.
- "Update this Mac" is text with no button. The hub cannot update a Mac.
- The Disk cell has no low state: the `machine` frame gives the free space only, with no total.
- Machines reads `GET /v1/runners` again each 15s, as the Host card does. No stream carries the runners.
- An open or a close of a line takes no `change` of a copy. It gives the runner row one new `line_change`, and the bus tells each list stream, which sends the rows of that runner again with no id, so its cursor stays. A stream waits 250ms after a line event, so a line that flaps costs one send for each window. The 250ms is a guess, not a measure. The cost is one read of the copies of that runner for each open list stream.
- A stream that comes back with a cursor below the `line_change` of a runner sends the copies of that runner again. The cursor moves only with a change of a copy, so on a quiet hub each later return with the same cursor sends them again.
- A new line clears the last `machine` frame, so a Mac that wakes shows dashes until its first frame, not the numbers from before it slept.
- The pill reads the line state of the newer of `GET /v1/runners/access` and `GET /v1/runners`.

## Dependencies

Issues 01, 03 and 07. Sign-in issue 08.
