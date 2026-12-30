# A committed file in a closed folder shows as uncommitted

Status: built in PR 930. The mark is `unsearchable` ("folder not readable"), and a file that is new in a commit in a closed folder gets it too. A staged change (a path that the index lacks, or a staged edit: `git diff --cached` lists it) keeps the dot, and both of its rows show "folder not readable" with no `deleted` mark: the work tree state is unknown (the file may be there, or gone).

Spec: [the screens of a thread](../spec.md), section 5.7. In the branch view, a grey dot marks a file that is not committed.

## What happens

1. An agent commits a new file in a folder, such as `sub/evil.sh`.
2. The agent sets the folder to mode 644 or 000.
3. The uncommitted view lists the file as "not counted". That is wrong, because the change is committed.
4. After PR 826, the branch view lists the file too, from a diff of two commits (`runner/thread/changes.ts:1141-1148`). The branch view marks a row as not committed when the uncommitted view has the same path (`runner/thread/changes.ts:1299-1312`). So the branch row also gets the grey "not committed" dot.

The owner sees "not committed" for a file that a push will send.

## A likely cause (read, not measured)

The uncommitted view compares the work tree with `HEAD`. Git cannot search the closed folder, so it lists the committed file as deleted. The runner then turns a deleted row in a folder that it cannot search into an uncounted row with no `deleted` mark. So the row comes from the closed folder, not from a change.

## What to do

1. Confirm the cause with the steps above.
2. Pick a mark that tells the owner the truth, such as "folder not readable", for a row that the runner cannot compare. Keep the row: a commit can change the file. Do not show "not committed" for it in the branch view.
3. Say in the pull request what comparable products show for a path that git cannot read, or say that no data exists.

## Acceptance check

- With the steps above, the branch view shows the file with no "not committed" dot.
- The uncommitted view does not say the file has an uncommitted change. It still shows a row for the closed folder, with the new mark.

## Tests

One runner test, named for the fixed behavior: "a committed new file in a folder at mode 000 has a branch row and no not committed mark" (it joins the branch-row test of PR 826, at modes 644 and 000). A second test guards a file that `git rm --cached` staged for removal, at modes 644 and 000: it keeps the mark, as the index has no entry, and gets `unsearchable`. They skip as root, as the other closed-folder tests do.

## Dependencies

PR 826 (merged) added the commit diff of the branch view. Thread screens issue 21 hides "Open in the editor" on the same rows. If this issue lands first, that issue can use the new mark. PR 850 (merged) changed `uncountUnsearchable` and `readDiff` in `runner/thread/changes.ts`. It also added the `unreadable` mark ("name not readable") to `PlaceFile` (`chat/protocol/session.ts`) and to the `FileRow` row of `web/src/components/thread/thread-panel.tsx`. The new mark of this issue needs a field name other than `unreadable`. PR 859 (merged) changed `noFilters` in the same file. Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- The uncommitted view shows the committed file in a closed folder (mode 644 or 000) as "not counted", and that is wrong: measured by the PR 826 re-check (fix round 1).
- Round 3 left it, and the branch row also gets the uncommitted mark: the PR 826 round 3 writer's note (b), on head fb40ec87 (writer's report, method not given: unknown whether measured or read).
- The branch row gets uncommitted when the uncommitted view has the path: read, runner/thread/changes.ts:1299-1312 on origin/main 195be5f48.
- The branch view adds committed paths from a diff of two commits: read, runner/thread/changes.ts:1141-1148 on origin/main 195be5f48.
- A deleted row in a folder the runner cannot search becomes uncounted with no deleted mark: read, uncountUnsearchable at runner/thread/changes.ts:1194-1228 on origin/main 195be5f48.
- That git lists the committed file as deleted in the closed folder: not measured (the likely cause).
- The grey dot marks a file that is not committed: read, docs/specs/thread-screens/spec.md:293 on origin/main 16bfeec55.
- The closed-folder tests skip as root: read, runner/thread/changes.test.ts:226-256 (skipIf at :230) on origin/main 195be5f48.
-->
