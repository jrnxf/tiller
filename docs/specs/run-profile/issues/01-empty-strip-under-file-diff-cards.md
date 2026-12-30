# An empty strip of about 10px under the last line of a file diff card

Status: done in PR 975. Measured on main in Chromium at 1280px and 390px: 6px between the header and the first line, 10px between the last line and the bottom edge. The cause is the bottom padding of `CodeBlockContent` (`py-2.5` of the small size), which the gap under the header (`pt-1.5`) did not match. The fix gives a small block with a header and no footer 6px at the bottom too. A block with a footer, a block with no header and each default-size block keep their padding (measured before and after for each case). Found in the repro of PR 835 (a deleted profile waits for approval).

Spec: [the run profile](../spec.md).

## What happens

The file diff cards have an empty strip of about 10px under the last line.

The source report does not name the page or the card. The repro ran on the repository profile page. That page draws each file of the profile as a card: `ProfileFile` (`web/src/routes/repository-profile.tsx:47-82`), a `CodeBlock` with `CodeBlockContent lineNumbers`, and a `DiffLineRow` for each line when the file has a diff. It is unknown whether the strip shows on other cards that use `CodeBlock` or `DiffLineRow`.

## What to do

1. Reproduce it on main, on the repository profile page, with a profile file that has a diff and one that has none.
2. Find the element that adds the strip (padding, margin, or a scroll bar gutter), and remove it.
3. Check each other card that uses the same parts, and say in the pull request which ones you checked.

## Acceptance check

- The bottom of the last line and the bottom edge of the card have the same gap as the top of the first line and the header, measured in the DOM at desktop and phone widths.
- One screenshot before and one after.

## Tests

No test. A visual gap of 10px does not meet the bar for a browser test.

## Dependencies

None.

<!--
Sources of each fact:
- The strip of about 10px under the last line of the file diff cards: seen by the PR 835 writer in the repro, on PR head 7435efc1. The writer did not compare it with main. The report does not name the page or the card: unknown.
- The repro ran on the repository profile page: the PR 835 writer's repro steps 3 and 5.
- ProfileFile, CodeBlock, CodeBlockContent lineNumbers, DiffLineRow: read, web/src/routes/repository-profile.tsx:47-82 on origin/main 16bfeec55.
- Whether other cards show the strip: unknown.
-->
