# Spec: the review of a thread's changes

Status: built, issues 01 to 09, 11 and 12. [Issue 10](issues/10-detail-pass.md) lists what is left. Planned on 2026-12-30 as a full screen. Since 2026-12-31 the review of a wide window is a drawer beside the chat ([issue 12](issues/12-review-drawer.md)). The owner asked for this build on 2026-12-30, so each pick below is a pick of the planner or of the coordinator, under the owner's rule of that day (section 6).

This spec is the "spec of its own" that the [thread screens spec](../thread-screens/spec.md) names in its sections 5.11, 6.1 item 6, 6.3 item 5 and 10. It reads the [notes spec](../notes/spec.md) (sections 5.4 and 10) for notes on lines.

Two smaller builds follow this one, in this order: [diagrams and images in replies](../reply-media/spec.md), then the proposal to [edit a message or branch a thread](../edit-and-branch/spec.md).

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

The owner reads each change of a thread in the app, file by file, and tells the agent what to fix, with no visit to GitHub and no editor.

1. A click on a changed file in the thread panel opens the review at that file.
2. The review shows the diff of each changed file of the thread's folder, for the uncommitted view and for the branch view.
3. A note on one line or a range of lines goes to the draft of the thread, and one send gives each note to the agent.
4. The review stays true while the agent works: a file that changes shows its new diff, and the place of the owner in the page does not move.
5. It works on a phone, with a keyboard only, with reduced motion, and on a diff of thousands of lines.

## 2. Facts

### 2.1 The code on main (3d490ae5e, read on 2026-12-30)

| Fact | Where |
|---|---|
| The runner sends the changed files of a thread's folder in the `changes` field of the `session` frame: two views, `uncommitted` and `branch`, at most 200 files each (`PLACE_FILES_CAP`), with `more` for the rest. Each file has its path, its counts and its marks (`new`, `deleted`, `binary`, `uncounted`, `uncommitted`, `unreadable`, `unsearchable`, `stagedRemoval`) | `chat/protocol/session.ts`, `PlaceFile` and `PlaceChanges` |
| **The runner serves no diff text of a changed file.** The only file path of a thread is `GET /v1/threads/:id/files`, the `@` list. So this build adds one read path | `runner/server/server.ts`, `runner/server/door-paths.ts` |
| A renamed file is one deleted row and one new row in the list. The new row names the old one (`moved`) | `PlaceFile` |
| The runner reads the list only while a reader has the stream open, and sends a new frame only when the list changed. An edit that keeps the counts of a file sends no frame | The comment at the top of `runner/thread/changes.ts` |
| An uncaught error in a changes read ends the runner and each of its threads. Code on that path must not throw | Found in a review of an earlier pull request on `runner/thread/changes.ts` |
| A click on a file row of the panel opens nothing. The comment says: "A click on the row stays free for the full-screen review." "Open PR" links to GitHub | `web/src/components/thread/thread-panel.tsx`, `FileRow` and `Changes` |
| The diff rows exist: unified and split, a gutter that takes notes on a line or a range, with the keyboard, and a phone sheet. One layout choice holds for each diff of the app. A phone always shows unified | `web/src/components/notes/diff-gutter.tsx`, `diff-layout.ts`, `diff-sheet.tsx` |
| Long diffs draw in chunks of 50 rows from 100 rows up, only when `DiffRows` gets `windowed`. `DiffCard` sets it for a capped card only. Measured at 4x CPU slowdown: a write of 10,000 lines took 8.6s to open before the chunks | `web/src/components/notes/diff-window.tsx` |
| A larger surface exists for the diffs of one turn: a dialog with a rail of files and the notes of the draft | `web/src/components/notes/diff-surface.tsx` |
| `parseHunks` turns the rows of a unified diff into `DiffLine` rows with old and new line numbers | `chat/client/steps.ts` |
| The diff anchor of a note takes `source: { commit }` for a branch diff. The schema holds it already | `chat/protocol/session.ts`, `DiffAnchor` |
| No diff has syntax colours. The app has no Shiki and no other highlighter | `package.json` |
| One-key keys work only outside a text field and with no open layer. `v` is taken (the next view of a thread). `j` and `k` are free in a thread | `web/src/lib/keys.ts` |
| The app's motion tokens: `--ease-out-strong: cubic-bezier(0.23, 1, 0.32, 1)`, and `cubic-bezier(0.32, 0.72, 0, 1)` for the sidebar and its sheets | `web/src/index.css` |
| `bun run dev --fixtures` shows the app on its fake source with no runner. The thread panel is about 300px wide at a 1440px window | Run on 2026-12-30 |

### 2.2 The review screens of other products

Read on 2026-12-30. "Quoted" is text of the page. "Summary" is a reader's summary of a long page, not checked word for word. "Inferred" is the planner's reading.

