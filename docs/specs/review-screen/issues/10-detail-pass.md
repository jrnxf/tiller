# The detail pass

Status: part 1 built. Of part 2, the small faults of the list, the header and the shared parts are built (PR 1259), points 1 to 5, 7 and 18 (PR 1263), and the open note of a file that leaves the review (PR 1264). A rename keeps the line of the reader, with an open note (point 20) and without one (point 25). Points 6, 19, 21 to 24 and 26 to 30 stay. [Issue 12](12-review-drawer.md) did the frame, its motion, its focus and its letter keys. See "What is left".

Wave 5. Spec: [the review screen](../spec.md), sections 3.10, 3.11 and 7. Depends on: issues 05 to 09.

## What

One pass over the whole review, with the `emil-design-eng` skill, by a worker that built none of it:

1. **Motion** (`review-animations`): each animation in real time and frame by frame, against the table of spec section 3.10. Give the findings as a table of before, after and why.
2. **Interruption** (`interrupt-ui`): press each control twice fast, close a popover while it opens, hide the rail while it shows.
3. **Layout shift** (`fix-layout-shift`): each state on a slow network with the cache off, at 1440px and 390px.
4. **Hostile input** (`break-ui`): a path of 300 characters, a line of 5,000 characters, right-to-left text, an emoji in a name, 200 files, an empty file, a file of one line with no newline.
5. **The guidelines** (`web-design-guidelines`): focus, labels, contrast, targets.
6. Light and dark, reduced motion, the keyboard only, and the desktop shell (`bun run test:desktop`).

7. Contrast of the diff colours in the light theme, for the whole app: measured in the mocks, the green counts have 4.19 to 4.37, the "new" mark 3.6 to 3.77 and the "deleted" mark 4.24 to 4.45. The target is 4.5 for text.
8. An edit of a file that was just marked with `v` opens it again above the line under the eye, and moves that line by 137px.
9. At 390px, the open sheet of a note pulls the view when a pair forms while the owner reads another file.
10. The document can scroll at all: a popover with an absolute position that stands far out of the view makes it taller. The popover of a diff line is fixed now. The other popovers of the app are absolute. A rule on the page itself needs a check of the sign-in page and the error page, which scroll the document.
11. The note sheet on a phone slides about 230px with reduced motion on. The cause is the shared drawer, so check each drawer of the app after the fix.

Each fix that is not part of the review screen goes in a commit of its own.

## Built in part 1

- Contrast (point 7): the light `--pass` and `--fail` are darker, and a mark has a solid fill (`--pass-soft`, `--fail-soft`). No text of the review is under 4.5 in the light theme or in the three dark themes, on a normal, hovered, selected or viewed row. The lowest is 4.54.
- The destructive button of the app keeps 4.55 or more, also while hovered.
- Each row of a file (the rail, the phone list, the header of a file, the thread panel) leaves out a side of a count that is zero. Only a total keeps both sides. The rail and the phone list say "not counted".
- The "quoted name" mark shows its meaning on a hover or on focus. A press opens the file. The mark has one grey color everywhere.
- The first press on the × of a note chip removes it. Each chip keeps its width during a press.
- The note popover stays in view when its line scrolls away.
- The sheets of the phone fade in place with reduced motion (point 11), also after a swipe. A swipe that only steps back from the field does not fade the sheet.
- After a cold link, Escape puts the focus on the composer, and on a phone on the button that opens the sheet.
- A thread whose folder is gone says "The folder of this thread is gone.", and a git that is gone has its own text.
- A thread with no git repository says so. A first read that fails shows no empty rail and does not announce "0 files changed".
- One whole run in WebKit on Linux gave the same results as Chromium.

## Built in part 2: the list, the header and the shared parts

