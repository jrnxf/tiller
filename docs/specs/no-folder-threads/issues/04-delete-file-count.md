# The file count on delete

Status: built in PR 1107. Changed from the plan: when the count comes after the dialog opened and is 0, the empty line stays until the dialog closes, so the buttons do not move. With the Mac away or its runner older, no count comes and the dialog shows no line.

Wave 2. Spec: [threads with no folder](../spec.md), section 4.3.

## What

1. The delete dialog of a thread with no folder reads the file count of issue 03.
2. When the count is above 0, the dialog says "This also deletes N files in the folder of this chat." (`1 file` for one).
3. While the count loads, the line keeps its height, so the buttons do not move.

## Why

The runner deletes `homes/<thread>` with the thread (spec fact 5). Today nothing says so.

## Acceptance check

- In the real app: the delete dialog of a chat with 3 files names 3 files. A chat with no file shows no line.
- `bun preflight` passes.

## Tests

None. The count comes from issue 03, which has its test.

## Dependencies

03.
