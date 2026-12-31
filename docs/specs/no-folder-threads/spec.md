# Spec: threads with no folder

Status: built.
Date: 2026-12-26.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

The owner does not always want to work inside a project. A question, a quick script or some research needs no repository. The runner can run such a thread already, but the new-thread page cannot start one.

The change is a success when all of these are true:

1. The owner can start a thread with no folder from the new-thread page, and with one key.
2. Such threads show in the sidebar as one group named "No project".
3. The owner can open the folder of such a thread, and knows before a delete that its files go with it.
4. The owner learns that a thread with no folder cannot start on a runner before the owner sends the first message, not after.

## 2. Facts

| Fact | Where |
|---|---|
| Each part of a place is optional, so a thread with no folder is valid in the protocol | `threadPlaceSchema` in `chat/protocol/schema.ts` |
| A Claude thread with no folder runs in an empty folder of its own, `homes/<thread>` in the folder above the data folder. It runs in the Claude Code sandbox, with no write outside that folder, and loads the user settings only | `claudePlace` and `threadHomeOf` in `runner/drivers/claude/thread-home.ts`, runner spec 5.11, runner issue 29 case 2 |
| A Codex thread with no folder runs in the home folder with the read-only sandbox in the auto mode, so it writes no file | `runner/main.ts` (`cwd: place.folder ?? homedir()`, `inside`), runner issue 29 case 2 |
| An ACP thread with no folder runs in `homes/<thread>` too, with no system sandbox. Runner spec 5.11 lists it as a gap | `runner/main.ts` (`home`), runner issue 29, "What stays open" |
| The runner removes `homes/<thread>` when it deletes the thread | `runner/core/core.ts` (`thread.delete`, `removeThreadHome`) |
| Where the sandbox of Claude Code cannot start, the first turn fails with "This thread has no folder, so it runs in a sandbox, and the sandbox cannot start here: <cause>. Start the thread in a folder." On Linux the runner host needs `bwrap` (and `socat`). The runner never runs in the `sandbox/Containerfile` image, so that image is not the gap | `causeOf` and `sandboxUnavailable` in `runner/drivers/claude/driver.ts` |
| The new-thread page refuses a send with no folder: `submit()` returns when `item === null` | `web/src/routes/protocol-new-thread.tsx`, `submit` |
| The folder chip lists the folders of the threads, newest first, then the folders of the repository list, then "Choose a folder". A thread with no folder adds no item | `repositoryItems` in `chat/client/new-thread.ts`, `web/src/components/thread/new-thread-chips.tsx` |
| The sidebar groups threads by `groupKey(place)`. A thread with no repository and no folder gets the key `""`, and its group shows the label "No folder". The owner can drag it like any other group | `chat/client/threads/groups.ts`, `web/src/components/thin-sidebar.tsx` (`GroupFace` and two more labels) |
| The palette shows "No folder" for a thread with no place | `web/src/components/palette.tsx` |
| `⌘N` is `new-thread` and `N` is `new-thread-key`. `⌥⌘N` is free | `web/src/lib/keys.ts` |
| The row menu holds Open, Rename, Copy link, Snooze, Dismiss, Archive and Delete | `web/src/components/row-menu.tsx` |
| The desktop shell can already show a file in Finder | `shell.showItemInFolder` in `desktop/main/editor.ts` and `desktop/main/runner.ts` |

What comparable products do (read 2026-12-26):

