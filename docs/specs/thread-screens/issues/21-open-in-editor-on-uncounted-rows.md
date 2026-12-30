# "Open in editor" shows on a row whose file cannot open

Status: built in PR 930. The button hides by the new `unsearchable` mark of issue 22, so an index-lost file over 8MB keeps its button.

Spec: [the screens of a thread](../spec.md), section 5.7, the Changes part of the thread panel. The button comes from desktop shell [issue 17](../../desktop-shell/issues/17-open-in-editor.md).

## What happens

In the shell, each row of the changes view that is not deleted and has no `unreadable` mark shows the "Open in the editor" button on hover. After PR 826, a row in a folder that the runner cannot search stays as an uncounted row with no `deleted` mark (`uncountUnsearchable`, `runner/thread/changes.ts:1194-1228`). Its file cannot open, but the button shows.

## What to do

Hide the button on a row that is `uncounted` and not `new`, in `FileRow` (`web/src/components/thread/thread-panel.tsx:589`, the button at `:632-648`). Keep the empty slot of the same size, as a deleted row does, so the row does not shift.

A new file that is uncounted because it is large can still open, so it keeps the button.

One case breaks this rule. An untracked file that the index lost (`git rm --cached`) has no `new` mark (`runner/thread/changes.ts:970-972`). Over 8MB, it is uncounted, and it can open. The protocol has no field that tells it from a row in a closed folder. Pick one in the pull request: accept a hidden button for that case, or use the new mark of thread screens issue 22 for a row in a closed folder.

## Acceptance check

- In the shell, an uncounted row in a closed folder shows no button on hover, and its counts column stays in place.
- A new uncounted file over 8MB still shows the button.

## Tests

No new test file. The check is the hidden Electron check (`bun run test:desktop`) and one screenshot before and after in the pull request.

## Dependencies

PR 826 (merged) added the uncounted row for a folder that the runner cannot search. If thread screens issue 22 lands first, hide the button by its new mark. PR 850 (merged) hid the button on a row with the `unreadable` mark ("name not readable"), in the same check of the `FileRow` row of `thread-panel.tsx` (`file.isDeleted || file.unreadable`, `:633`). It does not hide the button on an uncounted row in a closed folder.

<!--
Sources of each fact:
- The button shows on an uncounted row in a closed folder, and that file cannot open: read by the PR 826 re-check (thread-panel.tsx:624 on PR 826 head 2b6675bb).
- The button shows for each row that is not deleted, and a deleted row keeps an empty size-6 slot: read, web/src/components/thread/thread-panel.tsx:632-648 on origin/main 195be5f48.
- A row in a blocked folder stays uncounted with no deleted mark after PR 826: read, runner/thread/changes.ts:1194-1228 (uncountUnsearchable) on origin/main 195be5f48, and measured by the PR 826 writer in the real Changes panel ("f.txt · sub · not counted").
- A new uncounted file over 8MB can open: read, the uncounted doc at chat/protocol/session.ts:480-481 on origin/main 16bfeec55 says a new text file over 8MB. That it opens in the editor is not measured.
- The button comes from desktop shell issue 17: read, the "Open in" comment at web/src/components/thread/thread-panel.tsx:595-597 on origin/main 195be5f48.
- An index-lost untracked file has no new mark and is counted as a fresh row, so over 8MB it is uncounted: read, runner/thread/changes.ts:964-975 and :915-918 on origin/main 195be5f48. That such a file opens in the editor: not measured.
-->
