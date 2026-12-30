# The run page with no composer moves 39px at the swap

Status: built in the branch t3/run-skeleton-ui-fine-tune. Found in the review of PR 867. The run skeleton draws the face of the last visit, kept by run (`web/src/components/run/kept-face.ts`).

Spec: [the screens of a thread](../spec.md), section 4, rule 3 (a skeleton in the shape of the final part, with no layout shift).

## What happens

`RunSkeleton` draws the run page while it loads: the header, the chat and a composer (`web/src/app/skeletons.tsx:551-591`). It always draws the composer (`skeletons.tsx:576-588`). It saves no state of the last visit that says the page had no composer.

So on a run page that shows no composer, the swap from the skeleton to the page moves the content by 39px. The review of open PR 867 measured the 39px on its head.

## Why

The page jumps at each load of such a run. The spec rule asks for no layout shift.

## What to do

1. Save whether the run page showed a composer, at rest, keyed by the run, as other skeletons save their last shape with `remember`.
2. Draw the composer in `RunSkeleton` only when the saved state says the run had one.

Do not save one global value for all runs. PR 867 saves one global value of another fact for `RunSkeleton`. A repeat visit of the same kind stops moving, but a visit of another kind then moves 18px where main moves 0.

## Acceptance check

- On a repeat visit, a run page with no composer does not move at the swap from the skeleton.
- A run page with a composer still does not move.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a browser test does not assert a layout or a position.

## Dependencies

Open PR 867 changes `RunSkeleton`. If it lands first, this issue builds on it.

<!--
Sources of each fact:
- RunSkeleton always draws a composer: read, web/src/app/skeletons.tsx:551-591 on origin/main 78884c641.
- The 39px move: measured in the review of PR 867, on its head. Not measured here.
- A global saved value moves the jump to another kind of run: measured at 195px in PR 867. Not measured here.
-->