- The list of changes names each renamed file with its counts (`moved`), so the rows are right before any diff comes. The layout shift with 1.5s for each diff went from 0.11 to 0 at 1440px, and from 0.03 to 0 at 390px. The runner waits at most 250ms for the pairs of a view. A list that has no pair in time is still sent, and the diff then tells of the rename, as before.
- The header has a divider only when something comes after the title.
- The popover of a note stays inside the scroll box of the review, so it covers no part of the header.
- At 390px, a long file name in the row of a waiting note goes to a line of its own before it shortens.
- On a touch screen, a file with a quoted name says what that means over its diff.
- In the rail, a name keeps the width of nine letters. A mark that does not fit goes away, the last one first.
- The page does not scroll while the shell shows. The sign-in page still scrolls.
- The full view of an image keeps room for the longest title up to half of the view.
- The destructive item of a menu has a solid fill while focused: 4.55 or more in each theme.
- The destructive button has a thin border in the dark themes. Its fill alone had 1.07 to 1.16 against the footer of a dialog. The border has 1.83 against the footer in Ink and in Charcoal, and 1.78 in Smoke.
- A rename by the agent keeps the open field of a note, with its focus, its caret and each letter. The last rows stay under the field until the diff of the new path comes. This is also so for a slow diff, a diff that fails, a pair that splits, a second rename, and the field of a phone. The caret also stays when a pair splits.
- A noted file can leave the list while the owner writes, after a commit or a revert. Its last rows and the field then stay, and the box of the note says "This file has no change now. You can add the note." The line takes the place of the copy of the code, also for a blank line of code, so the field does not move. The file goes when the note is added or cancelled. It is in no count, and it cannot be marked as viewed. The same is so for a file that becomes a binary one, and for an agent that makes a branch. Before, the field closed and the next letters pressed keys of the review: up to 130 of 143 letters, and the page of a new thread opened. After a rename and a commit, the next edit or the next rename keeps the note on the new path, and the list has the file once. A new file at the first path does not take the note: the note stays on the renamed file while that file is in the list. The view holds the line of the note through each step, with two exceptions: the page can end too early for it (point 6), and a note can lose its line (the next point). Without that, a second rename after the commit moved it by 5,585px at 1440px and by 1,686px at 390px.
- A note can lose its line before its file leaves. The box then says only why the rows are old, and the note goes on the lines as the owner picked them, with their first copy.
- The lines in the rename tables of all threads hold at most 64 MB, or one table when it alone is larger. Over that, the oldest tables lose their lines and keep their pairs. The last thread of a work tree takes its tables with it as it closes. The search for equal lines goes on in the next read, so a long list gets its pairs after some reads.
- An edit with 95 renamed files in the list costs about 8ms more than a read with no edit for files of 200 lines, and about 15ms more for files of 2,000 lines.
- Not a fault: the hover color of `ICON_BUTTON` after a tap. Tailwind puts each `hover:` class in `@media (hover: hover)`, and the background stayed clear after a tap.

## Built in part 2: lines and notes stay in place

The points keep their numbers. Each value is the distance that the line moved, in Chromium and in WebKit on Linux, on a production build.

