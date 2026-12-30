# The viewed mark, the keys and the filter

Status: built on 2026-12-30 in PR 1218.

Wave 3. Spec: [the review screen](../spec.md), sections 3.7 and 3.8. Depends on: issue 04.

## What

1. "Viewed" on a file header, the mark in the rail, and "n of m viewed" in the header, on the view model of issue 02.
2. The marks live in the browser, for each thread and view. A read that throws (a private window) leaves the marks in memory only.
3. The rows of spec section 3.8 in `web/src/lib/keys.ts`, with the new place `review`. The key list and the palette show them. `s` and `e` work as in the thread. `v` marks the file in the review. Escape closes the archived list or the "Needs you" filter first, then follows spec section 3.8.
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

## What the build settled

- `v` marks a file, not `m` as the first text of spec section 3.8 said. In the thread, `v` still goes to the next view.
- `use-viewed.ts` holds the marks, `viewed-control.tsx` is the control, and `rail-filter.tsx` is the row over the tree.
- The diffs near the view ask first. The folded files with a mark ask after them, two at a time, while no diff near the view loads. The first build asked for the marks first, and with 199 marks the open file waited for each of them.
- The marks lose a file only on a list that the runner read.
- A mark that waits for its diff stays when the owner leaves the review, until the page reloads. The review asks again when it opens.
- With "Hide viewed" on, a mark shows a toast with "Undo", as a snooze does: the file is off the page, so its header cannot take the mark off. Each mark takes the place of the last toast.
- On a phone the note sheet has the place of that toast. The toast closes when the sheet opens, and a mark on another file shows none while the field is open. On a wide window it stays.
- A file that starts folded is open while it has no rows to show, such as a deleted file whose first read failed. So "Try again" reads it, `j` and `k` stop at it, and its fold control folds it.
- A filter that leaves out the file at the top goes to its first hit. The old place comes back when the file shows again, unless the owner went to a file or scrolled.
- A press on a note chip takes off what hides its file: the filter, or "Hide viewed" for a viewed file. The file opens at the lines and stays viewed.
- An open note field whose file folds, or leaves the page, waits in the row over the dock with its words. "Continue" brings the file and the field back.
- A mark or a fold holds the place: a header that sticks at the top stays there. Only a press of the pointer moves something.
- A viewed file that the owner opens again stays viewed. When its mark goes, it is as it was before, and a file that was folded by hand opens.
- The filter and "Hide viewed" hold for a change of view. A reload or another thread starts without them.
- A filter opens each folder of the tree, so no hit hides in a shut one.

## Files

Changed: `web/src/lib/keys.ts`, `web/src/components/shell.tsx`, `web/src/components/review/`, `web/src/components/key-list.tsx`, `web/src/components/palette-view.ts`, `web/src/components/ui/input-group.tsx` (a small size), `web/src/index.css`, `web/src/routes/review.tsx`.