| Product | Work with no folder | How |
|---|---|---|
| Codex app | Yes | A "New chat" button beside Recents. Each chat gets a folder under `~/Documents/Codex/<date>/<slug>` that stays. Users ask to change that path ([openai/codex#34499](https://github.com/openai/codex/issues/34499)) |
| T3 Code | Yes | "New thread (no project)" on `⌥⌘N`, in a scratch folder |
| Claude desktop, Code tab | No | It expects a folder. Users ask for a "No folder" default. The installed version was not checked |

No data exists on how often the owner would start a thread with no folder.

## 3. Rules

1. Base UI for each primitive. No new dependency.
2. No "Loading..." text. No layout shift when the folder menu or the sandbox state loads.
3. Each new command or menu item gets a stable logical id in the form of `web/src/lib/keys.ts`.
4. Any new runner query uses Drizzle in `runner/store/`.
5. No change to where a thread with no folder runs, or to its sandbox. This build changes only how the owner starts, sees and deletes one.

## 4. Design

The owner picked each part in a mock review on 2026-12-26 (choice A in each of four questions).

### 4.1 Start (issue 01)

- The folder menu of the new-thread page gets a first item, "No project", with the line "An empty sandboxed folder" under it and a dashed square, as T3 Code draws it. A separator follows it. A search that does not match its name hides it, and "Choose a folder" too, so Enter takes the first match. While the search has text, each folder that matches comes before "No project". With no match, Enter does nothing. The owner renamed the item from "No folder" on 2026-12-26, to match the sidebar group.
- With "No project" picked, the chip shows the dashed square and "No project". Send starts the thread with a place that has no `folder` and no `repository`. The trust step and the setup step do not apply.
- `⌥⌘N` (`new-thread-no-folder`) opens the new-thread page with "No project" picked. `⌘N` keeps its pick: the folder used last.
- The palette gets a "New thread with no project" command with the same key.

### 4.2 The sidebar (issue 02)

- The group with the key `""` reads "No project", with a dashed square in place of the letter mark, as T3 Code draws it. The owner changed it from "Chats" on 2026-12-26. It keeps the drag order and the fold of today.
- The palette reads "No project" in place of "No folder" for such a thread.

### 4.3 The folder of a chat (issues 03 and 04)

- The row menu and the Details of the thread panel get "Show folder" for a thread with no folder whose `homes/<thread>` exists. In the desktop shell it shows the folder in Finder. A web view with no shell shows the path, with a copy button.
- The item shows the number of files in the folder at its right (`1 file`, `12 files`).
- The delete dialog of such a thread says how many files go with it: "This also deletes 3 files in the folder of this chat." With no file, the line does not show.
- A Codex thread with no folder has no such folder (it runs read-only in the home folder), so it shows neither.

### 4.4 When the sandbox cannot start (issue 05)

- The runner checks once at start, again after a failed Claude start, and on a read of the providers while the last answer is "no sandbox" and older than 60s, whether the sandbox of Claude Code can start, and reports it with its providers.
- When it cannot, and the picked agent is Claude, "No project" in the menu is off, with the cause under it: "Host has no sandbox (bwrap is missing)". The page turns it off for an ACP agent too, with "This agent has no sandbox" (open question 1).
- When "No project" is picked and the owner then picks a runner or agent where it cannot start, the chip goes back to the folder used last, and the line under the composer says why.

## 5. Open questions

Each one has a recommendation.

1. **An ACP agent with no folder.** It runs with no system sandbox (fact 4). Options: (a) "No project" is off for an ACP agent, with "This agent has no sandbox"; (b) allow it, as today's runner does. Recommendation: (a), since the page promises "An empty sandboxed folder" and an ACP agent cannot keep that promise. No data on how often the owner picks an ACP agent. The coordinator took (a) on 2026-12-27. The owner can change it: it is one line in `noFolderOff` (`chat/client/new-thread.ts`), and the runner still accepts such a thread.
2. **The phone page.** It has no folder dialog. Recommendation: add "No project" as the first chip there too, in a later issue, after the owner uses it on the Mac. Not in this build. Built with the second machine on the phone (no server issue 17): the first chip, and the pick when the machine has no folder yet.
3. **Turn a chat into a coding thread.** Not in this build. The handoff dialog may cover it later.

## 6. Waves

Times are agent wall-clock estimates for the code, the checks and CI. They are not measured.

| Wave | Issues | Time |
|---|---|---|
| 1 | 01 start with no folder, 02 the "No project" group (in parallel) | 35m |
| 2 | 03 show folder, then 04 the file count on delete | 40m |
| 3 | 05 the sandbox check | 30m |

## 7. Done when

1. `⌥⌘N`, then a message and Enter, starts a thread whose `thread.start` place has no folder, in the real app on the Mac.
2. That thread shows in the "No project" group.
3. "Show folder" opens `homes/<thread>` in Finder, and the delete dialog names its file count.
4. On a Linux runner with no `bwrap`, "No project" is off with its cause, and no thread starts.
5. `bun preflight` and `bun run test:desktop` pass.

## 8. Out of scope

- Where a thread with no folder runs, and its sandbox.
- A visible folder that stays after a delete (option B of the review).
- Moving a chat into a folder (open question 3).
