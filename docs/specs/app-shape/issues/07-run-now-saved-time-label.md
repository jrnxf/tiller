# The saved run-now row can draw a stale time label

Status: built in PR 1018. Changed from the plan: the owner picked option 1 as "Drop the time first" (2026-12-26), so the row drops a time when the chips do not fit, not below a fixed width. Found in the review of PR 841.

Spec: [app shape](../spec.md). The app-shape spec has no run-now section. The new thread page is in [the screens of a thread](../../thread-screens/spec.md), section 5.13.

## What happens

The chips under the new thread composer show the next run time of each scheduled agent, as "18:00" today or "Fri 07:00" (`web/src/components/new-thread/run-now.tsx:31-34`). The row saves its chips for the skeleton of the next visit, with the label as text (`run-now.tsx:248-266`). The skeleton draws that saved text (`RunNowSkeleton`, `run-now.tsx:127-168`).

So on the next visit the skeleton can draw a stale label:

- A past time, for a daily schedule saved yesterday.
- A day name that should drop, on that day.
- At 195px, a chip whose label does not fit.

## Why

The skeleton shows a wrong time for a moment, and the chip can overflow on a narrow phone.

## What to do

Needs an owner decision. The options:

1. Drop the time label below a width.
2. Move the chip to its own row.

In both options, save the time, not the text. If a fresh time is needed, compute it from the schedule with a maintained cron library. The service already uses croner (`platform/triggers/slots.ts`).

Picked (2026-12-26): option 1, as "Drop the time first". The row stays one line at its fixed height. When the chips do not fit, the last chip that shows drops its time, then it moves into "more". A chip with no time keeps the time in its title, and the more list shows it too.

Recommended before the pick: no data.

- Comparable products: Jenkins computes the next run from the cron spec and shows an absolute time, "would next run at ..." ([TimerTrigger.java](https://github.com/jenkinsci/jenkins/blob/2677f34e0b9e2ebdd205f723efcd98e86367674f/core/src/main/java/hudson/triggers/TimerTrigger.java)). How products fit the time in a narrow row: not checked.
- In-app data: none. No measure compares the two options.

The steps:

1. The owner picks an option.
2. Save the time of each chip, not its label, and make the label at draw time.
3. Build the picked option.

## Acceptance check

- A row saved yesterday draws no past time on the next visit.
- At 195px no chip overflows.
- `bun preflight` passes.

## Tests

One unit test of the label, bug name "the saved run-now row draws a past time on the next day". No browser test for the layout: the repo rule says a test does not assert a layout.

## Dependencies

None.

<!--
Sources of each fact:
- whenLabel and the saved row: read, web/src/components/new-thread/run-now.tsx:31-34, :36-41 and :244-266 on origin/main 78884c641.
- The skeleton draws the saved chips: read, web/src/components/new-thread/run-now.tsx:120-168 on origin/main 78884c641.
- croner in the service: read, package.json:144 and platform/triggers/slots.ts on origin/main 78884c641.
- The stale cases and the 195px overflow: from the review of PR 841. Not measured here.
-->
