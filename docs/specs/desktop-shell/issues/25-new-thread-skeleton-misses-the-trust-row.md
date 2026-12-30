# At 195px the new thread page shows a trust row that the skeleton does not draw

Status: built in PR 910 (draft). Found in the review of PR 866.

Spec: [the desktop shell](../spec.md), section 4, rule 7 (skeleton rows in the shape of the final rows, with no layout shift). The page is in [the screens of a thread](../../thread-screens/spec.md), section 5.13, the new thread.

## What happens

On the phone, the new thread page shows a row "Trust it on the Mac first" under the repository choices. It shows when the picked repository is not trusted (`web/src/routes/protocol-new-thread.tsx:182` and `:465-473`). The skeleton of the phone page (`PhoneNewThreadSkeleton`, `protocol-new-thread.tsx:144`) does not draw that row.

So at 195px, on a page whose repository is not trusted, the content moves at the swap from the skeleton. The review of PR 866 saw it.

The chip row is a second mismatch. At 195px the chip row of the skeleton is 114px high, and the loaded row is 74px. Both rows start at 78px. The composer sits in its own column at the foot of the page, so it does not move. But the chip row changes height at the swap, so `bun run shape` reports it. UI build 2 measured this with `bun run shape` at 195x700. The measure does not say whether the trust row showed.

## Why

The page jumps at the swap. The spec rule asks for no layout shift.

## What to do

Save whether the trust row showed on the last visit, as the other skeletons save their shape. When it did, draw a row of the same height in the skeleton.

Also size the bars of the chip skeleton so that they wrap to the same number of lines as the saved chips. Until then, the acceptance check fails at the chip row.

## Acceptance check

- At 195px, on a page whose repository is not trusted, the page does not move at the swap from the skeleton, on a repeat visit.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a browser test does not assert a layout. PR 866 added a shape check for this skeleton. Extend that check to the trust row.

## What the build did

- The phone page saves the label of each repository chip and whether the trust row showed for the first one. The skeleton draws the chips and the trust row with clear text under the bars, so they wrap to the same lines at any width.
- The desktop page saves the height of its composer at rest, with no hand pick: the state that the next visit opens with. The skeleton takes it at the same width, so a long repository name that wraps the foot does not move the page. With a box taller than the default, the skeleton draws its bars in the two rows of the foot.
- The committed shape check of this page (the trust row part, `--trusted`, `--long`) comes with PR 911.

## Dependencies

None.

<!--
Sources of each fact:
- The trust row: read, web/src/routes/protocol-new-thread.tsx:181-182 and :465-473 on origin/main 78884c641.
- The phone skeleton: read, web/src/routes/protocol-new-thread.tsx:105-170 on origin/main 78884c641. No trust row in it, and none in web/src/app/skeletons.tsx (a search).
- The move at 195px: seen in the review of PR 866. Not measured here.
- The chip row heights (114px and 74px, both at top 78px): measured on 2026-12-25 with bun run shape, on main after PR 866, by UI build 2. Not measured here.
-->
