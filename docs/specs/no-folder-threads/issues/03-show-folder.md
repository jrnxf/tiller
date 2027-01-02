# Show the folder of a chat

Status: built in PR 1104. Changed from the plan:

- The thread page has no menu. "Show folder" is at the end of the machine line of the details card (thread screens spec 5.18). The phone shows it in the Details of its more sheet.
- A browser has no way to the runner, so the hub asks it down the line (`home.ask` and `home.answer`, only for a runner that names the feature `thread.home`). A runner that is away or older gives no folder, and the item stays away.
- A read stops at 10,000 files and says "10,000+ files", because a chat can install packages.
- The menu waits at most 150 ms for the first read, so no item comes into an open menu and moves Delete.
- In the shell, a thread of another Mac shows the path too: its folder is not on this Mac.

Wave 2. Spec: [threads with no folder](../spec.md), section 4.3.

## What

1. The runner answers a new read for one thread: the path of `homes/<thread>` and its number of files, or none when the folder does not exist. Count files only, with no link followed, as `removeThreadHome` follows none.
2. The row menu (`web/src/components/row-menu.tsx`) and the thread menu get "Show folder" (`thread-show-folder`) for a thread with no folder whose folder exists, with the file count at its right.
3. In the desktop shell, the item shows the folder in Finder through a new preload call (`shell.showItemInFolder`). Add the call to the list in `shell.spec.ts`, or the hidden check fails.
4. In a web view with no shell, the item shows the path with a copy button.

## Why

Today the files of a chat are hidden in a folder the owner cannot find from the app.

## Acceptance check

- In the real app: a Claude chat that wrote one file shows "Show folder" with `1 file`, and the item opens the folder in Finder.
- A Codex chat with no folder shows no "Show folder".
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "the file count of a chat folder follows a link out of the folder" (a link in `homes/<thread>` must not make the runner count or reveal files outside it).

## Dependencies

None in code. Wave 2 so that 01 lands first and the owner can try it on a real chat.
