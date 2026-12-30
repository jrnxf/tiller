# The detail pass

Status: part 1 built. The rest waits for the drawer answer and for the speed of large diffs. See "What is left".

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

## What is left

For the scroll and anchor code:

1. Point 8: an edit of a file that was just marked with `v` moves the line under the eye by 137px.
2. Point 9: at 390px, the open sheet of a note pulls the view when a pair forms in another file.
3. The view follows an open note only when its file is at the top edge (`use-review-scroll.ts`). A pair that forms moved the view by 7,400px, and a pair that splits by 8,500px. Fix: when the line of the note is in view, hold that line.
4. A rename with an open note moved the view by 198px in a file of near-equal blocks (`diff-move.ts`).
5. A note on a line `}` stays on its old line number when its block moves (`diff-anchor.ts`, `movedRows`), and a note can follow a wrong equal line when two functions swap. Fix: compare the lines round it.
6. The last short file at the end of the page moves by 78px on an edit at its first line.

For the drawing of a diff:

7. Right-to-left text in a line of code changes the order of the tokens on screen: `"שלום" // تعليق`. Fix: isolate each token (`unicode-bidi`), and show a mark for a bidi control character.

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

For the scroll and anchor code, found in issue 11. Both faults are older than it, and their causes are not measured:

18. With wrap on, the line under the eye moves when many lines above it change in a diff of 10,000 lines. In Chromium at 1440px, 500 lines that go away move it by 312px in the unified view, and one check saw 624px in the split view. 450 new lines above and below also move it by 312px in the unified view.
19. In WebKit at 390px, unified with no wrap, the line under the eye moves by 58.5px when 500 lines above it go away, and when a file grows from 90 to 10,000 rows.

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
