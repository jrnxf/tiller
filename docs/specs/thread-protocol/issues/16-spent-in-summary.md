# A spent total in the summary

Status: built in PR 1038. The build folds the spend with the summary facts, so the `threads` row gets no column: the runner reads each log at load in any case. It sums `cost.queryCostUsd`, not `result.totalCostUsd`, which is a running total of the session.

Follow-up of issue 07 (the tail read and the history pages). Spec: [thread protocol](../spec.md), sections 5.13 and 5.17.

## What

1. The runner keeps the spend of each thread as it writes entries: the sum of `totalCostUsd` of each `result`, and the count of steps. It keeps both on the `threads` row, in the same transaction as the entry, and fills them once from each log in the next schema version.
2. The summary of a thread gets an optional `spent`: `{ usd, steps }`. `usd` is null when no `result` of the thread has a cost.
3. The panel of the thread view (`web/src/components/thread/thread-panel.tsx`) shows "Spent" from `summary.spent` while the view holds a tail. Once the log reaches `seq` 1, it may sum the log as it does now.

## Why

Issue 07 opens a thread on its last 2 turns. The panel sums the spend of the turns that the log holds, so a tail of a 30-turn thread showed the cost of 2 turns, and the number grew as each page loaded. Issue 07 hides the "Spent" row until the log reaches `seq` 1. This issue shows the right total from the first frame.

## Acceptance check

- A thread of 30 turns opens with a tail, and the panel shows the spend of all 30 turns.
- The number does not change when a page loads.

## Tests

1. "a tail shows the spend of the whole thread"

## What it does not do

- A spend per turn in the summary.