| Product | Layout | Scopes | Notes to the agent | Viewed | Live while the agent works | Source |
|---|---|---|---|---|---|---|
| GitHub | A resizable file tree beside the diffs. Unified or split, and the choice holds for each pull request (quoted). One scroll of all files (inferred) | The pull request | A blue mark on hover, a drag or shift click for a range. Comments wait as a review (quoted) | "If the file changes after you view the file, it will be unmarked as viewed." A progress bar in the header (quoted) | Not stated | [Reviewing proposed changes](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request), [the 2025-06-26 changelog](https://github.blog/changelog/2025-06-26-improved-pull-request-files-changed-experience-now-in-public-preview/) |
| Graphite | "The file tree is expanded by default next to the diff." A click on a file "will scroll you to that file in the diff" (quoted) | The pull request | A click on a line number, a drag for a range. Cmd+Enter sends (quoted) | Not on the page read | Not stated | [PR page overview](https://graphite.com/docs/pr-page-overview) |
| Claude Code desktop | "the diff view lets you review modifications file by file" (quoted). A pane that can pop out to a window | Not stated | "hover over a line and click the +". "submit all comments at once" with Cmd+Enter (quoted) | Not stated | Not stated | [Desktop](https://code.claude.com/docs/en/desktop) |
| Codex app | A file list with diffs that open and close (summary) | Unstaged, staged, commit, branch, last turn (summary) | A + on hover, then a message to the chat (summary) | Not stated. Stage and revert for a file and a hunk (summary) | Not stated | [Code review](https://learn.chatgpt.com/docs/code-review?surface=app) |
| Warp | A file sidebar, and a click scrolls to the file. A pane on the right (quoted) | Uncommitted, against main, against another branch (quoted) | "batch your feedback, and send all requested changes to the agent in a single pass" (quoted) | Not stated | "The panel updates in real time." (quoted) | [Code review](https://docs.warp.dev/code/code-review/) |
| Zed | A multi-buffer tab with all changes. "Split view is the default." (quoted) | Uncommitted | None. Accept or reject each hunk | Not stated | "changes you make on the command line are instantly reflected" (quoted) | [Agent panel](https://zed.dev/docs/ai/agent-panel), [Git](https://zed.dev/docs/git) |
| VS Code | A multi-file diff editor by default, one file as an option. "Automatic switches to inline when the editor is too narrow" (quoted) | A "Branch Changes" menu | A range in the diff, then "Submit Feedback to send all comments to the agent" (quoted) | "Mark as Reviewed" on each file | Not stated | [Review code edits](https://code.visualstudio.com/docs/copilot/chat/review-code-edits) |
| Conductor | "Use the file list to move between changed files." Unified as an option (quoted) | One commit at a time | "Comments can point at changed lines." (quoted) | Not stated | Not stated | [Diff viewer](https://www.conductor.build/docs/reference/diff-viewer) |
| T3 Code | A file tree that opens beside the diffs. Each file folds. Split or unified (source code) | "Changes", "Uncommitted", "Latest turn", each turn, commits (source code) | Not found in the file read | "Mark files viewed" for a pull request | No poll: "A git diff is too costly to repeat on a timer nobody asked for." It reads again when the panel shows, and has a "Refresh diff" button (source code) | [DiffPanel.tsx](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/DiffPanel.tsx) |
| Linear | Unified and split. "Hide generated" and "Hide reviewed" in the file list. A viewed mark made on a phone shows on the desktop | The pull request | Review comments | Yes, across devices | Not stated | [Diffs](https://linear.app/docs/diffs), from a search summary. The page was not opened |

Not read: Cursor. Each of its docs addresses redirected to another site on 2026-12-30. A search summary says that it has a bar to accept or reject the changes of a file and to move to the next file.

The counts that the picks use:

- **One scroll of all files with a file list beside it:** 7 of 10 (GitHub, Graphite, Codex app, Warp, Zed, VS Code, T3 Code). One file at a time: Claude Code desktop, and VS Code as an option.
- **Notes on lines that go to the agent in one send:** 4 of the 7 agent apps say so (Claude Code desktop, Warp, VS Code, Codex app).
- **A viewed mark that a change of the file removes:** GitHub says so. Linear, VS Code and T3 Code have a viewed mark.
- **An uncommitted scope and a branch scope:** Warp, Codex app, T3 Code, VS Code.
- **Live update:** Warp and Zed say that the view follows the files. T3 Code does not poll.
- **No data:** no source gives a phone layout of a diff review in detail, a key for "next file", or a key for "viewed".

## 3. The design

### 3.1 The route and the entries

- The review is a child route of the thread route: `/threads/$threadId/review`, with the search fields `changes` (`uncommitted` or `branch`) and `file` (a path of the list). It keeps `machine` from the thread route. The thread page stays mounted and draws the review in a slot, as it draws the family views, so the stream, the draft files and the outgoing messages stay. A route gives Back and Forward, a link that opens at a file, and the push stack of the phone, with no code of its own for them.
- **On a wide window it is a drawer at the right side of the app, beside the chat** ([issue 12](issues/12-review-drawer.md)). The thread panel gives it its place, and comes back when it closes. The sidebar keeps its state.
- A button in the head of the drawer grows it over the whole app: the sidebar and the chat move out of view at the left. The same button takes it back. The address does not say which of the two shows, so a link and Forward open the drawer beside the chat.
- The drawer is 720px wide at the start. It is never under 480px, and the chat keeps at least 400px. A drag of its edge changes the width, and the browser keeps it. A double click on the edge gives 720px back, and one click changes nothing.
- Where the chat and the drawer do not fit (the room beside the sidebar is under 880px), the review opens over the whole app and has no button to take it back.
- On a phone it covers the screen (section 3.9).
- **Entries:**
  1. A click on a file row of the Changes section opens the review at that file, in the view that the panel shows.
  2. A "Review" button in the head of the Changes section opens it at the first file. It shows when the list has a file. "Open PR" stays beside it.
  3. The key `mod+shift+d` (id `review`), as "Toggle diff pane" of Claude Code desktop. The same key closes it. In an open review, a click on another file row goes to that file.
  4. The palette: "Review changes".
- Escape, the close button or Back closes the review. Over the whole app, the first Escape takes the drawer back to its side, and the next one closes it. Escape in the chat does nothing to the drawer. Focus returns to the file row or the button that opened it.
- A thread with no folder, or whose source reads no changes, has no entry.

### 3.2 The layout

Three layouts went to hi-fi mocks before the screen was built ([issue 03](issues/03-mocks-and-pick.md)). **Layout 1 is the pick** (section 6.1, item 2). Since issue 12 it stands in a drawer, so it is also beside the conversation, as layout 3 was. Section 3.2.1 holds the details that the mocks settled.

1. **A rail and one scroll.** A file rail on the left. Each file of the view in one scroll on the right, each under a header that sticks. **The planner's pick**: 7 of 10 products use it (section 2.2), and the chunked rows of `diff-window.tsx` already carry a long scroll.
2. **One file at a time.** The same rail. The right side holds one file, with previous and next in its header. Claude Code desktop reads this way. It draws the least, so it is the fallback if layout 1 cannot hold a frame under 50ms on a large diff.
3. **The review beside the conversation.** The review takes the main area, and the conversation stays as a column of about 360px on the right. Warp and Claude Code desktop keep the chat in view. It costs the width that a split diff needs.

The parts, in any layout:

- **The header:** the title "Changes", with the thread title dimmed when the review covers the app, the view switch (Uncommitted, Branch against `<base>`), the counts of the view, "n of m viewed", the layout toggle (unified or split, the app-wide choice of `diff-layout.ts`), the wrap toggle, a refresh button, and "Open PR" when the thread has a pull request. At the right end: expand or collapse, and close. A phone has a back button in place of these two.
- **The rail:** a filter field, then the files as a tree by folder. A folder with one child folder joins it in one row (`web/src/components`). A file row shows its name, its marks (`new`, `deleted`), its counts and its viewed mark. The rail has a drag edge and keeps its width in the browser. Under 900px of review width it starts closed, so it is closed in a drawer of 720px.
- **A file:** a header with the path (folder dimmed), the marks, the counts, "Viewed", "Open in editor" where the panel has it, and a fold control. Then the rows of `DiffRows`.
- **The note dock:** at the bottom of a review that covers the app or the phone, the draft of the thread: the note tray and the composer field, folded to one line ("3 notes · Send") until it has a note or focus. Cmd+Enter sends. A send keeps the review open. Beside the chat the review has no dock: the composer of the chat is in view and holds the notes, so no message has two fields.

#### 3.2.1 What the mocks settled

Where this list and the text above differ, this list wins.

1. **The dock** is one row, folded: the count of the notes, a chip for each note, "Add a message" and "Send". A press on the row or focus in its field opens the composer. With no note, the row shows "Add a message" only.
2. **The rail has a button in the header.** The key alone would hide it from the pointer. The rail is 260px at the start. "Hide viewed" is an icon button beside the filter.
3. **The files run edge to edge**, not as cards: more width for the code, and one clean line for a header that sticks.
4. **The view switch** has the order of the thread panel: Branch, then Uncommitted. The base branch is in the tooltip.
5. **The split view needs 700px of diff width.** Under it the rows show unified, and the choice of the owner stays. Lines wrap by default in the split view and do not in the unified view, until the owner presses the wrap toggle. At 924px each side holds 55 characters. The rail, the split view and the wrap follow the width of the drawer, not of the window.
6. **A narrow header** (under about 780px of review width) drops the counts first, then the viewed count. "Open PR" then becomes "PR".
7. **A note in the split view** marks its own side only.
8. **A note is linked to its lines** by a badge with a count on the first line of its range. A chip shortens the file name and always keeps the line range.
9. **The "Updated" mark** is a dot in the rail, left of the file name, and a mark in the file header. Both go 2.5s after the owner reaches the file. A file that is at the top already shows its mark for 2.5s too.
10. **Refresh with no change** shows a check mark for 1.2s. After a failed read no check mark shows: the box of the file has the reason, and a screen reader hears "Some changes could not be read". A refresh that takes over 300ms turns its icon. A file that scrolls away, folds or leaves the list ends the wait, and then nothing shows.
11. **"Viewed" with one file on the screen** (the phone) marks the file and opens the next file that is not viewed.
12. **The phone has one column of line numbers**, not two.
13. **A diff with no changed line** (the state `no_lines` of the view model) says "No line changed in this file."
14. **An `uncounted` file asks for its diff** like any other. The runner also uses the mark for a file that it had no time to count, so only the answer says "Too large to show here."

### 3.3 The data

One new read path of the runner ([issue 01](issues/01-diff-of-a-changed-file.md)):

```text
GET /v1/threads/:id/diff?view=uncommitted|branch&path=<path of the list>
```

It answers one file:

| Field | What it holds |
|---|---|
| `path` | The path that was asked |
| `from` | The old path, when the runner pairs this new file with a deleted file of the view. The diff then holds only the changed lines. Absent for every other file |
| `diff` | The unified diff of the file as text, from its first `@@` line, with 3 lines of context. Empty for a change with no line (a new empty file, a new mode). Absent for a file with no text diff |
| `state` | `text`, `binary`, `too_large` or `unreadable`. A file that left the view answers 404 `file_unknown` |
| `key` | A short hash of the diff text, of the bytes of a binary file, or of the size and time of another file with no text. The viewed mark and the stale check compare it |
| `commit` | The full id of the commit that the view compares against: `HEAD` for `uncommitted`, the merge-base for `branch` |
| `head` | The full id of `HEAD` at the read |
| `cut` | True when the diff is over the limit and holds only its start |

- **One file for each request.** The review asks for a file when it comes near the view, at most 4 at one time. So an answer has a size limit, a list of 200 files costs nothing until the owner scrolls (a new file that can be a renamed one reads before that, two at a time), and one bad file fails alone. T3 Code loads the files of a long diff on demand the same way.
- **The limits.** A diff over 1 MiB of text or 20,000 rows comes back `cut` at that point. A file over 8MB on either side is `too_large`, as the list already leaves it `uncounted`. [Issue 01](issues/01-diff-of-a-changed-file.md) measured the numbers and kept them.
- **Safety.** The runner serves a diff only for a path that is in the list of that view at the read. Git never compares a file on disk: the runner reads both sides and makes the diff itself. It follows no link. A path that is not in the list answers 404. A read has the time limit of a changes read, and no failure throws (section 2.1).
- **The door.** The path joins `DOOR_PATHS`, so the phone reads it. It names file contents of the thread's folder, as the events of the thread already do.
- **Additive.** A 404 with the code `file_unknown` means that the file left the view. Any other 404 means a source with no such path, and the review then says "This source shows no diffs." The protocol only grows (protocol rule 7).

### 3.4 The states

| State | What shows |
|---|---|
| The list is `reading` | A skeleton in the shape of the screen: rail rows, one file header, bars for lines. No "Loading..." text |
| The list has no file | "No changes yet." in the middle, and the rail stays closed |
| The list read failed (`changesError`) | The reason and the retry time, as the panel shows them. The last good list stays below it. With no list, the reason is in the middle, with no skeleton and no rail |
| A file waits for its diff | The header at once, from the list. Bars for its lines, up to 40, in a box with the height that its counts give (the changed lines and 6 lines of context), so the page holds its place when the diff comes |
| A file's diff failed | In its box: one sentence with the reason, and "Try again". The other files are not touched |
| `binary` | "Binary file. No text diff." and "Open in editor" where the shell has it |
| `too_large`, or `uncounted` in the list | "Too large to show here." and "Open in editor" |
| `cut` | The start of the diff, then "The rest is not shown: this diff is over 20,000 lines." |
| A diff over 2,000 changed lines, a deleted file, or a generated file | Folded, with its counts and "Show diff". Generated: lock files and minified files by name, as GitHub hides generated files by default |
| A new file | Every line added. In the split view it spans both columns, as GitHub does since 2026-10-22 |
| A renamed file | One file with "old path → new path" and only its changed lines ([issue 09](issues/09-renamed-files.md)). The list names the pair (`moved`), so the row is right before its diff comes. When the list names none, the diff tells of it (`from`). Until then, and with a source that sends neither: one deleted file and one new file |
| `unsearchable`, or the answer `unreadable` | The row and the header show the mark of the panel. The box says why no diff shows |
| `unreadable` in the list (a quoted name) | The row and the header show the mark of the panel. On a touch screen, a line over the diff says what the mark means. The box waits for its diff as each other file |
| 404 `file_unknown` | The file leaves the page at the next list. Until then its box says "This file has no change now." |
| More than 200 files | The rail ends with "and n more files, not listed". The list has a limit of 200 |
| The thread has no place folder, or no git repository | No entry. The route says "This thread has no git repository." and the rail stays closed |

### 3.5 Live changes

- The list is live already: each `changes` frame gives the new list.
- A file near the view reads its diff again when: the list changes, a tool step that wrote that path ends, a turn ends, the window gets focus again, or the owner presses refresh. No timer runs. Warp and Zed follow the files; T3 Code reads again only when shown. A file far from the view keeps its old diff, and reads again when it comes near.
- The review compares the `key` of each answer with the last one. The request does not carry it. An answer with the same `key` changes nothing on the screen.
- **The page never moves under the owner.** The review keeps the first row in view at its place when a file above or below it changes its height, and when lines come or go above that row in its own file. When the row itself is gone, the nearest line that stays keeps its place.
- A link to a file (`file=`) moves the page one time, with the first list. A file that comes into the list later does not move it.
- A file whose `key` changed gets a quiet "Updated" mark on its header until the owner scrolls to it, and its viewed mark goes.
- An open note popover, a picked range and a typed note stay. When the lines of a picked range are gone, the range drops and the note text stays in the popover, which says so. When the file is gone, the text waits in a row over the dock.
- A note that is already in the draft keeps its copy of the lines (notes spec, rule 1), so a change of the file does not harm it.

### 3.6 Notes on lines

- The gutter of `DiffRows` takes a press on a line number, a drag or a shift click for a range, the + on hover, and Enter or Space from the keyboard. Each one opens the note field at once. In a step diff a first press only picks the line.
- The anchor is the `diff` anchor with `source: { commit }`, the `commit` of the answer of section 3.3.
- A note goes to the draft of the thread, so the tray of the thread view and the dock of the review show the same notes.
- One send gives each note to the agent (notes spec decision: no marker in the text, the notes are a list after the text).
- The review takes no accept, reject, stage or revert of a hunk. The owner's git steps stay in the panel ([owner git spec](../owner-git/spec.md)).

### 3.7 The viewed mark

- "Viewed" on a file header folds the file and marks its rail row. The header counts "n of m viewed".
- The mark holds the `key` of the diff. A diff with another `key` is not viewed, as on GitHub.
- The marks live in the browser, for each thread and view. They do not follow the owner to another device. A mark kept by the runner is a later step ([issue 06](issues/06-viewed-keys-and-filter.md) says why).
- "Hide viewed" in the rail leaves the viewed files out of the rail and the scroll, as Linear's "Hide reviewed". A mark then takes the file off the page at once, and the next file comes up. So `v`, `v`, `v` goes through the files. A toast with "Undo" brings the last one back.
- A mark counts until the first answer of its file says that the text changed. So a marked file never opens and folds again while the review loads.
- A file whose diff is not here yet (a deleted file, a lock file) can take a mark: its diff is read first. A file that cannot be read takes no mark, and the review says so.
- A diff near the view always asks before a folded file with a mark. At most 2 of those ask at one time, and only while no diff near the view loads.
- The total of "n of m viewed" counts the files past the limit of the list too. The line after the last file says how many files are left.

### 3.8 The keyboard

Each row gets a stable id in `web/src/lib/keys.ts`, in the form of the ids there. The place `review` is new.

| Id | Key | What it does |
|---|---|---|
| `review` | `mod+shift+d` | Open or close the review of the open thread |
| `review-expand` | `mod+shift+e` | Grow the review over the whole app, or take it back to its side. It works from the message field too |
| `review-next-file` | `j` | The next file. With a fold, the next file that is not folded away |
| `review-previous-file` | `k` | The file before |
| `review-viewed` | `v` | Mark the file at the top of the view as viewed, or take the mark off |
| `review-filter` | `t` | Focus the filter of the rail, as `T` on GitHub |
| `review-rail` | `f` | Show or hide the rail, as `F` on Graphite |
| `review-fold` | `x` | Fold or open the file at the top of the view |
| `review-send` | `mod+enter` | Send the draft with its notes |
| `escape` (exists) | Escape | Close a popover, then drop a range, then close the rail that lies over the files, then take a review over the app back to its side, then close it. In the filter: empty it, and go back to the diffs |

- **Beside the chat, a key goes to one part only:** the part that got the last press or the last focus. A letter in the review never goes to the message, and a letter in the chat never moves the review. The keys of an approval or of a question never act from the review.
- The gutter keeps its own keys: one Tab stop for each file, the arrows inside it.
- No source backs `j`, `k`, `v` or `x`: no product read gives a key for these. `j` and `k` are the keys of the full list of this app.
- `v` goes to the next view of a thread. In the review it marks the file.
- A held key acts once, as in the full list.
- The key list (`mod+/`) and the palette read the rows from the table.

### 3.9 The phone

The phone is the web UI at phone width (thread screens spec, rule 7). The more sheet of the phone holds the thread panel, so the file rows and the "Review" button of the Changes section are the entry. A tap closes the sheet and opens the review. Focus returns to the more button at close.

- **Two screens on the push stack.** First the file list: the header (back, "Changes", "n of m viewed", refresh), then the view switch, the filter with "Hide viewed" and the counts, then the files with their marks and counts, at 56px a row. With one view there is no switch, so the counts take its place and the filter never moves. A tap on a file pushes that file. Back goes from the file to the list, with the focus on its row and the scroll place kept, then to the thread. A link with `file=` opens that file, and back goes to the list.
- **One file at a time.** The header: back, the file name, "n of m", the wrap switch. Then the full path and the unified diff, which is always open. A bottom bar: previous, "Viewed", next. These three replace the file, so back still goes to the list. A press on "Viewed" in the first 400ms of a file does nothing, so a double tap marks one file. This is layout 2: one scroll of each file is too long for a thumb.
- **The open file leaves the list.** While the owner writes a note on it, its last rows and the sheet stay, the sheet says why, and "Viewed" is off. Else the screen stays and says "<name> has no change now", with a button to the list. A file that becomes a renamed one keeps its screen under the new name, with the same line at the top. When the rename ends, an open note takes the screen back to the old file. A note that is not added waits over the dock, and "Continue" opens its file first.
- Notes use the phone sheet of `diff-sheet.tsx`: a tap picks a line, and the sheet has "Add a note".
- The note dock is one row above the bottom bar ("3 notes · Send"). It opens the composer of the thread in its place, and the bottom bar goes until the composer folds, so the keyboard has room.
- A long line wraps by default on the phone. A wide diff never scrolls the page sideways.

### 3.10 Motion

The build follows the `emil-design-eng` skill. Its rules, as they land here:

| Part | Motion | Why |
|---|---|---|
| Open, expand, collapse and close of the drawer | `translate` of the drawer and of the app, 340ms, `cubic-bezier(0.32, 0.72, 0, 1)`, after a press of the pointer only. With a key, Back or a link: instant | The drawer comes from the side that it stands at, and its edge pushes the app out. Both take one distance on one curve. A keyboard action never animates. A CSS transition, so a press in the middle turns it back from where it is |
| The files in a drawer that moves | None. They take their new width once, at the press | A width that animates lays out each row in each frame |
| A jump to a file, from a key or the rail | An instant scroll | Tens of times in one review |
| The rail, shown or hidden with the pointer | `transform` and `opacity`, 200ms, `--ease-out-strong`. Shown or hidden with a key: instant. The main column takes its new width in one step | It leaves and enters the screen. A CSS transition, so a second press turns it back mid-way |
| A file that folds or opens | The height of the box by `grid-template-rows`, 200ms, `--ease-out-strong`, only for a box under 600px. A taller box snaps. With a key: instant | A long box that slides is slow and costs layout |
| "Viewed" | The check mark: `opacity` and `scale` from 0.95, 150ms. The fold follows the rule above. With a key: instant | The mark confirms the press |
| A press on a button | `scale(0.97)` while pressed, 120ms | The press must feel heard |
| The "Updated" mark | `opacity`, 150ms | It must not pull the eye |
| A popover and a menu | From its trigger (`--transform-origin`), `scale` from 0.97 with `opacity`, 150ms in, faster out | Base UI gives the origin |
| A skeleton that becomes rows | `opacity`, 150ms, no move | The shape holds, so nothing shifts |
| The phone sheets | The curve of the app's sheets, `cubic-bezier(0.32, 0.72, 0, 1)` | One feel for each sheet of the app |

- Only `transform` and `opacity` animate, except the fold above. No `transition: all`. No `ease-in`. Nothing enters from `scale(0)`.
- A hover style sits behind `@media (hover: hover) and (pointer: fine)`.
- With reduced motion: no movement and no scale, so the drawer is at its place at once. The `opacity` changes stay.
- The final pass ([issue 10](issues/10-detail-pass.md)) reviews each animation in real time and frame by frame, with the skills `review-animations`, `interrupt-ui`, `fix-layout-shift` and `break-ui`.

### 3.11 Accessibility

- The rail is a tree with one Tab stop and the arrow keys. Each row names the file, its marks, its counts and "viewed".
- Each file is a region with a heading of its path. The gutter is one Tab stop for each file, as today.
- A status region says "n files changed" when the list changes, and nothing for each line.
- Focus is visible on each control. A focus ring is never clipped by a box that scrolls.
- Add and remove are never told by colour alone: the rows keep their `+` and `−` marks.
- Light and dark use the tokens of the diff rows. No new colour.
- Each target on the phone is 44px or more.
- Beside the chat, the review is a region with a name and not a dialog: Tab and a screen reader reach both. Over the app, the app is `inert`: no Tab, no press and no screen reader reaches the parts out of view.

### 3.12 Stable ids

- The route has the id `review` in the command list of the palette.
- The parts get `data-panel` and `data-slot` names in the form of the thread panel: `review`, `review-rail`, `review-file`, `review-dock`, `review-drawer`, `review-drawer-edge`.
- No code of another part reads a DOM selector of the review, and the review reads none of another part (decision 0017).

## 4. Tests

The bar is `docs/testing.md`. Each test names its bug.

| Level | Test, by the bug it catches |
|---|---|
| Runner | "a review request reads a file outside the thread's folder" (a path with `..`, an absolute path, a path that is not in the list) |
| Runner | "a new file that git does not track yet shows no diff" |
| Runner | "a diff of a huge file fills the memory of the runner" (the answer is `cut` or `too_large`) |
| Runner | "a failed diff read ends the runner" (git fails, and the path answers a problem) |
| Runner | "the phone cannot open a diff" (the door serves the path) |
| View model | "a file that changed after I marked it viewed still shows as viewed" |
| View model | "the next file key stops at a folded file" |
| View model | "a file list that changes moves me to another file" |
| Browser, one test | "I open the review from a changed file, write a note on a line, send it, and the agent does not get the note". The coordinator scores it. Under 60, the view model and the runner tests carry it |

No browser test for a label, a layout, a width or a theme.

## 5. The tickets and the waves

| Issue | What it builds | Depends on |
|---|---|---|
| [01](issues/01-diff-of-a-changed-file.md) | The runner path, its limits, the door, the protocol client and the fake source | None |
| [02](issues/02-review-view-model.md) | The pure view model: the file tree, the order, the viewed marks, the stale check, next and previous | None. It codes against the answer of section 3.3 |
| [03](issues/03-mocks-and-pick.md) | Hi-fi mocks of the three layouts, and the pick | None |
| [04](issues/04-the-screen.md) | The route, the entries, the header, the rail, the files, each state and its skeleton | 01, 02, 03 |
| [05](issues/05-notes-and-the-dock.md) | Notes on lines with a `commit` source, and the note dock | 04 |
| [06](issues/06-viewed-keys-and-filter.md) | The viewed mark, the keys, the filter and "Hide viewed" | 04 |
| [07](issues/07-live-and-large.md) | Live changes with no move of the page, and the large diff | 04 |
| [08](issues/08-phone.md) | The phone screens | 04, 05 |
| [09](issues/09-renamed-files.md) | Renamed files as one file | 01, 04 |
| [10](issues/10-detail-pass.md) | The detail pass: motion, layout shift, interruption, hostile input, the desktop shell | 05 to 09 |
| [11](issues/11-large-diff-speed.md) | The speed of a large diff: an edit while it is open, and its scroll | 07 |
| [12](issues/12-review-drawer.md) | The drawer beside the chat, and the button that grows it over the app | 04 to 08 |

| Wave | Issues | In parallel |
|---|---|---|
| 1 | 01, 02, 03 | All three. They share no file |
| 2 | 04 | One worker. It owns the folder `web/src/components/review/` |
| 3 | 05, 06, 07 | Three workers, each in the files its issue names. They rebase on each other at merge |
| 4 | 08, 09 | Two workers |
| 5 | 10 | One worker, then a second review |
| 6 | 12 | One worker |

The machine is shared with another build, so a wave runs at most three workers.

## 6. Decisions

The owner's rule of 2026-12-30: a reversible choice takes the recommended option, with its reason, and the work goes on. A choice that is costly to undo waits for the owner as one plan, and the work that it does not block goes on.

### 6.1 Reversible, taken

| # | Pick | Options that lost | Reason |
|---|---|---|---|
| 1 | A route, not a dialog. On a wide window the route shows a drawer beside the chat, which grows over the app | The dialog of `diff-surface.tsx`, made larger. A second window. A full screen only, as built first | Back, Forward, a link to a file and the phone stack come with a route. The owner settled "a full screen" in round 11, then tried a drawer and chose it on 2026-12-31. [Issue 12](issues/12-review-drawer.md) has its picks |
| 2 | Layout 1, a rail and one scroll, on the desktop. Picked by the coordinator from the mocks of issue 03 on 2026-12-30 | Layout 2, one file at a time: no scroll from a function to its test, and a press for each file. Layout 3, beside the conversation: 564px for the diff with the rail open, too narrow for the split view | 7 of 10 products. In the mocks it keeps 924px (117 characters) for the diff at 1440px with the rail and the sidebar open |
| 3 | One file for each request | One answer with each file | A bounded answer, and one bad file fails alone |
| 4 | Two scopes: uncommitted and branch | "Last turn", each turn, commits | The list has these two views today. A turn view needs a snapshot for each turn, which the runner does not keep |
| 5 | Notes only. No accept, reject, stage or revert | The hunk actions of Codex, Warp and Zed | Claude Code desktop has none. The owner commits with the git steps of the panel |
| 6 | The viewed marks live in the browser | A table in the store of the runner, which follows the owner to the phone (as Linear) | No stored data and no migration. The later step is additive |
| 7 | A read again on a change, a step end, a turn end, focus and refresh. No timer | A poll. A file watcher for each open diff | The list already has a watcher. T3 Code gives the cost of a timer |
| 8 | The `commit` of a note is the commit that the view compares against | `HEAD` for both views | It is the commit whose line numbers the old side has. No code reads the value for logic, and the note keeps a copy of its lines |
| 9 | No syntax colours in this build | Shiki in the review only | No diff of the app has them. One later change gives them to each diff, after the bundle weight is measured |
| 10 | `mod+shift+d` opens the review | No key | Claude Code desktop uses it for its diff pane |
| 11 | A phone shows one file at a time | One scroll | No source. A thumb scroll over each file is long, and the phone already shows unified only |
| 12 | A rename shows as two files until issue 09 | Block the screen on rename data | The list has no rename mark today |
| 13 | The thread view stays mounted under a review that covers it, and is inert then. Beside the drawer it is in use | The thread view goes away, as for the family view. `display: none` | The draft files, the outgoing messages and the scroll place of the thread stay |
| 14 | The last file fills the view, with space below it | The list ends at its last line | Each file can then have its header at the top, also the last one. VS Code scrolls past the end too |
| 15 | No lazy part and no Suspense boundary in the review. A waiting list and a waiting diff are states that draw the skeleton | `useSuspenseQuery` for each file | A diff waits for its turn in a queue of 4, so a file has a "not asked yet" state that a suspended read cannot show. The skeleton and the rows share one box |
| 16 | No waiting line for the reads. A free place goes to the nearest file that has no diff, and a file that left the view stops its read | A queue in the order of the scroll | Files that the owner scrolls past do not hold up the one that they stopped at |
| 17 | One composer. The dock borrows the box that it draws into | A second composer on the same draft. The composer of the thread, lifted over the review with CSS. A dock in the drawer beside the chat, so two places for one message | The draft files and the waiting messages are state of the composer, so a second one would not show them. The thread under the review is inert, and that reaches each child |
| 18 | A press on a line number opens the note field in the review | A press picks the line, and the + or a second press opens the field, as in a step diff | A letter typed after a bare pick reaches the shortcuts of the app. The notes are why the owner opens the review |
| 19 | The browser skips the paint of each diff out of the view (`content-visibility`), and keeps the height that it laid out last. A changed diff is laid out once first | A virtual list with `@tanstack/react-virtual` | With it, 7 to 63 tasks are over 50ms in a scroll of 200 files at 4x CPU slowdown, from 364. A virtual list takes rows out of the page, so the browser cannot find a word in them |
| 20 | The review looks up the line at the top before each change, and puts it back | The scroll anchor of the browser only | A diff that changes writes its new lines into the rows that are there. The browser keeps the row, and its text is another line |
| 21 | On a phone, the previous and next buttons and "Viewed" replace the file in the history | Each one adds an entry | Back would go through each file that the owner saw. It has one place to go: the list |
| 22 | On a phone, "Viewed" goes on past the last file to the first one that is not viewed, and to the list when none is left | Stay on the file. Stop at the end | Gerrit has a key that marks a file and goes to the next one that is not reviewed. No source says what a phone app does at the end |
| 23 | The "Undo" toast shows on a phone only with "Hide viewed" on, as on the desktop | A toast after each "Viewed" | Without it the file stays in the list, and the previous button goes back to it. A toast at each file would cover the code |
| 24 | A file of the phone has no fold: a large, deleted or generated file shows its diff at once | "Show diff", as on the desktop | The tap on the file is the request |

### 6.2 Costly to undo, for the owner

None in this spec. The new path adds to the protocol and stores nothing. The two costly choices of this night's work are in the other two specs: local images in replies, and the stored shape of a branch of a thread.

## 7. Done when

1. A click on a file of the Changes section opens the review at that file, on the desktop and on the phone.
2. Each state of section 3.4 shows as written, on the fake source.
3. A note on a range of lines reaches the agent with its file, its lines and its copy.
4. A file that changes while the review is open shows its new diff, and the row at the top of the view stays at its place.
5. A diff of 10,000 lines opens in under 1s at 4x CPU slowdown, and no scroll frame is over 50ms. Issues 07 and 11 measure it and record the numbers. The scroll of one diff of 10,000 lines misses it.
6. No "Loading..." text shows. No part moves when its data comes.
7. Each key of section 3.8 works, and the key list shows it.
8. `bun preflight` and `bun run test:desktop` pass.

## 8. Out of scope

- Accept, reject, stage and revert of a hunk or a file.
- The diff of one turn, of one commit, and against another branch.
- Syntax colours, a word-level diff inside a line, and a rich view of an image or of Markdown.
- A viewed mark that follows the owner to another device.
- Review comments of GitHub in the review, and a review sent to GitHub.
- Edits of a file in the review.
