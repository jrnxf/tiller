# At 195px the phone header subtitle shows an empty item between two dots

Status: built in PR 907. Found in the review of PR 868. When the title column is under 10rem, the name and its dot go from sight, and a screen reader still reads the name. Above 10rem a short name and a short place show whole. A long name truncates first, down to 2rem. A long place truncates after it.

Spec: [the screens of a thread](../spec.md), section 5.12, the phone.

## What happens

The phone header draws a line under the title with `PlaceLine` (`web/src/components/thread/thread-phone.tsx:129-155`, used at `web/src/components/thread/thread-view.tsx:1376`). The line holds the repository mark, the repository name, a dot, and then the rest: the place and the live state.

The name has `min-w-0 truncate` (`thread-phone.tsx:149`). At 195px the name shrinks to nothing, and the line reads like "DE · · Mac Done": an empty item between two dots. The review of PR 868 saw it, on main too.

## Why

The line looks broken on a narrow phone, and the empty item tells the owner nothing.

## What to do

Give the name a minimum width, or hide the name and its dot when the name has no room. Keep the mark.

## Acceptance check

- At 195px the subtitle shows no empty item between two dots.
- At 390px the subtitle shows the name as today.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a browser test does not assert a layout.

## Dependencies

None.

<!--
Sources of each fact:
- PlaceLine and its parts: read, web/src/components/thread/thread-phone.tsx:129-155 on origin/main 78884c641.
- The phone header uses it: read, web/src/components/thread/thread-view.tsx:1373-1376 on origin/main 78884c641.
- "DE · · Mac Done" at 195px: seen in the review of PR 868. Not measured here.
-->
