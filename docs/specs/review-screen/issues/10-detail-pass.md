# The detail pass

Status: part 1 built, and points 1 to 7 and 18 of part 2. The rest is in "What is left". A part of it waits for the drawer answer.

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

## Built in part 2: lines and notes stay in place

The points keep their numbers. Each value is the distance that the line moved, in Chromium and in WebKit on Linux, on a production build.

| Point | Before | After | Cause |
| --- | --- | --- | --- |
| 1. An edit of a file that was just marked with `v` | 153.5px | 0.5px | At the start of the page the view held no line. The edit opened the first file again above the line. |
| 2. The note sheet of a phone pulls the view | 2,114px | 0.5px | Each new diff put the picked rows above the sheet again, also when the owner read another part. |
| 3. A pair forms round an open note | 5,907px | 0px | The view held the line at the top, and the note went to another file with its line. |
| 3. An edit between the top of the view and an open note | 78 to 780px | 0.5px | The same. The line of the note is the one that the owner looks at, so the view holds it. |
| 4. A rename in a file of equal blocks (WebKit only) | 975px | 0px | The box of the old file left the page, and WebKit moved the page for it a second time. |
| 5. A note on the `}` of a block that moves | The note lost its line | It stays on its `}` | The lines were compared in order only. Now the copy with the same lines round it wins. |
| 6. The last short file, an edit at its first line | 78px | 0px | The last file takes the height of the view, so new lines in it made the page no longer. |
| 7. Right-to-left text, and bidi control characters | Another order on screen, and no mark | The order of the code, and a mark | The line was one run of text. |
| 18. Many lines change above, with wrap on (Chromium, 1440px, 10,000 lines) | Unified 273 and 312px, split 546 and 624px | 0px | Chromium laid out the next rows above only after the view was put back, and their wrapped lines made them higher. The code that lays out these rows also measured the room above from two moments, so it stopped too early. |
| No line near the view stays | Plain rows for 1 or 2 frames | None | The part of the diff in view was found from the lines that stay, and there were none. |

Point 1 was 137px in the first check, and point 4 was 198px. Their exact files are not known, so the cases above were made again.

## What is left

For the list, the header and the dock:

8. On a slow network (1.5s for each diff), the pairs that form after the first diffs move the rows: a layout shift of 0.11 at 1440px and 0.03 at 390px. Fix: the runner sends `from` in the list.
9. The header keeps a divider after its title when nothing comes after it (no git repository, or a failed first read).
10. A note popover that stays in view covers a part of the header title. Fix: keep it below the header.
11. At 390px, the row of a waiting note cuts the file name before its words.
12. On a touch screen, the meaning of "quoted name" shows nowhere. Fix: say it in one line in the opened file.
13. At a rail of 200px, the marks cut a name to one letter. Fix: give the name a least width, and drop the mark first.

For the app:

14. Point 10: the document can scroll through an absolute popover.
15. `ICON_BUTTON` has a hover color with no media query, so a tap on a touch screen can leave it on. Not measured.
16. The full view of an image (`file-viewer.tsx`): keep room for the longest title only while it fits in half of the view, and put the count line in the hidden copies.
17. The destructive item of a menu has the old see-through fill while focused: about 4.1 in the Smoke theme by calculation. Fix: the fill of the destructive button.

For the scroll and anchor code:

19. With wrap on, a change of the count of digits of the line numbers moves a line that is not at the top. In WebKit at 390px it moves by 58.5px when a file goes from 10,000 to 9,500 rows, and when it grows from 90 to 10,000 rows. The line at the top keeps its place. The column of the numbers gets wider or narrower (the text goes from 322 to 329px, or from 334 to 322px), so each long row between the two lines can wrap at another word: 3 rows of 19.5px. It stays as it is. A column with a fixed width takes room from the code on each phone, and the change is rare.

After the drawer answer: look again at the frame, its motion, its focus, and which part takes a letter key while the drawer is collapsed.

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
