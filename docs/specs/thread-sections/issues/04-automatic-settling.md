# Automatic settling

Status: not started.

Wave 3. Spec: [thread sections](../spec.md), section 4.6. Needs: task 2. It reads the snooze of task 3 when that task is in.

## What

1. The pull request watch adds the end time of GitHub (`mergedAt` or `closedAt`) to its read. A row with no end time uses its `read_at`.
2. Add a store read for the time of the last message of the owner in a thread.
3. Add `autoSettleAt` in `runner/settle/`: the pure function of spec 4.6, with its three rules and each guard. It calls `sectionOf` for "works" and "needs".
4. Add the loop: one sweep each minute, and one after a watch read that finds an end. A settle by the loop uses the path of `thread.settle`, with the last activity as its time.
5. Add three runner settings, each with a row in Settings: "Settle after no activity" (7 days, or off), "Settle when the pull request ends" (on) and "Keep threads with an open pull request" (off).
6. Update `docs/host.md` only if a setting changes the host setup. It should not.

## Why

Most finished work has a hard fact that says so. The owner should not settle by hand a thread whose pull request merged.

## Files

- `runner/watch/watch.ts`, `runner/github/client.ts`, `runner/store/store.ts`.
- `runner/settle/` (new), the start of the runner.
- `chat/protocol/settings.ts`, the Settings screen.

## Acceptance check

- A thread whose only pull request merges is under "Settled" within 6 minutes, with each app closed.
- A thread with one merged and one open pull request stays where it is.
- A thread whose pull request merged before the last message of the owner stays where it is.
- A thread with an open question, a running turn, a live background task or a queued message is never settled.
- A thread that the owner un-settled stays in the active list until its next news.
- A thread with no activity for 7 days is settled, with the time of its last activity. An open pull request does not stop this, unless "Keep threads with an open pull request" is on.
- A thread that an automation started settles after a run with nothing to report.
- With "Settle after no activity" and "Settle when the pull request ends" off, the loop settles nothing.
- `bun preflight` passes.

## Tests

One table test of `autoSettleAt`. Each row is one of these bugs:

- "My pull request merged, I asked for one more change, and the thread was settled under me."
- "A thread waited for my answer for 8 days, and it went to Settled."
- "I un-settled a thread with a merged pull request, and it was settled again a minute later."
- "One pull request of a stack merged, and the thread settled while the next one was open."
- "A daily automation with nothing to report filled my active list."

One runner test of the loop: "A thread still ran a background task when its pull request merged, and it was settled."

No browser test.
