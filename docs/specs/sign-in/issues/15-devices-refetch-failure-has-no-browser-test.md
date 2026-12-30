# A failed read of the devices has no browser test

Status: closed with no test. Score: 30 of 100, under the bar of 60. Found in the review of PR 857.

The score:

- The way back is three lines: `useQuery(devicesQuery)` gives `refetch`, and the button calls it (`DeviceRows` in `devices-group.tsx`). A change that breaks it is a change to those lines, which a review sees.
- The cost of the bug is small. The row says that the read failed, and a reload of the page reads again. No data is lost and nothing is sent.
- The test needs a hub read that fails once and then works, so it adds a fake route and a timing step to the browser group, which runs on each pull request.

Spec: [sign-in](../spec.md), section 5.10, the access list.

## What happens

Settings → Devices reads the devices of the hub (`web/src/components/access/devices-group.tsx:336-337`). When the read fails, the group shows "The devices did not load." and a "Try again" button that reads again (`devices-group.tsx:343-356`). A failed refetch shows the same row.

No browser test covers this row. The e2e tests check the list of devices only through the command line (`e2e/sign-in.spec.ts:168`).

## Why

A change to the query or to the row can break the way back from a failed read, and no test would see it.

## What to do

1. Score the test first. The repo rule says a browser test under 60 of 100 is not added.
2. If it scores 60 or more, add one browser test. The devices read fails and the row shows. Then "Try again" shows the list when the read works.
3. If it scores under 60, close this issue with the score.

## Acceptance check

- The score is written in this issue or in the test.
- If the test is added, it fails when "Try again" does not read again.
- `bun preflight` passes.

## Tests

One browser test, only if it scores 60 or more: "a failed devices read recovers with Try again".

## Dependencies

None.

<!--
Sources of each fact:
- The error row and Try again: read, web/src/components/access/devices-group.tsx:336-356 on origin/main 78884c641.
- No browser test: read, the e2e folder on origin/main 78884c641. Only e2e/sign-in.spec.ts:168 names the devices, through the command line.
- From the review of PR 857.
-->
