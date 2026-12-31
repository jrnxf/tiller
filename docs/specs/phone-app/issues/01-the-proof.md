# The proof

Status: done on 2026-12-31. The results are in section 2.4 of the spec. Three points need an Apple push key and a real iPhone.

Wave 1. Spec: [the native phone app](../spec.md).

## What

1. On a branch that never merges, make a small Expo app with a notification extension.
2. Run each of the four checks of spec section 2.3 in the iPhone simulator.
3. Write each result into section 2.4 of the spec.

## Why

Each of these points can break an option that the owner picked. A screen built first would be thrown away.

## Acceptance check

- Each check has a result: pass, fail, or not run with the reason.
- The spike is not merged.

## Tests

- None. The spike is thrown away.

## Dependencies

None.