| Point | Before | After | Cause |
| --- | --- | --- | --- |
| 1. An edit of a file that was just marked with `v` | 153.5px | 0.5px | At the start of the page the view held no line. The edit opened the first file again above the line. |
| 2. The note sheet of a phone pulls the view | 2,114px | 0.5px | Each new diff put the picked rows above the sheet again, also when the owner read another part. |
| 3. A pair forms round an open note | 5,907px | 0px | The view held the line at the top, and the note went to another file with its line. |
| 3. An edit between the top of the view and an open note | 78 to 780px | 0.5px | The same. The line of the note is the one that the owner looks at, so the view holds it. |
| 4. A rename in a file of equal blocks (WebKit only) | 975px | 0px | The box of the old file left the page, and WebKit moved the page for it a second time. |
| 5. A note on the `}` of a block that moves | The note lost its line, or went to the `}` of another block | It stays on its `}` | The lines were compared in order only. Now a line has its place when its whole block is there one time, or when the lines round it say which line it is. |
| 7. Right-to-left text, and bidi control characters | Another order on screen, and no mark | The order of the code, and a mark | The line was one run of text. |
| 18. Many lines change above, with wrap on (Chromium, 1440px, 10,000 lines) | Unified 273 and 312px, split 546 and 624px | 0px | Chromium laid out the next rows above only after the view was put back, and their wrapped lines made them higher. The code that lays out these rows also measured the room above from two moments, so it stopped too early. |
| "Add note" after an edit above the field | 675px unified, 987px split | 0px | The focus went back to the row of the last press by its number, and the edit had moved that row out of the view. Now it goes to the line of the note. |
| A second rename with an open note | 947px unified, 1,727px split | 0px | The view knew only the renames of the newest list, and the diff of the new path was not read yet. |
| A rename with an open note, with long lines that wrap above it | 1,492px at 390px, 2,898px split, 1,521px unified with wrap on | 0.5px | Two causes. The view looked for the old rows in the answers of the runner, and the new path had none yet: the rows on the page were the last ones under the field. The new box also held the line in a block of plain text at first, and its place there was a guess that knew no wrapped line. Now the view reads the rows that the page draws, and corrects the place when the field is in the new box, before the frame shows. |
| 20. A rename and an edit in one step, with an open note | 234px unified, 1,492px at 390px, 2,898px split | 0.5px | The first of the two causes above. |
| A rename, a commit and an edit at the top, with an open note | 22 to 2,730px | 0.5px | The same. |
| The field of a note on a blank line, when its file leaves the list (1440px) | 24px | 0px | A blank line had no row for its copy, so the sentence added one. |
| The note sheet of a phone at a rename | Slid in again, 235px | It stands | The new box opened a new sheet with its motion. |
| 25. A rename of the file that the reader has open, with no note | 5,548px at 390px. At 1440px 2,686px unified and 2,296px split, and another file came into view | 0 to 0.5px | The list has the new path before its diff comes, so the page had no rows for a moment and the browser cut the scroll. On the desktop the view also stayed at the old place in the order. Now a file keeps its box through a rename, and the box keeps its last rows until the file has an answer to draw. |
| No line near the view stays | Plain rows for 1 or 2 frames | None | The part of the diff in view was found from the lines that stay, and there were none. |

Point 25 in more detail. The old rows stay while the new diff is on its way, and also when it fails: the file then says so, with "Try again". It takes no viewed mark until its own rows are here. The field of an open note no longer leaves the page in the step of a rename. The focus on a line stays. A selection of text stays too, but on the desktop the browser can lose it when the file goes to another place in the order. With 95 renames in one step the line moved 0.5px at most. One case is left: in split view, in Chromium and in WebKit on Linux, the line moves 20px when a new file comes at the old path and a changed row stands exactly at the top edge.

Three more cases of a rename, from the review of PR 1293:

- The agent copies the file, and deletes the old one 2 seconds later. For a moment each path has a box. The box with the open note or with the line of the reader stays, so the field keeps its focus and each letter. Else the box of the old path stays. With no note the line moved 5,548px at 390px, and now it does not move.
- A deleted, folded file is the first one, and the agent writes its lines at a path far down. The view stays at the start, and the renamed file opens. A folded file shows no line, so the view follows it only after a jump to it. The view went from 0 to 10,352px, and now it stays at 0.
- Three renames in a row, 300ms apart. The runner read the diff of the middle path after the agent moved the file on, so the answer said that the path has no change. That answer took the rows away. Now it waits for the next list. The line moved 6,548px at 390px in about half of the runs, and now 0px.

Point 1 was 137px in the first check, and point 4 was 198px. Their exact files are not known, so the cases above were made again.

An open note in view wins over the line at the top: 20 new lines between the two move the top line by 390px.

A note whose place is not certain says that its lines are not in the diff, because a note on a wrong line gives no sign. A random test made 81,000 edits, most of them in code of blocks that are nearly alike. `main` is the state before this work:

| Diff | Wrong line, `main` | Wrong line, now | Lost line, `main` | Lost line, now |
| --- | --- | --- | --- | --- |
| A whole new file (44,000 edits) | 13,545 | 0 | 4,251 | 2,772 |
| Parts of a file (36,941 edits) | 13,216 | 439 | 1,971 | 4,537 |

The cost is a line such as `}` that is lost when the agent edits the block of the note and other blocks are nearly the same. `main` kept it there. With blocks of different code, no such line was lost in a whole file. In a diff that shows parts of a file, the first line of the block can be out of the diff, so some lines still go to another copy.

