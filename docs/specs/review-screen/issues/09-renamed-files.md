# A renamed file as one file

Status: built on 2026-12-30 in PR 1219.

Wave 4. Spec: [the review screen](../spec.md), section 3.4. Depends on: issues 01 and 04.

## What

1. The diff answer of a new file gains an optional `from`: the old path, when the runner pairs the file with a deleted file of the same view: first by equal content, then by at least 50% equal lines (the default of git), on the bytes that issue 01 reads and within its limits. Its diff then holds only the changed lines.
2. The review shows one file with "old path → new path". The deleted row of the old path folds into it, in the rail and in the scroll.
3. A note on a removed line of a renamed file keeps the old path as its `file`, as notes issue 05 says.

## Why

The list has no rename mark, so a rename shows as a whole file removed and a whole file added. The reader cannot see what changed.

## What the build settled

The runner (`runner/thread/renames.ts`):

1. **One table of pairs for each view**, not a pair for each asked file. So the answer is the same whichever file is asked first. Equal content goes first, then the pairs with the most equal lines. Equal scores go by the longest equal end of the two paths (the file name, then its folders), then by the order of the paths. A file is in one pair at most.
2. **A line index, not 40,000 compares.** Each line points at the deleted files that hold it. A line with no letter and no digit (`}`) does not count, because it makes false pairs. A pair needs at least 50% equal lines.
3. **Limits.** The lines of a file up to 1MiB are compared, and at most 16MiB on each side, the small files first. Larger files pair by equal content alone, up to 32MiB. A table has 1s of time. A file past a limit shows as two files. The work yields to the rest of the runner.
4. **Files with no pair:** an empty file, a link, and a binary file that changed. A binary file that only moved pairs, and its answer is `text` with an empty diff.
5. **A deleted file past the 200 rows of the list** still pairs.
6. A case-only rename pairs on a disk that keeps the case apart. On another disk git lists no change, so the review shows none.

The review (`pairRenames` in `web/src/api/review.ts`):

7. **The pairs come from the answers.** The list stays as it is. The tree, the scroll and the counts read the paired list. The reads and the live changes read the list of the runner.
8. **A new file that can be a renamed one reads its diff far from the view too**, in the lane of the folded marked files: two at one time, after the files near the view. Without this, the pairs would come one by one in the scroll. It runs only when the view has a deleted file.
9. **A link, a chip and an open note of the old path go to the renamed file.** A note on a removed line keeps the old path as its `file`.
10. **When the pair ends**, the two files come back.
11. **Both paths stand in the header when they fit.** If not, they stand in full on a line at the top of the file. The mark "renamed" is neutral. A move alone says "Renamed. The content is the same."
12. The thread panel still counts a rename as two files, because it reads no diff.
13. **A viewed mark on the old path does not pass to the renamed file**, because the owner did not see that diff.
14. **The view goes with the file in it when the agent renames that file**, also to another place in the order. The line of an open note keeps its place when it is in the view, else the line at the top does. This holds for a split too. A folded file, such as a deleted one, shows no line, so the view stays where it is when that file becomes the old path of a pair. The view goes with it only when the last jump went to that file. Else the page would move down with the pairs while they arrive.
15. **Two answers can name one old path**, when a better match came after the first answer. The first file keeps the pair, the other one shows as waiting, and both read again. They read again once for each set of answers, so there is no loop. A row never shows a diff against an old file that it does not have.
16. **An open note stays with the file that has its lines.** When the pair ends, a note on a removed line goes back to the deleted file. That file is folded, so the note waits above the message box, and "Continue" opens it at its line. The pick goes with the note, so on a phone no sheet of the old lines covers it.
17. **A note that moves to another file takes the focus there only when it had it**, with its caret. The popover of a line has a fixed position. An absolute one made the document as tall as the place of its line, and the window scrolled to it.

Known limits, left for the detail pass:

- A table that passes its 1s is not asked for again by itself. The file shows as two files until it reads again, for example after "Read the changes again". A second read by itself needs a new field in the answer.
- When the better match goes away, a new file that lost its old file reads again only when it comes near the view or the deleted files change.

The time for the first answer with the table, on a machine under load:

| View | First answer | Longest block | Pairs |
|---|---|---|---|
| 200 new and 200 deleted files, 100 lines each | 81ms | 5ms | 200 |
| The same, 1,000 lines each | 179ms | 18ms | 200 |
| The same, 100 lines each, no file alike | 63ms | 4ms | 0 |
| The same, 5,000 lines each (over the limit) | 280ms | 16ms | 97 |

Each later diff took about 16ms, and about 13ms before this issue. In the browser, 200 renamed files took 13s to 20s to become 200 rows, with one task over 50ms (54ms). With 16 renames in the view, the line under the eye moved 0px over 95 frames. With 24 renames above it, the line stayed within 0.5px over 220 frames. It moved 12px before the scroll kept the part of a px that it could not scroll.

## Acceptance check

- A file moved with a two-line edit shows as one file with two changed lines.
- A source that sends no `from` shows the two files, as before.
- `bun preflight` passes.

## Tests

1. Runner: "a moved file with a small edit shows as a whole new file".
2. View model: "the old path of a renamed file stays away after the rename ends".
3. View model: "a new file shows the diff of a rename that another file has".

## Files

Changed: `runner/thread/renames.ts` (new), `runner/thread/file-diff.ts`, `runner/thread/change-files.ts`, `chat/protocol/session.ts`, `chat/protocol/schema.ts`, `web/src/api/review.ts`, `web/src/components/review/` (`use-renames.ts` is new), `web/src/components/notes/note-popover.tsx` (an open note that moves keeps its caret at the end).

This issue does not change the list of `runner/thread/changes.ts`. A rename mark in the list is a larger change of a file that other work touches.
