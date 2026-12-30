# The viewed mark, the keys and the filter

Status: not built.

Wave 3. Spec: [the review screen](../spec.md), sections 3.7 and 3.8. Depends on: issue 04.

## What

1. "Viewed" on a file header, the mark in the rail, and "n of m viewed" in the header, on the view model of issue 02.
2. The marks live in the browser, for each thread and view. A read that throws (a private window) leaves the marks in memory only.
3. The rows of spec section 3.8 in `web/src/lib/keys.ts`, with the new place `review`. The key list and the palette show them. `s` and `e` work as in the thread. `v` does nothing in the review. Escape closes the archived list or the "Needs you" filter first, then follows spec section 3.8.
4. The filter field of the rail and "Hide viewed".
5. A key press never animates: a jump to a file is an instant scroll (spec section 3.10).

## Why

GitHub removes the viewed mark when a file changes, and Linear, VS Code and T3 Code have a viewed mark (spec section 2.2). An agent changes files while the owner reviews, so the mark must follow the content.

A mark kept by the runner would follow the owner to the phone, as Linear does. It needs a table and a migration, so it is a later step. When it is built, the browser marks move to it once.

## Acceptance check

- A file marked viewed folds. After the agent edits it, it is open and not viewed.
- Each key works with the focus in the page, and none works while a text field has the focus.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

The view model tests of issue 02 carry the rules. This issue adds none, unless a bug with a name shows up.

## Files

Changed: `web/src/lib/keys.ts`, `web/src/components/shell.tsx`, `web/src/components/review/`, `web/src/components/key-list.tsx` if a new place needs a group.
