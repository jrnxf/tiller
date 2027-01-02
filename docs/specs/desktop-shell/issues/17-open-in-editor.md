# Open in the editor

Status: built.

Spec: [the desktop shell](../spec.md), sections 5.1 and 5.3, and [thread screens](../../thread-screens/spec.md), sections 5.2 and 5.11.

## What

1. Two preload calls, `listEditors()` and `openInEditor({ thread, editor, path?, line?, base? })`, in a feature of their own (`desktop/main/editor.ts`), behind the origin check of each IPC handler.
2. `listEditors()` asks the system which app opens each scheme of a fixed table: `vscode`, `vscode-insiders`, `cursor` and `zed` (`app.getApplicationInfoForProtocol`). It gives the name and the icon of each installed app, once per app, then Finder.
3. `openInEditor` takes the folder of the thread from `GET /v1/threads` on the socket of the runner of this Mac. A thread that the runner does not list (a thread of another runner, a copy from the hub) opens nothing. It never takes a folder from the window.
4. The top of the work tree follows one rule: "Walk up from the thread folder to the first folder with .git. If that folder is the home folder or above it, the top is the thread folder. If a folder from there down to the thread folder has an owner other than this user or root, is writable by group or others, or has the sticky bit, the top is the thread folder too." It applies with or without a `repository` in the summary: a "Choose a folder" thread has none (thread screens, section 5.13), and its Changes paths start at the git top too. So a thread in `~/proj` does not reach all of `~` through a `.git` of dotfiles in the home folder. A thread folder that is the home folder, with a `.git` there, gets the home folder as its top: the thread works in all of `~`. The main process runs no git: a repository can set a program in its config. A Changes row names a path as git gives it, from the folder with `.git` (`base: "top"`). A link in a message names a path from the folder (`base: "folder"`). The real path must still stay inside the top. So in `~/proj`, the row `proj/a.ts` opens, and the row `.zshrc` opens nothing.
5. The real path of the file must exist and stay inside the real path of the top. So a `..` part, an absolute path elsewhere and a symbolic link out of the work tree open nothing. A path must name a file: a folder or a `.code-workspace` file would open in the editor as a workspace, with its tasks and settings. Only the main button, with no path, opens the folder of the thread.
6. An editor starts with `open -a <app> <path>`, with an argument list and no shell, as [GitHub Desktop starts an editor](https://github.com/desktop/desktop/blob/0ba53b19e134f3e7f459c33b7f43199489a94da5/app/src/lib/editors/launch.ts#L34-L36). The app is the path that LaunchServices gives for the scheme of the fixed table. A `vscode://file/...` URL makes VS Code ask the owner each time until the owner allows local paths ([`shouldBlockOpenable`](https://github.com/microsoft/vscode/blob/002aecd5bc3f324bce031159354771df65489185/src/vs/code/electron-main/app.ts#L988-L1039)), and `open -a` does not. Only a line needs the URL: `<scheme>://file/<path>:<line>`, each part of the path encoded, so a `#`, a `?` or a `%` in a name opens that file. [The VS Code docs](https://github.com/microsoft/vscode-docs/blob/98fd20ed40dfda56a143a4f10fa7f244e70ad07a/docs/configure/command-line.md#L195-L218) give this form, and [Zed parses it](https://github.com/zed-industries/zed/blob/7fc0876349576444bde0d3f09c4a342e5f3832b8/crates/zed/src/zed/open_listener.rs#L164-L167) ([the line part](https://github.com/zed-industries/zed/blob/7fc0876349576444bde0d3f09c4a342e5f3832b8/crates/zed/src/zed/open_listener.rs#L1133-L1160)). No source gives the form of Cursor: it is assumed from the VS Code fork. VS Code takes each part between two `:` that is a number as the line ([`parseLineAndColumnAware`](https://github.com/microsoft/vscode/blob/002aecd5bc3f324bce031159354771df65489185/src/vs/base/common/extpath.ts#L369-L385)), so a path with a `:` opens with `open -a`, with no line. The real path of the app must be outside the top. An app inside it is a file that the agent can write, and it opens nothing (`editor_in_the_folder`).
7. The checks read the disk, then the app opens the path. A symbolic link that a process swaps in between can still point the app elsewhere. Only a process that writes the work tree can do that swap, never the window.
8. Finder shows the item with `shell.showItemInFolder`. It never uses `shell.openPath`, which runs a `.command` file or starts a folder named like an app.
9. The web UI: "Open in" on the details card (thread screens spec 5.18), the "Open" button of a file row of Changes, a link in a message that names a file, and ⌘O (`open-in-editor` of the key table). The app used last is the default, else the first of the list, as T3 Code does it. Only the shell shows them, for a thread of this Mac.

## Why

Each of these products opens the folder of a thread in an editor:

- [Claude Code desktop](https://code.claude.com/docs/en/desktop#continue-in-another-surface) opens the folder of a session, and [a file of the chat or the diff](https://code.claude.com/docs/en/desktop#open-files-in-other-apps), in "an installed editor such as VS Code, Cursor, or Zed".
- [Conductor](https://www.conductor.build/docs/guides/use-with-cursor) opens the folder of a workspace in Cursor or VS Code, with "Open In" or ⌘O.
- The Codex app has an "Open in" menu. No OpenAI doc describes it. [A user issue](https://github.com/openai/codex/issues/19675) lists VS Code, Cursor, Zed, Antigravity, Finder, Terminal and Warp.
- [Orca](https://github.com/stablyai/orca/blob/02f048c91857e7fb1b9b9745745de5db6cab877c/src/renderer/src/lib/files/os-open/open-in-app-catalog.tsx) lists VS Code, Cursor, Zed, Devin Desktop and Antigravity IDE.
- [Emdash](https://github.com/generalaction/emdash/blob/7163ea491036a560cba6cf892cf7821a6e9721b6/apps/emdash-desktop/src/core/primitives/open-in-apps/api/open-in-apps.ts) lists Finder, Cursor, VS Code, Zed, Windsurf, Xcode, the JetBrains apps and more.

The window cannot start an app: `openExternal` takes only `https:` and `mailto:` (spec section 5.3), so the main process starts the app.

## Not in this issue

- **The first changed line of a Changes file.** A Changes row opens its file with no line. The Changes list sends no line numbers, and adding them changes chat/protocol and `runner/thread/changes.ts`. A row of its own follows.
- More editors (Xcode, Windsurf, Antigravity, the JetBrains apps). Emdash lists them, and Orca lists Antigravity IDE and Devin Desktop (once Windsurf). Emdash gives each app its own launch command, so a row of its own follows.
- A live check with a real editor: no source names a way to read which file an editor opened.

## Acceptance check

- `desktop/main/editor.test.ts` passes, with the fake runner and the fake `electron`.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "an open call opens a file outside the thread's work tree"
2. "an editor URL opens another file than the one named"
3. "a Choose a folder thread in a subfolder cannot open a Changes row"
4. "a thread outside a repository opens a file of the repository above it"
5. "a thread in the home folder opens a file above the home folder"
6. "a link opens a folder or a workspace file as a workspace"
7. "a stray .git in a shared folder widens the top"
8. "a folder that another user owns keeps the top at the thread folder"

## Dependencies

Issue 01 (the preload and the origin check). Runner issue 08 (`GET /v1/threads` with the place of each thread).
