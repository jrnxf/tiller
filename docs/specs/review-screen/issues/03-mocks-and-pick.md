# Mocks of the three layouts, and the pick

Status: done on 2026-12-30. Layout 1 is the pick (spec section 6.1, item 2). The mocks also settled the details of spec section 3.2.1.

Wave 1. Spec: [the review screen](../spec.md), section 3.2. Depends on: nothing.

## What

1. Three hi-fi mocks, one for each layout of spec section 3.2, built by an Opus worker with the `emil-design-eng` skill. Each is a static page in the real styles of the app: its tokens, its fonts, its diff rows, its panel rows. Read the real app first with `bun run dev --fixtures`.
2. Each mock shows real content: a view of 14 files with one long file, one new file, one deleted file, one binary and two notes in the draft.
3. Each mock at 1440px and 390px, light and dark.
4. A control that exists only in the mock has a label, in the neutral greys of the page.
5. The mocks go on one rally page, with one pick for each idea, and a table that says what each product of spec section 2.2 does.
6. The coordinator picks one layout, and writes the pick, the two that lost and the reason in spec section 6.1, item 2. The owner does not pick in this build, so this pick replaces the owner's pick of a mock for this build only.

## Why

The owner judges a new visible part from a mock. In this build the coordinator picks, and the mocks stay for the owner.

## Acceptance check

- The rally page opens and shows the three mocks.
- The spec holds the pick and its reason.
- The mock files hold no machine name, no internal link and no private path.

## Tests

None.

## Files

The mocks live outside the repository. Changed: `docs/specs/review-screen/spec.md`.