The search for the line of an open note costs nothing that shows in the median. In a diff of 10,000 lines at 4x CPU slowdown, the longest stop for an edit at the top was 372ms on `main` and 364ms now, and for an edit near the note 274ms and 271ms (12 edits each). The worst stop near the note was 292ms on `main` and 356ms now.

## What is left

For the scroll and anchor code:

6. A new line at the top of the last, short file moves the line by 78px, in the first edit only. The last file takes the height of the view, so new lines in it make the page no longer. A room under the file that grows with each edit was tried and taken out: six deletions at the end of a long file added 3,510px, and a filter could then show a view with no code. One absolute height still left up to 3,616px empty, and in a last file of 30 lines the line moved by 61px all the same. It stays as it is.
19. With wrap on, a change of the count of digits of the line numbers moves a line that is not at the top. In WebKit at 390px it moves by 58.5px when a file goes from 10,000 to 9,500 rows, and when it grows from 90 to 10,000 rows. The line at the top keeps its place. The column of the numbers gets wider or narrower (the text goes from 322 to 329px, or from 334 to 322px), so each long row between the two lines can wrap at another word: 3 rows of 19.5px. It stays as it is. A column with a fixed width takes room from the code on each phone, and the change is rare.

21. A return to the tab during a rename moves the view (639px at 1440px, 951px at 390px), and a second rename then closes the field. It was so before this work. An idea: hold the view and the field until the two paths are a pair.
22. When the agent copies a block to a place below it and changes the first one, a note goes to the wrong copy. It was so before this work.
23. The words of a comment keep their order, also across a quote. A right-to-left sentence with a quote in a line with no mark of a comment, for example in a Python docstring, still splits at the quote. The review does not know the language of a file, so `//` in Python also starts a comment here.
24. In `url(//x.co/שלום) } /* אב "גד" הו */` the `//` counts as the start of a comment (`code-text.tsx`, `STRING_OR_COMMENT`), so parts of the line change places. An idea, not tested: start no comment at a `//` right after a `(`.

From the last review of PR 1293. A fourth point is fixed: a new file no longer takes the fold state of a file that went in the same step (417 of 160,000 random steps before).

26. When the late answer of a renamed file gets no new list, its old rows stay with no message (`isLate` in `web/src/api/review.ts`). On a review that just opened, a skeleton stays, and "Viewed" can be pressed. It is not a small fix: the row needs a time after which it asks again or says why it waits.
27. When the search for renames takes over 250ms (`LIST_LIMIT_MS` in `runner/thread/renames.ts`), the list names no pair. The line then moves 58.5px in the split view with no wrap. Before PR 1293 it moved 3,338px. A higher limit makes each list slower, so it needs a measure of large folders first.
28. A swap of two files, and a delete of the old file while the owner reads the copy, still move the line. A slow swap: 41.5px at 1440px, 42px at 390px and 100px in the split view. The copy: about 41px, 82.5px at 390px with no wrap, and 100px in the split view.

From the review of PR 1321:

29. With the diff of 10,000 lines open and its middle in view, a drag of the edge of the drawer still costs 41 to 54ms of style work in each step (a frame is 17ms in the median and 28 to 32ms at p95). At the top of the open diff it is 21ms. With the diff still closed behind "Show diff" it is 3 to 4ms. A trace shows about 13 small passes of about 3ms in each step. They come from the code that holds the line at the top and sets the size of the blocks out of view (`use-review-scroll.ts`, `use-skip-out-of-view.ts`): it reads and writes in turn. A change there can break the hold of the line in WebKit, so it needs a piece of work of its own.
30. An open @ menu of the composer closes when the composer moves between the chat and the review (a press of expand or collapse in the middle of a file name). The next Enter then sends the text as it is, with the half name. An idea, not tested: open the menu again after the move, when the caret still stands in the same word.

## Why

The details that no one notices one by one are the ones that make the screen feel right.

## Acceptance check

- The table of findings is in the pull request, each row fixed or given a reason.
- The before and after pictures follow the `pr-visual-evidence` skill.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

One only for a bug with a name.

## Files

Changed: `web/src/components/review/`, `web/src/components/thread/thread-panel.tsx`, `web/src/components/ui/`, `web/src/index.css`, `runner/thread/changes.ts`.
