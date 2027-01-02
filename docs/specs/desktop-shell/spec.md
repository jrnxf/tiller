# Spec: the desktop shell

Status: a draft. The owner answered its five questions on 2026-12-20 (section 7). Section 6 holds the picks of this draft.
Date: 2026-12-20.

This is one of the eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), item 1). It builds on [the thread protocol](../thread-protocol/spec.md) and [the runner](../runner/spec.md). The screens inside a thread are the spec of [the thread screens](../thread-screens/spec.md). That spec also owns the owner label of a thread and the rule of "needs you". It also holds the phone home list and the phone thread screen. The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0010](../../decisions/0010-a-thin-electron-shell.md) says that the Mac app is a thin Electron shell around the one web UI. This spec makes the shell exact. It covers the main process, the window and the line from the window to the runner on the same Mac. It also covers the sidebar around the threads and the Workspace screens. Then the keys, the menus, the notifications and the links into a thread. Last, the look in light and dark.

The build of this spec adds the folder `desktop/` (the main process and the preload) and the screens of the shell in `web/`. It adds the state that the phone can reuse to `chat/client` (decision [0008](../../decisions/0008-two-uis-on-one-core.md)). It changes no wire. A part that needs data the wire does not give is a gap in section 5.24 (decision 0014, item 5).

The spec is a success when all of these are true:

1. The Mac app opens a window of 1512 × 945 points. It shows the threads of the runner on the same Mac, with no hub.
2. The window reads the runner over its Unix socket through the main process. A frame of agent HTML in the window cannot reach the runner. An answer of the runner never opens as a page of the app.
3. The window says when the runner is not running, when it restarts, and when its version does not match. It never shows a blank list for those cases.
4. The thin sidebar grows into the full list over the window in 280ms. Each row keeps its place and grows into a band with three parts.
5. "Needs you" shows a count and filters the list to the threads that wait for the owner.
6. Each part of the shell maps to a wire event, a runner call or a local state, or it is in the gap table.
7. The same web build still works as the browser app of the service, with the host threads of today.

## 2. Facts

The facts of other products were read on 2026-12-20. "No primary source found" means a search found no page that the product owns.

| Fact | Where |
|---|---|
| The runner serves the paths of protocol section 5.11 on the same Mac, over a Unix socket of mode `0600` in the data folder of the runner. The main process of the shell passes the requests of the window on | The owner's decision of 2026-12-20, recorded in section 6. [The runner spec](../runner/spec.md) records it in section 5.7. Runner [issue 08](../runner/issues/08-socket-server.md) builds the socket server (runner spec section 8, "These parts wait"). `bun runner/main.ts` runs a runner by hand (its item 5) |
| The runner is its own program, started at login as a launchd agent. Its binary lives outside the app bundle, so an update of the app does not cut a turn | The owner's decision of 2026-12-20, recorded in section 6. Runner spec section 6, item 2 |
| Runner [issue 07](../runner/issues/07-launch-agent.md) builds `install`, `ensure()`, `start()`, `stop()`, `uninstall()`, `watch()` and the update of the runner in `runner/launchd/`, as functions that the shell calls from its main process. They use only `node:` modules. The label of the agent is one constant, `co.jrnxf.tiller.runner`, with a list of old labels that `install` boots out. Its open question 1 picks a plist in `~/Library/LaunchAgents` with `launchctl bootstrap`, and waits for the owner | Runner issue 07, items 4 and 5, "Picks" and "Open questions" |
| `launchctl kickstart` of a service that is not loaded exits with status 113, also after a `bootout`. So `start()` runs `launchctl enable` and then `ensure()`, not a bare `kickstart` | Runner issue 07, "Facts" and item 4 |
| An update of the runner waits until no turn runs, or until the owner asks for it. A marker file `bin/update-pending` holds an update that still has to restart the runner. The screens of the state of the runner, the button for an update and the setting of the log belong to this spec | Runner issue 07, item 5 and "What it does not do" |
| A summary holds the id, the runner, the title, the state name, a "needs you" mark, the place (repository, branch, folder), the provider, the model, the parent, the times of the first and the last entry, the last `seq` and the archived mark. The hub adds the line of the owner and the mailbox count | [Protocol](../thread-protocol/spec.md) sections 5.1 and 5.8 |
| The protocol names the "needs you" mark and gives no rule for when a source sets it. The runner spec does not say either. No schema of a summary exists in code. Runner issue 08 proposes `threadSummarySchema` in `chat/protocol`, in a protocol change before its two list paths | Protocol section 5.8. `chat/protocol/line.ts` has `summary: z.looseObject({})`. Runner issue 08, open question 2 |
| The state name is one of five: `idle`, `running`, `waiting`, `ended`, `failed` | `chat/protocol/session.ts` (`SessionState`) |
| The thread host of the runner sets `idle`, `waiting`, `running` or `failed`. It sets `failed` for a failed turn only. A stopped turn, a turn that a limit stopped, a turn with a denied card and a cut turn that waits end as `idle`. Here a cut turn is a turn that a runner restart cut, and a stopped turn is one that a stop or "Send now" ended (thread screens spec, section 5.8). The runner spec names no rule for `ended` | `runner/thread/host.ts` (`state`). The thread screens spec has the same fact row (its section 2.1) |
| The seen mark is a `seq` that only grows. Each source stores it with `PUT /v1/threads/:thread/seen`. The summary does not carry it yet. The owner picked the design on 2026-12-21: protocol section 5.16, built by protocol issue 09 | Protocol sections 5.8 and 5.16 |
| `GET /v1/info` gives the kind of a source, its id, its name, and the lowest and highest version it speaks. A source that does not speak the version of the app answers "update the app" or "update the server". The app sends its version with each request, and the protocol does not say how. Runner issue 08 proposes a header `Protocol-Version` | Protocol section 5.10. Runner issue 08, open question 3 |
| The cursor of a stream comes from `after=` or from the `Last-Event-ID` header. Runner issue 08 reads both. `chat/server/stream.ts` reads the header first, then a `lastEventId` query parameter. The fetch reader of `chat/client/session-stream.ts` (`sseFrames`) sends the query parameter today | Protocol section 5.4. Runner issue 08, item 3 and test 6. `chat/server/stream.ts` (`lastEventId`) |
| `tail=<n>` reads the log from the start of the turn that is `n` turns before the last one. So `tail=0` reads the last turn. The owner picked whole turns, and protocol issue 07 builds the tail read | Protocol sections 5.4 and 5.13, issue 07 |
| `thread.create` carries the runner, the place, the provider, the model, the permission mode and a first message | Protocol section 5.5 |
| `rate_limit.sample` gives the window, the utilization, the reset time and the status of a limit window. The host service writes it. The runner writes it too, for each Mac thread | Protocol section 5.2. `chat/server/mapper.ts` (`onRateLimit`), which the Claude driver of the runner uses |
| The wire has no question from the agent and no answer to one. The drivers spec adds them | Protocol section 7, question 6. Runner spec section 8 |
| At a restart, the runner writes a `result` with the status `error`, the terminal reason `runner_restart` and a subtype `runner_restart_<outcome>`: `resume`, `cancel`, `approval`, `limit`, `setting` or `no_session` | [Runner spec](../runner/spec.md) section 5.5 |
| The keep-awake setting has three values: off, on power only (the default), and also on battery | Runner spec section 5.6 and section 6, item 3 |
| The setting "resume a cut turn" is on by default, with an override for each repository. Each driver lists the modes of its provider, and the app can set a default mode for each repository | Runner spec section 6, items 1 and 4 |
| `chat/client/session-stream.ts` reads a stream with `fetch` and a body reader. `chat/client/run-stream.ts` reads with `EventSource`, for the run page of today | The code. Decision 0008 notes the `EventSource` reader |
| The sidebar of today reads the host threads from `GET /api/threads/sidebar` and `GET /api/threads` | `web/src/api/queries.ts` |
| A key check (`isShortcut`), a two-key chord (`chord`), a text-field check (`isTextTarget`) and an open-layer check (`openLayer`) exist | `web/src/lib/shortcut.ts` |
| The theme is `system`, `light` or `dark`, stored under the key `theme` of `localStorage`. The web UI toggles the class `dark` on the root element | `web/src/lib/theme.ts` |
| The week of the plan comes from the host API today: `GET /api/usage`, window `seven_day`, read each 30s | `web/src/api/queries.ts` (`usageQuery`), `web/src/routes/usage.tsx` |
| The routes of the web UI today: `/`, `/overview`, `/threads/$threadId`, `/agents/$agentId`, `/runs`, `/runs/$runId`, `/known-issues`, `/tickets`, `/schedule`, `/machine`, `/usage`, `/settings`, `/repositories/$owner/$name`, `/approve/$runId` | `web/src/router.tsx` |
| `protocol.handle(scheme, handler)` serves a custom scheme from the main process. Its request carries `initiatorOrigin`, the origin that made it: `null` for an opaque origin, and absent for a request that the browser started itself. The page cannot set it | [Electron `protocol`](https://www.electronjs.org/docs/latest/api/protocol), read through Context7 |
| `initiatorOrigin` came in Electron 45, and in 44.4 and 43.7 | The history of `ProtocolRequest` in the Electron docs, read through Context7 |
| `protocol.registerSchemesAsPrivileged` takes `standard`, `secure`, `supportFetchAPI`, `stream`, `corsEnabled` and others. Each is false by default. A scheme without `corsEnabled` "can not be loaded across origins" | The same page, and [Electron `CustomScheme`](https://www.electronjs.org/docs/latest/api/structures/custom-scheme), read through Context7 |
| `will-frame-navigate` fires when the main frame or any frame in it starts to navigate. `preventDefault()` stops the navigation | [Electron `webContents`](https://www.electronjs.org/docs/latest/api/web-contents), read through Context7 |
| `app.setLoginItemSettings({ openAtLogin })` and `app.getLoginItemSettings()` set and read whether the app itself opens at login. With `type: 'agentService'`, the same calls register a launchd agent through `SMAppService` instead. This spec does not use that form: the install of the runner is runner issue 07 | [Electron `app`](https://www.electronjs.org/docs/latest/api/app), read through Context7 |
| On macOS, `openAtLogin` "may silently fail to take effect" when the app is not packaged, code signed and notarized | The same page (the note on `setLoginItemSettings`), and [Electron code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing), read through Context7 |
| Since Electron 42, macOS notifications use the `UNNotification` API. An alert appears only from a code-signed app. An unsigned app gets a `failed` event on the `Notification` | [Electron `Notification`](https://www.electronjs.org/docs/latest/api/notification) and the 42.0 breaking changes, read through Context7 |
| `shell.showItemInFolder(fullPath)` shows a file in the file manager, and selects it if it can | [Electron `shell`](https://www.electronjs.org/docs/latest/api/shell), read through Context7 |
| `app.setActivationPolicy('accessory')` hides the app from the Dock, and the app then has no menu bar. `'regular'` is an app in the Dock. `tray.setTitle` sets the text next to a menu bar icon | The same page, and [Electron `Tray`](https://www.electronjs.org/docs/latest/api/tray), read through Context7 |
| `app.setAsDefaultProtocolClient` registers a link scheme. On macOS, the scheme must be in the `Info.plist` of the app | The same page |
| `globalShortcut.register` returns `false` and fails with no sign when another app holds the key | [Electron `globalShortcut`](https://www.electronjs.org/docs/latest/api/global-shortcut) |
| An IPC handler must check `event.senderFrame.origin` at once. An app must limit navigation (`will-navigate`) and the creation of new windows (`setWindowOpenHandler`) | [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), read through Context7 |
| `shell.openExternal` with untrusted content can start another app or open a file. With no permission handler, Electron approves each permission request of a page, such as `media` or `openExternal`. `setPermissionRequestHandler` and `setPermissionCheckHandler` of a session decide them | The same page, and [Electron `session`](https://www.electronjs.org/docs/latest/api/session), read through Context7 |
| `new Tray(image)` needs an image. `nativeImage.createEmpty()` gives an empty one. `setTemplateImage(true)` marks an image as a macOS template image, which follows the light or dark menu bar | [Electron `Tray`](https://www.electronjs.org/docs/latest/api/tray) and [Electron `nativeImage`](https://www.electronjs.org/docs/latest/api/native-image), read through Context7 |
| A browser opens at most 6 connections to one origin over HTTP/1.1, so a stream for each of many rows can block other requests | [MDN `EventSource`](https://developer.mozilla.org/en-US/docs/Web/API/EventSource) |
| Codex: a turn-end alert can be never, only in the background, or always. Approval and question alerts each have an on/off. The defaults are not stated | [learn.chatgpt.com/docs/notifications.md](https://learn.chatgpt.com/docs/notifications.md) |
| ChatGPT desktop: an alert when a reply ends while the app is in the background. "Launch at Login" is off by default. The app can show in the menu bar, the Dock, or both. Option+Space opens a chat | [ChatGPT desktop release notes](https://help.openai.com/en/articles/9703738-desktop-app-release-notes) |
| Claude desktop: Quick Entry opens from double-tap Option or Option+Space. The setup page tells the user to tick "Turn on shortcut". The app can run with no window | [Claude Quick Entry](https://support.claude.com/en/articles/12626668-use-quick-entry-with-claude-desktop-on-mac.md) |
| Docker Desktop: "Start Docker Desktop when you sign in" is off by default. The Dashboard shows "Starting the Docker Engine..." and an error dialog with the reason when the engine fails | [Docker settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/), [Docker release notes](https://docs.docker.com/desktop/release-notes/) |
| Codex keys: new chat ⌘N, command menu ⌘K or ⌘⇧P, sidebar ⌘B, settings ⌘,, next and previous chat ⌘⇧] and ⌘⇧[, the key list ⌘/, the next chat that needs attention ⌘⌥A. On the same page, ChatGPT takes ⌘⇧N for a temporary chat | [learn.chatgpt.com/docs/reference/commands.md](https://learn.chatgpt.com/docs/reference/commands.md) |
| Slack keys: settings ⌘,, start a search ⌘K or ⌘G. GitHub Desktop keys: settings ⌘, | [Slack shortcuts](https://slack.com/help/articles/201374536-Slack-keyboard-shortcuts), [GitHub Desktop shortcuts](https://docs.github.com/en/desktop/overview/github-desktop-keyboard-shortcuts) |
| Links that open one conversation: `claude://claude.ai/chat/<id>` and `codex://threads/<id>`. Slack: `slack://channel?team=…&id=…` | [Claude links](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link.md), Codex commands page above, [Slack deep links](https://docs.slack.dev/interactivity/deep-linking) |
| A custom scheme in GitHub Desktop led to a remote code execution bug in 2017 | [GitHub bounty write-up](https://bounty.github.com/2017/05/21/github-desktop-rce.html) |
| Claude desktop, Ollama and Slack download an update and apply it at the next restart. Ollama shows "Restart to update" | [Claude desktop updates](https://claude.com/docs/third-party/claude-desktop/updates), [Ollama FAQ](https://docs.ollama.com/faq), [Slack updates](https://slack.com/help/articles/360048367814-Update-the-Slack-desktop-app) |
| The look: the sidebar is 232px. The full list grows in 280ms with `cubic-bezier(0.32, 0.72, 0, 1)`. A band opens with `grid-template-rows` from `0fr` to `1fr` in 300ms, and its text fades in over 220ms after 140ms | The owner's mocks, settled on 2026-12-20 |

For Cursor, Linear and GitHub Desktop, the research found no primary source for most of the behaviors above. A row of section 6 says so where it matters.

## 3. Terms

The terms of the protocol spec (section 3) and the runner spec (section 3) hold. This spec adds:

| Term | Meaning |
|---|---|
| Shell | The Electron app: the main process, the preload, the window and its menus |
| Window | The one browser window of the shell. It loads the web UI |
| Browser build | The same web build, served by the service to a browser (decision 0008). It has no preload and no runner |
| App origin | `app://app`, the origin of the web UI inside the shell |
| Bridge | The path `/runner/` of the app origin. The main process serves it and passes each request to the runner socket |
| Source list | The sources that the app reads: the runner on the same Mac, and the hub when one is paired. The browser build has one host-thread source (section 5.4) |
| Thin sidebar | The sidebar at its normal width (section 5.7) |
| Full list | The sidebar grown over the window, with one band for each row |
| Band | A row of the full list: a card with three parts |
| Owner label | Who owns the next step of a thread, its text and its buttons. The thread screens spec owns it (section 5.8) |
| Needs you | A thread for which the owner label gives `you` (section 5.10) |
| Workspace | The five screens at the foot of the sidebar: Agents, Machines, Usage, Repositories, Settings |
| Shared core | Code in `chat/client` with no DOM, which the web UI and the later phone UI both use |
| Gap | Data that a part needs and the wire does not give |

## 4. Rules

1. **The wire is frozen.** The shell uses the paths and events of the protocol and the runner spec only. A part that needs more is in the gap table, with a fallback (decision 0014, item 5).
2. **The main process is thin.** It holds no thread state and renders nothing. It passes requests, owns the window, the menus, the notifications, the links and the updates. All screens are web UI (decision 0010).
3. **Only the app reaches the runner.** The bridge refuses each request whose initiator is not the app origin. Agent HTML and the answers of the runner never run as a document of the app origin (section 5.3).
4. **One client code.** The window reads the runner and the hub with the same client code and a base URL for each (protocol section 5.11).
5. **State the phone needs goes in the shared core.** The core has no DOM and no Electron. New code in the core uses no `EventSource`. `run-stream.ts` keeps its reader until the run page of today leaves `chat/client`. Window state stays in `web/`.
6. **Base UI for each primitive.** No Radix. No new animation library: CSS transitions carry the motion.
7. **No "Loading..." text.** A list that loads shows skeleton rows in the shape of the final rows, with no layout shift.
8. **Time text has no space.** `12s`, `18m`, `2d`.
9. **The product rule.** For a behavior choice, the shell does what most comparable products do. The behavior of the app of today is not a reason.

## 5. Design

### 5.1 The parts

```text
┌──────────────────────── the shell ────────────────────────┐
│ main process                                               │
│   window · menus · menu bar item · notifications · links  │
│   updates                                                  │
│   app://app/        → the web build in the bundle          │
│   app://app/runner/ ──http over socket──▶ runner          │
│ preload: the calls of the table below                     │
│ window: the web UI, loaded from app://app                  │
│   shared core (chat/client): sources, list, rows, search  │
└────────────────────────────────────────────────────────────┘
          │ HTTPS + SSE (when a hub is paired)
          ▼
         hub
```

- **The main process** (`desktop/main/`). It runs in the Node that Electron bundles, because Electron has no Bun runtime. Bun runs the scripts and the build.
- **The preload** (`desktop/preload/`). It exposes one object through `contextBridge`. It exposes no way to the runner: the bridge does that. The preload is a security surface, so the table below is its whole API. Each IPC handler in the main process checks `event.senderFrame.origin` first.
- **The window**. It loads the web build that ships inside the app, through the privileged `app` scheme. So the app works with no hub and no network (decision [0007](../../decisions/0007-the-runner-owns-its-threads.md), item 7).

| Preload call | What it does | Issue that adds it |
|---|---|---|
| `version()` | Reads the version of the app | 01 |
| `openExternal(url)` | Opens an `https:` or `mailto:` link in the browser, or an `http:` link of this Mac itself. Each other link is refused | 01 |
| `setTheme(theme)` | Writes the theme to the copy of the main process (section 5.20) | 01 |
| `notify({ thread, title, line })` | Shows an alert (section 5.18). The target is a thread, a section or an automation. The answer says whether the system showed it | 12 |
| `readOwner()` | The seconds since the last input of the owner, and the seconds until they count as away. Null when they are away: no input for 2 minutes, or a locked screen (`powerMonitor.getSystemIdleState`). After a sleep, the owner is away until new input. The window asks before it alerts, and before it marks a thread as seen, so the phone gets the push of a Mac that the owner left | None: reminders in the Mac app |
| `setNeedsYou({ count, threads })` | Sets the count and the threads that need you (at most 5). The main process draws the Dock badge, the Dock menu and the menu bar item from it | 12. Issues 11 and 16 read it |
| `onGo(callback)` | The main process tells the window to open a path: from an alert, the Dock menu, the menu bar item, a link or the global shortcut | 12. Issues 10, 11, 13 and 16 send it |
| `onMenu(callback)` | The main process sends a menu command that the web UI does | 11 |
| `chooseFolder()` | Opens the native folder dialog (`dialog.showOpenDialog` with `openDirectory`) on the window, and gives the picked path, or nothing on cancel. "Choose a folder" of the new thread page reads it ([thread screens](../thread-screens/spec.md) section 5.13) | 01. The thread screens issue 06 reads it |
| `listEditors()` | The apps of "Open in" ([thread screens](../thread-screens/spec.md) section 5.2): VS Code, VS Code Insiders, Cursor and Zed when an app opens their scheme (`app.getApplicationInfoForProtocol`), then Finder. Each with the name and icon of the app | 17 |
| `openInEditor({ thread, editor, path?, line?, base? })` | Opens the folder of a thread, or one file in it, in one of those apps. The main process takes the folder from `GET /v1/threads` of the runner of this Mac, never from the window, and refuses a real path outside the work tree of that folder, and a path that names a folder. The top of the work tree is the first folder up with a `.git` that git would read, read with no git: a folder with a valid `HEAD` and `objects` and `refs` under its common folder, or a `gitdir: ` file that names one (issue 18). It starts the app of its own table with `open -a <app> <path>`, and builds an editor URL (`vscode://file/<path>:<line>`) only for a line. Finder uses `shell.showItemInFolder`, never `shell.openPath` | 17, 18 |
| `startRunner()` | Calls `start()` of runner issue 07 | 03 adds the call. 15 makes it start the agent |
| `stopRunner()` | Calls `stop()` of runner issue 07 | 15 |
| `removeRunner()` | Calls `uninstall()` of runner issue 07 | 15 |
| `getRunnerUpdate()`, `onRunnerUpdate(callback)`, `updateRunnerNow()` | The state of a runner update (none, waiting for turns, updating), and the owner's ask to update now (section 5.6) | 15 |
| `showRunnerLog()` | Shows the log file of the runner in the Finder, with `shell.showItemInFolder` | 15 |
| `getOpenAtLogin()`, `setOpenAtLogin(on)` | The switch "Open the app at login" | 10 |
| `setShortcut(key)` | Registers the global shortcut. It gives `{ ok: false }` when another app holds the key | 10 |
| `setShowIn(where)` | Sets "Show the app in": `dock`, `menu-bar` or `both` | 16 |
| `getUpdate()`, `onUpdate(callback)`, `restartToUpdate()` | The update state and the restart | 14 |

The state of the runner reaches the window as a reason of the bridge, not as a preload call (section 5.5). The preload calls of the runner pass on to the functions of runner issue 07, and hold no `launchctl` of their own.

### 5.2 The window

- One window. Its first size is 1512 × 945 points, the size of the mocks. Its least size is 960 × 600. The shell keeps the last size and place of the window in its own file, and whether the window was maximized.
- The title bar is hidden (`titleBarStyle: 'hidden'`). The Electron docs pair `trafficLightPosition` with `'hidden'`. The traffic lights sit in the top row of the sidebar, as in the owner's mocks. That row is the drag area. `trafficLightPosition` puts the buttons on the center line of that row. Issue 01 picks the point from a screenshot.
- A second window does not exist in the first build. ⌘N makes a new thread, not a window (section 5.16).
- When the owner closes the window, the shell hides it, and the web UI keeps running. So the alerts, the Dock badge and the menu bar count go on (section 5.18). A click on the Dock icon, or "Show the window" in the menu of the menu bar item, shows the window again. A click on the menu bar item opens its menu only: on macOS, a `Tray` with a menu opens the menu on a click, so a show on `click` would fire under the open menu (section 5.18). The app staying open with no window is the default of a Mac app.
- The setting "Show the app in" puts the app in the Dock (the default), the menu bar, or both (sections 5.14 and 5.17).
- ⌘Q quits the app. The threads go on, because the runner is its own program.

### 5.3 The line to the runner

The window cannot open a Unix socket. So the main process serves the paths of the runner on the app origin, under the path `/runner/`, and passes each request to the socket.

1. At start, the main process registers the scheme `app` as privileged: `standard`, `secure`, `supportFetchAPI` and `stream`. It does not set `corsEnabled`. The page and the runner paths share one origin. So each fetch of the page is same-origin: no CORS header and no `OPTIONS` preflight, also for a JSON `POST`.
2. `protocol.handle('app', handler)` takes each request of the scheme. A path under `/runner/` goes to the runner. Each other path serves a file of the web build. A path outside `/runner/` that names no file and has no file extension serves `index.html`, so a reload at a route such as `/threads/<id>` or `/settings` shows that route. A missing path with an extension answers 404. A path under `/api/` answers a JSON 404. The service does the same for the browser build (`platform/http/server.test.ts`, "a UI route falls back to index.html", "a missing file with an extension gets 404, not index.html" and "an unknown /api path gives a JSON 404, not index.html"). The handler decodes the path first and then checks that it stays inside the build folder.
3. For `/runner/`, the handler checks `request.initiatorOrigin` first. It refuses (403) each request whose initiator is not exactly `app://app`. A sandboxed frame has the origin `null`, so it is refused. A request with no initiator, which the browser started itself, is refused too. The check holds on one origin as well: a frame of another origin can still send a `no-cors` `POST`, and only the handler stops it.
4. The handler also refuses (403) a `/runner/` request whose `Sec-Fetch-Dest` header is `document`, `iframe`, `frame`, `object`, `embed`, `script`, `style`, `worker`, `sharedworker` or `serviceworker`. So an answer of the runner never loads as a page, a script, a style or a worker. Issue 02 records whether Chromium sends this header on the `app` scheme. If it does not, the navigation lock below carries the rule for pages, and `nosniff` (item 6) carries it for scripts.
5. The handler strips `/runner` from the path and opens `http.request({ socketPath })` to the socket of the runner. It sends the method, the path, the headers and the body. It passes the answer back as a stream, with no buffer, so an SSE frame reaches the window when the runner writes it.
6. Each `/runner/` answer gets the headers `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`. So an HTML answer, such as an attachment, has an opaque origin even if it loads.
7. Each answer outside `/runner/` (the pages and files of the web build) gets a Content Security Policy from the protocol handler, so no `<meta>` tag is needed:
   `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'`.
   - `script-src 'self'` runs only scripts of the app origin. The runner path is on that origin too, so item 4 refuses a runner path as a script. Thus only the script files of the build run. No inline script, no `eval` and no script of another origin runs. So a script that a rendered message or a bad dependency injects does not run, and it cannot send a runner command through the origin check of item 3. The theme script of today (`web/index.html`) is a file, `/theme.js`, so it runs.
   - `connect-src 'self'` covers the runner path and the hub path (`app://app/hub/`), and nothing else. No hub origin joins `connect-src` or `img-src` (section 5.4).
   - `img-src` adds `blob:` for the image previews of an upload (`URL.createObjectURL` in `web/src/hooks/use-uploads.ts`). The attachments of the runner come from the app origin, through the bridge. The repository marks come from the host API (needs-you sidebar spec, issue 06): `web/src/components/repo-mark.tsx` reads `GET /api/repository-marks` and loads each image from `/api/repositories/:owner/:name/mark`. With no hub, those paths resolve to `app://app/api/…`, which names no file of the build, so the mark shows its two letters (section 5.24).
   - `frame-src 'none'` loads no frame by URL. The agent HTML component uses `srcdoc`. Not verified: that `frame-src 'none'` lets a `srcdoc` frame load. Issue 01 checks it, and uses `frame-src 'self'` if Chromium blocks the frame. A `srcdoc` document takes the policy of its parent, so a script in agent HTML does not run either.
   - The fonts, the icons and the manifest of the build come from the app origin, through `default-src 'self'`.
   - React sets a `style` prop through the DOM, which the policy allows. Issue 01 loads each screen and reads the console for a refusal. If a part of the web build needs `'unsafe-inline'` for styles, issue 01 adds it to `style-src` only and names the part in the pull request. A style cannot run code.
8. When the window cancels a fetch, or the answer stream closes, the handler destroys the request to the socket. So the runner sees the close and ends its stream.
9. The window reads the runner at the base URL `app://app/runner`. The client code is the same as for the hub.
10. The runner source reads streams with the fetch reader of `chat/client/session-stream.ts`, not with `EventSource` (rule 5).
11. The fetch reader sends the cursor of a stream in the `Last-Event-ID` header, in place of the `lastEventId` query parameter of today. Protocol section 5.4 names the header, and runner issue 08 reads it (section 2). The fetch reader is not `EventSource`, so it can set the header. The bridge is same-origin, so the header needs no preflight. `chat/server/stream.ts` reads the header first, so the host threads of today keep their cursor.
12. The web UI skips the service worker in the shell (the preload object exists). The scheme does not set `allowServiceWorkers`, so a registration of `/sw.js` would fail.

Three rules keep agent HTML and runner answers away from the app origin:

- Agent HTML renders only in a sandboxed `iframe` without `allow-same-origin`, and never as a document of `app://app`. So its origin is opaque, and the bridge refuses it. Each screen that shows agent HTML follows this rule, the screens of the thread screens spec too. The component fetches the HTML through the bridge, and passes it to the frame as `srcdoc`. It never sets `src` to a runner URL, because the bridge and the navigation lock refuse that load.
- The main process denies each `will-navigate` and each `will-frame-navigate` to a URL under `app://app/runner/`, in any frame. A link in the text of an agent to a runner path then opens nothing. The text of an agent is not trusted.
- The main process denies each `will-navigate` to an origin other than `app://app`. `setWindowOpenHandler` denies each new window. Both paths hand the link to the same check as `openExternal` of the preload: only an `https:` or a `mailto:` link opens in the browser, and an `http:` link to `localhost`, `127.0.0.1` or `[::1]`, which is a dev server of this Mac (thread screens spec 5.18). The main process refuses and logs each other link, such as `file:`, `smb:` or the scheme of another app. Such a link can mount a share or start another app (section 2). `openInEditor` of the preload (issue 17) does not loosen this rule: the window names a thread and a path, never a URL or an app, and the main process takes the app and builds any editor URL from its own table.

The main process also sets `setPermissionRequestHandler` and `setPermissionCheckHandler` on the default session. Both allow one permission: `clipboard-sanitized-write`, and only when it comes from the main frame of `app://app` (`details.requestingUrl` in the request handler, `requestingOrigin` in the check handler, and `details.isMainFrame` in both). The copy buttons and Copy link of the web UI write the clipboard with `navigator.clipboard.writeText`, and Electron sends that permission through the handlers. Both handlers deny each other permission, `clipboard-read` too. With no handler, Electron approves each request, `media` and `openExternal` among them (section 2). The alerts need no permission: they go through `notify` of the preload to the Electron `Notification` of the main process, not through the web `Notification` API.

Issue 01 pins Electron 45 or later, because the origin check needs `initiatorOrigin` (section 2). If a pinned Electron does not give it, the fallback is an IPC bridge through the preload. It uses a `MessagePort` for each stream and checks `event.senderFrame.origin`. Issue 02 proves which one holds.

A second scheme, such as `app-runner://`, is another origin. Electron blocks it across origins unless `corsEnabled` is set. Then the handler must send `Access-Control-Allow-Origin` and answer each `OPTIONS` preflight (section 2). One origin needs none of that, with the same origin check.

A port on `127.0.0.1` is not an option. The owner picked the socket (section 6, item 2).

### 5.4 The line to the hub, and the browser build

- When a hub is paired, the window reads it at the base URL `app://app/hub`, with the same client code. The main process sends each request to the hub over HTTPS and adds the device credential. The window never holds the credential ([sign-in spec](../sign-in/spec.md) section 5.7).
- So the hub sees no `app://app` origin and needs no CORS answer for it. The bridge of the hub keeps each check of the runner bridge (section 5.3).
- The app joins the two lists by thread id. For a thread of a runner that it reads, on this Mac or on an added machine, it shows the runner, not the copy (protocol section 5.8).
- In the shell, until the sign-in spec lands, each screen that reads the host API shows one line: "Pair a hub to see this." That covers the screens Agents and Usage, and the routes `/runs`, `/known-issues`, `/tickets` and `/schedule`. It also covers three parts: the Host card of Machines, the image column of Repositories and the host rows of Settings. The quota bar does not show (section 5.12).

**The browser build.** Decision 0008 makes the same web build the browser app that the service serves. The service serves no `/v1/threads` yet. So, until the hub copy of threads exists, the browser build works as follows:

- Its source list holds one host-thread source. It reads the host threads from `GET /api/threads/sidebar` and `GET /api/threads`, as the sidebar of today does (section 2). The shared core maps each host thread to the shape of a summary, so the rows, the groups and the search are the same code.
- It hides the runner parts: no runner source, no runner banner, no "Mac" rows, no This Mac card in Machines, and no This Mac group in Settings.
- The host screens read the host API as today.
- The web UI knows that it runs in the shell when the preload object exists.

The spec of the hub copy replaces the host-thread source with `/v1/threads` of the hub.

### 5.5 When the runner is not there

The main process knows the state of the runner from `ensure()` and `watch()` of runner issue 07, and from its own acts: a stop, an update, and "the owner removed the runner" (section 5.6). It tells the window through the bridge. `GET app://app/runner/v1/info` answers 503 with a JSON body `{ "reason": … }` when the socket does not answer. The reason is `starting`, `stopping`, `updating`, `not-running` or `removed`.

| State | How the shell knows it | What the window shows |
|---|---|---|
| Starting | From the start of the app until `ensure()` reports `up` or `down`, and while `watch()` reports `starting`. This holds when the shell starts the runner and when the runner already runs as a login agent. Reason `starting` | The sidebar shows skeleton rows. A line under the top row says "Starting the runner…" |
| Stopping | From a click on "Stop the runner" until `stop()` ends. Reason `stopping` | Each Mac row keeps its last state with a muted mark. A line under the top row says "Stopping the runner…" |
| Updating | While the update holds the state `updating` of runner issue 07 (its item 4). Reason `updating` | Each Mac row keeps its last state with a muted mark. A line under the top row says "Updating the runner…" |
| Not running | `ensure()` or `watch()` reports `down`. Reason `not-running` | A banner over the list: "The runner is not running." with the button "Start the runner". The hub threads still show, marked as copies |
| Removed | The owner removed the runner, and the flag of runner issue 07 holds (section 5.6). Reason `removed` | A banner over the list: "The runner is removed from this Mac." with the button "Install the runner", which calls `startRunner()` |
| Restarting | An open stream drops, and the socket answers again within 30s | Each Mac row keeps its last state with a muted mark. No banner for the first 5s. After 5s, a line "Reconnecting…". Each stream starts again from its cursor, in the `Last-Event-ID` header (section 5.3) |
| Version | `GET /v1/info` gives a range that does not hold the version of the app. Or a request answers "update the app", once the app sends its version (the gap "How an app sends its version", section 5.24) | A banner: "Update the app to read this runner." or "Update the runner." The list keeps the last data, read only |

Once the runner has answered `GET /v1/info` one time, a `starting` from `watch()` shows as Restarting, not as Starting. So a crash of the runner keeps the Mac rows, and the list does not flash to skeleton rows. Starting holds only until the first answer of `/v1/info`.

Docker Desktop shows a page of its own while its engine starts, and an error with the reason when it fails (section 2). The shell follows that: it names the state and gives one button. Tailscale shows "Loading Backend..." in its menu with no reason. No source for Codex or Claude desktop was found.

"Start the runner" and "Install the runner" call `start()` of runner issue 07 through the main process: `launchctl enable`, then `ensure()`. A bare `launchctl kickstart` exits with status 113 after a stop (section 2), so the shell runs no `launchctl` of its own. Inside a thread, the outcome of a restart (a `result` with the terminal reason `runner_restart`) is the spec of the thread screens.

Not verified: whether macOS asks the owner to allow the launch agent (Background Task Management). Runner issue 07 checks it on a Mac and records what it saw. If macOS can hold the agent back, issue 15 adds a reason and a banner from that record. The same holds for the status `requires-approval`, if the owner picks `SMAppService` in runner issue 07, open question 1.

The browser build shows none of these states (section 5.4).

### 5.6 The install, the start, the stop, the remove and the update of the runner

The runner build owns the code. Runner issue 07 builds `install`, `ensure()`, `start()`, `stop()`, `uninstall()`, `watch()` and the update in `runner/launchd/`, with the `launchctl` cases that it measured (section 2). The shell calls these functions from its main process. It owns only the screens and the preload calls (section 6, item 5).

- The app carries the runner binary (issue 14). The shell passes it to `install` as the bundled binary. `install` copies it out of the bundle, so an update of the app does not cut a turn (runner spec section 6, item 2).
- The install way is runner issue 07, open question 1. Its pick is a plist in `~/Library/LaunchAgents`, loaded with `launchctl bootstrap`. The answer of the owner changes `runner/launchd/`, not the shell.
- At each start, the main process calls `ensure()`, then `watch()`, and passes their states to the window as the reasons of section 5.5. While "the owner removed the runner" holds, it calls neither `ensure()` nor the update (runner issue 07, item 4).
- "Start the runner" calls `start()`. "Stop the runner" calls `stop()`. "Remove the runner" calls `uninstall()`, after a confirm dialog that says "The threads stay on this Mac." The store stays (runner issue 07, item 4). Settings holds the three buttons (section 5.14). The banners of section 5.5 hold the start too.
- `stop()` disables the agent, so the runner stays down at the next login too, until the owner starts it from the app (runner issue 07, item 4).
- The update. At each start, the main process calls the update of runner issue 07 (its item 5). The update compares the two binaries, waits until no turn runs, and then restarts the runner. The shell restarts nothing itself, and an update of the app does not restart the runner. While the update waits for running turns, Settings shows the line "A runner update waits for the running turns to end." with the button "Update now". A runner that still gives no thread list after the first poll shows the same row: an old runner that never answers cannot block its own update. "Update now" is the ask of the owner in runner issue 07, item 5: the update goes on at once, and the restart rule decides for each turn (runner spec section 5.5). So a runner update needs no "Restart to update" row (section 5.21).
- The log. The runner writes its log to `~/Library/Logs/tiller/runner.log`, and starts a new file at 10 MB (runner issue 07, item 6). Settings shows the row "Runner log" with the button "Show in Finder" (`showRunnerLog()`). The runner has no log setting of its own. A log level or a log size would be a new field of the settings path of the runner (tools for threads spec 5.11).
- Each install, update and remove of the runner is a step of the app. The owner runs no command.
- The window of the app does not open at login. ChatGPT and Docker Desktop have "open at login" off by default (section 2). Ollama is the one product found that registers itself at install. Settings has the switch "Open the app at login", off.
- A dev build (`bun run desktop`, issue 14) carries no runner binary, so it calls neither `ensure()` nor the update, and hides the runner buttons. It reads a runner that runs by hand (`bun runner/main.ts`, runner issue 08, item 5), or the fake runner of issue 02. Until one runs, the banner says "The runner is not running. Run `bun runner/main.ts` to start one."
- The signature and the notarization of the app and of the runner binary are out of the UI build (section 10). Runner issue 07 leaves them to this spec. Issue 15 records whether the install works from the unsigned package of issue 14.

### 5.7 The thin sidebar

The thin sidebar is 256px wide at first. The owner drags its right edge to change the width, as in T3 Code:

- The least width is 256px. The most leaves 400px for the chat and 300px for the thread panel. In a smaller window the sidebar gets narrower, but never under 256px. It gets its width back with the window.
- A drag to less than 64px hides the sidebar, and the same drag back shows it again. A hidden sidebar has no edge to drag. `⌘B` or the button in the window corner shows it.
- A double-click on the edge sets 256px again. The arrow keys move a focused edge by 16px.
- This device keeps the width.

From top to bottom:

1. **The top row.** The traffic lights and the title "Threads". At its right, two icon buttons: "Show the full list" and "Hide the sidebar". The thin sidebar shows no count line, as in the owner's mocks. The count line shows only in the full list (section 5.8).
2. **The search row.** "Search" with the key `⌘K`, and an icon button "New thread" (a pen).
3. **The "Needs you" row.** A link with a count badge. It filters the list (section 5.10).
4. **The list.** Rows grouped by repository: one group for each folder of the places, named by the label function of the thread screens (its issue 01, item 6), so a folder with no repository has its own group. A folder inside a checkout goes with the top of the checkout. When two such folders have the same name, each name gets its parent folder too ("one/api"), in each place of the app that names a project. Each group has a header with the repository mark, the name and a count, and it folds. The owner drags a group header to set the order of the groups, or uses "Move up" and "Move down" in its menu. A press on the + of a header starts a thread in that project (section 5.17). The order stays on this device, next to the folds. A new repository enters at the top (app shape issue 06). An archived thread and a thread in the state `ended` leave the list. The mock also hides done threads. The wire cannot tell "Ready" from "Done" (the pull request gap, section 5.24), so an `idle` thread stays until the owner archives it. To hide each `idle` thread would also hide each thread that waits for a review of its pull request. When the pull request gap closes, a "Done" thread leaves the list, as in the mock.
5. **The foot.** One row "Workspace" with a cog icon, and the weekly quota at its right (section 5.12).

A thin row has two lines:

- Line 1: the place icon and its name ("Mac" or "Host"), the model label alone (the provider shows only when the summary names no model), then at its right the status of section 5.9. The hover title gives both, as "claude · Opus 5.5".
- Line 2: the title, and a child count with a fork icon when the thread has child threads. A summary with no title shows "New thread", by the rule of [thread screens](../thread-screens/spec.md) section 5.2.

The place name: a row says "Mac", as in the owner's mocks, for its width. Each other place (Settings, Machines, the place chip) says "This Mac".

A click opens the thread in the main area. The selected row has the `--sidebar-accent` background and a title of weight 500, as in the owner's mocks.

**The thread popover.** A rest of 450ms on a row opens a popover at its right, as in T3 Code. It shows what the row cuts or leaves out:

- The whole title, the repository, the machine, the branch, the folder of the worktree and the model. A line with no value does not show.
- Then the pull requests, the last linked one first, with the state icon, the number and the title. A pull request of another repository has the name of that repository before its number. At most 5 show, then "N more".

It shows facts only, with no button and no link. While it is open, it follows the pointer to another row at once, in 150ms. It closes 150ms after the pointer leaves the list and the popover. A press or a key in the list, a scroll, a right-click, `Esc`, and a row that leaves the list or hides with the sidebar close it at once. It does not open on touch, in the narrow sheet, in the full list or while a menu of the list is open. With reduced motion, it moves with no transition.

### 5.8 The full list

"Show the full list" grows the sidebar over the window. The thread stays under it.

- The sidebar grows in width in 280ms with `cubic-bezier(0.32, 0.72, 0, 1)`. Each row keeps its place in the list. Its band opens below its two lines: `grid-template-rows` from `0fr` to `1fr` in 300ms, and the text of the band fades in over 220ms after 140ms.
- The count line sits on the title line of the top row, after "Threads": "4 open · 2 new · 1 need you · 3 working". A count of 0 does not show, as in the owner's mocks. The count of threads that need you always reads "N need you". "Open" counts the threads above the "Snoozed" and "Settled" sections: a snoozed, a settled or an archived thread is not open. "Working" counts only the open threads. With a project picked in the filter, the line counts the threads of that project. Settings, Repositories counts the open threads of a repository by the same rule. The count line shows only in the full list.
- The status at the right of line 1 of a row fades out in 120ms, because part 1 of the band holds the same state. It fades back in when the list shrinks.
- In the full list, each row is a card: a 1px border, a 6px radius, the card background, no shadow, padding 12px 12px 12px 14px, and 4px between cards. A card is 88px to 104px tall. Its height follows its content.
- The selected card has a 1.5px outline at 60% of the text color, on the card background.
- The band has three parts side by side (section 5.9). The main column holds part 1. The side column is 55% of the card, in two columns of 1.75fr and 1fr with a 24px gap, for parts 2 and 3.
- Keys: ↑ and ↓ (or j and k) move a keyboard mark. Enter opens the marked row. Esc goes back to the thin sidebar. The keyboard mark is a 1.5px outline at 28% of the text color.
- A click on a card first shrinks the list, then opens the thread.
- With reduced motion, the list and the bands change with no transition.

### 5.9 The row: three parts

**Part 1: the task and its latest event.** An icon, a bold label with an age, and the latest event, at most 2 lines. The label and the thin row status come from the state name:

| State name | Thin row status | Band label |
|---|---|---|
| `running` | A ring and the age: "4m" | "Working 4m" |
| `waiting` | "Approval 22m" with an approval card, "Question 4m" with a question card, "Waiting 22m" with no card known | "Waiting 22m" |
| `failed` | "Failed" | "Failed 1d" |
| `idle` | The age of the last entry: "3h", and "now" in the first minute | "Done 3h", "Done now", or "Stopped 3h", "Cut 3h" and "Limit 3h" |
| `ended` | The row leaves the list | "Ended 2d", where the thread shows: in the palette, and from a link |

The runner sets `failed` for a failed turn, and no `ended` (section 2). A stopped turn, a cut turn that waits and a turn that a usage limit stopped show as `idle`: "3h", and "Stopped 3h", "Cut 3h" or "Limit 3h". A cut turn that waits did not fail, so it never shows the row `failed`. The row `ended` does no harm: no runner thread reaches it today, so no row leaves the list for it. An `idle` thread whose last turn reads as failed (a limit that reset, thread screens spec 5.8) shows as `failed`: "Failed" and "Failed 9h".

"Done" for an idle thread is the label of the owner's mocks. The mocks label a failed turn "Stopped". This spec uses "Failed", the label of the owner label table (thread screens spec, section 5.8), because "Stopped" there means a denied card. The mocks also have the labels "Fixing 2m", "Ready 1d", "Merged 3h" and "Denied", and the status "Question 4m". They need pull request data, the last answer of the owner, or a question from the agent. The summary gives none of them. They are gaps, hidden in the first build (section 5.24).

**Part 2: the work produced.**

- One line for each kind: "3 files not committed +42 −8", "2 commits to push on fix/login".
- With 1 pull request, one line for it: "#214 Agent fixing e2e".
- With 2 or more pull requests, one summary line: "5 PRs · 2 merged · 1 failing · 1 checking · 1 ready".
- Under the summary line, one chip for each pull request: an icon and the number, with a ring while the agent fixes it.
- With nothing: "No changes yet".

**Part 3: the next action and its owner.** A label that names who acts, a line of text, and at most two buttons. They come from the owner label of the thread screens spec: one pure function, `ownerOf` in `chat/client`, and one table (`docs/specs/thread-screens/spec.md`, section 5.8). The thread screens issue `04-owner-label.md` builds it. The shell draws its output, and copies neither the function nor the table.

A row with an open tail stream (section 5.10) gives `ownerOf` its open card. Each other row gives it the summary only, and `ownerOf` gives the fallback for "a row with no stream" of that section. When the summary carries the last `result`, the `run.cancel` of its turn and the last card answer of that turn (one gap, section 5.24), the row passes them on too. Then `ownerOf` can give a cut turn that waits, a failed turn in the state `idle`, and "Stopped".

Part 3 shows each case of that table, and each row of its fallback table, as `ownerOf` gives it. The shell hides no case and adds none. A case whose input is a gap (a question card, a pull request, the last answer of the owner) does not hold while that input is absent, so `ownerOf` gives the next case that holds (section 5.24). Issue 04 and issue 07 build and test every case of the thread screens table, and this spec does not list them.

For each output of `ownerOf`, the band draws its label, its line of text and its buttons, at most two. The color of each label (the attention color for `you`, and the others) is in the thread screens spec, section 5.8.

Issue 04 builds the band model around `ownerOf`: the band label with its age (part 1) and the lines of part 2. It imports `ownerOf` and does not build it again.

### 5.10 Needs you

- The thread screens spec holds the "needs you" rule (its section 5.8, and its issue `04-owner-label.md`). The rule takes a snoozed thread out of the set. That includes how the shared core works it out until the protocol defines the "needs you" mark. This spec links to the rule and does not copy it. The gap table lists the protocol rule (section 5.24).
- The [thread sections](../thread-sections/spec.md) spec owns the snooze and the settle: when each one ends, and where it is stored (its sections 4.4 to 4.8).
- The row "Needs you" shows the number of threads that need you, plus the run profiles that wait for your approval. The shared core holds one count. The count line of the full list, the palette, the Dock badge, the Dock menu and the menu bar item read the same count.
- A run profile that waits for approval needs you (issue 21). Only the host gives them: the hub source of the browser build reads them from `profiles` of `GET /v1/threads` and from the `profiles` frame of its list stream, beside the host threads (hub copy spec section 5.14). A profile is no thread, so it has no row in the plain list. GitHub sends a notification for a deployment that waits for review, and lists "Requests to approve a deployment" among its push notifications. Linear puts every notification in one Inbox, a pull request that needs action included. Both put a request to approve with the other work that waits for you.
- A click filters the list (thin and full) to those threads, as a view with the empty text "Nothing needs you" and the button "Show all threads" (`show-all-threads`) under it. The button clears the filter and the project of the list options, and moves the focus to the list. The waiting profiles lead the filter, each as a row that names its repository and opens its profile page, where the owner approves it. A second click, or Esc, clears the filter.
- For each thread in the state `waiting`, the shared core opens `GET /v1/threads/:thread/events?tail=0`, which reads the last turn (section 2). It reads the open approval, its id and its options from it. The filter and the full list both use these streams, so part 3 works with the filter off too. A failed thread gets no tail stream: it has no open card, and its part 3 comes from the summary.
- The runner sets `failed` for a failed turn (section 2). Its row shows "Failed", it needs you while it has entries past the seen mark, and it alerts. A thread that waited for you (an approval or a question) and then fails alerts "Failed" too, as it was in the needs-you set already. A cut turn waits in `idle` (thread screens spec, section 5.8, case "A cut turn waits"). So it opens no tail stream, and it is not in the filter. It waits on the gap "The last `result` of a thread" (section 5.24). A turn that a limit stopped waits in `idle` too (thread screens spec, section 5.8, case "A limit stopped the turn"). It needs the last `rate_limit.sample` of the turn, which only a stream carries, so a row with no stream shows it as "Done" until the summary gap below carries that sample.
- At most 5 thread streams are open at once for each source, the stream of the open thread included. So the tail streams are the 5 threads with the newest last entry, or 4 of them while a thread is open. Another row opens its stream when it scrolls into view (the web layer passes the ids of the rows in view to the core, which has no DOM), and the oldest stream out of view closes. A stream closes when its thread leaves the state `waiting`. When the open thread waits, its stream is its tail stream. The core opens no second stream for it. Over HTTP/1.1, 5 thread streams and the list stream use all 6 connections, so a hub must serve HTTP/2 (section 2).
- Until the tail read exists (protocol section 5.13, issue 07), the shared core reads the log with no cursor, which gives the whole log.
- A thread that needs you shows its part 3 with its buttons in place. No list approves or denies, because a row does not show the whole command: an approval has one button, "Open", which leads to its card in the thread. That holds for the thin and the full list, the board and the phone home list. A one-question card answers from the row. "Retry" on a failed turn with no failed check sends `turn.retry` (thread screens spec, section 5.8). The buttons that need a gap ("Ask to fix #n", "Merge #n", "Merge when green") do not show while their data is absent, because their case of `ownerOf` does not hold (section 5.9).

The needs-you sidebar spec decided which threads need the owner, and why. It had four needs: Answer, Offer, Failed and New host.

- Answer maps to the approval case of the owner label, and Failed to the failed turn case.
- Offer (a passed run that offers a next step) and New host (a host that the sandbox refused) come from tables of the host of today, not from the wire. The first build of the shell drops them as reasons of a row. The spec of the hub copy can bring them back (section 5.24).

### 5.11 Search and the palette

- ⌘K opens the palette. Codex opens its command menu on ⌘K, and Slack starts a search on ⌘K (section 2).
- The palette has the groups "Go to", "Threads", then "Agents". A query adds "Messages" as the last group.
- "Go to", in the order of the owner's mocks: Full list of threads, Needs you, Automations, Agents, New thread. Then Machines, Usage, Repositories, Settings. Then the routes that left the sidebar: Runs, Known issues, Schedule, Tickets. Last, Archived threads (section 5.17).
- The palette shows 12 rows at most, and its list scrolls past that. ↑ and ↓ move, Enter opens, Esc closes.
- "Threads" is over the summaries that the app holds: the title, the title that the agent wrote, the first message, the repository, the branch, the provider and the model. It runs in the shared core, with no request. For a query, it also holds the archived threads that the log search answers (protocol section 5.22).
- "Messages" is the log search: the words of the owner and the answers of the agent, from 3 characters. A row has the title of the thread and the line of the message, with the words marked. Enter opens the thread at that message. A thread that shows by its title has no row in "Messages".
- An archived thread has the label "Archived" in both groups. With no query, the palette shows none.
- Each connected machine answers for its own threads. The palette shows each answer as it comes, and a slow or absent machine does not hold the rest. A machine that gives no answer in 5s has a line that says so.
- A late answer does not move the row under the highlight, nor the rows above it. Its rows that belong above come after them, until the next letter.

### 5.12 The Workspace row and the quota

The [settings dialog spec](../settings-dialog/spec.md) replaces this section and the Workspace layout of section 5.13. The foot holds "Settings" and the quota bar, and Machines, Repositories and Usage are sections of the dialog. The text below records the first build.

- The foot row "Workspace" opens the last Workspace screen that the owner used, or Agents the first time.
- At its right, in the same row, a bar and the text "41% of week". Its title (hover text): "Weekly quota: 41% used. It resets Thu 09:00."
- In the first build, the bar reads the host: `GET /api/usage`, window `seven_day`, each 30s, as the ring of today. With no hub, the bar does not show. In the shell, that holds until the sign-in spec lands (section 5.4). The runner writes a `rate_limit.sample` in each Mac thread (section 2), but no source gives the quota of the Mac account as one view. That view is a gap.
- Now the bar reads the plan limits of the runner: its own in the shell, and those of each Mac through the hub in a browser (more drivers spec 5.8, thread protocol spec 5.30). It reads no `/api/usage`.

A Workspace screen replaces the thread list with a section sidebar. The owner picked this form on 2026-12-20 (section 7):

- A row "‹ Threads" with the open count, which goes back to the list.
- The group "Workspace" with the five screens. Each shows a short meta at its right: Agents "2 running", Machines a dot for each machine, Usage "41% of week", Repositories the number of rows of its screen (one shared read with no Podman: the marks read names each repository with an approved run profile, issue 22), Settings the version ("v0.2.0"). The meta of Agents and Usage needs the host API, so it is empty with no hub (section 5.4).
- A foot line with the state of the hub: "Hub online v0.2.0", or "No hub".

### 5.13 The Workspace screens

The screens hold the level of detail of the owner's mocks. Their data:

| Screen | What it shows | Where the data comes from |
|---|---|---|
| Agents | The agents grouped as Running, Idle and Not set up yet. The cost of the week. "Start a run". An agent page with the tabs Runs, Store and Source, and Pause or Resume | The host API of today (`/api/agents`, `/api/runs`). Not the thread protocol. With no hub: "Pair a hub to see this." |
| Machines | A card for each machine: This Mac (runner, git worktrees), Host (hub and runner, Podman sandboxes), and each other paired Mac with its last time seen. Each card: live runs, CPU, memory, disk, and the toggle "Pause new runs" ("Take new runs" when paused). "Pair a machine". In the shell: "Add over SSH", and a card for each machine added over SSH | This Mac: `GET /v1/info` of the runner, and `GET /v1/machine` for the numbers. Host: the host API (`/api/machine`). The list of runners on the hub: `GET /v1/runners/access` (sign-in spec 5.11), with "Remove from the hub" in the menu of each card. The line, the version and the numbers of a Mac: `GET /v1/runners` (hub copy issue 13). "Pair a machine" opens the pairing sheet of the sign-in spec. The toggle is hidden (a gap, section 5.24). A machine over SSH: the list of the main process and the result of its last connect (section 5.26). Its numbers: `GET /v1/machine` of its runner |
| Usage | A meter for each plan window of each provider | The plan limits of the runner (more drivers spec 5.8). In a browser, through the hub (thread protocol spec 5.30) |
| Repositories | A table: repository, "New threads run on" (This Mac, or Host once a host runner speaks the protocol, section 5.14), image (Ready, Building), open count, and the default mode. "Add a repository" | The rows: one for each folder in the places of the summaries, plus the host list when a hub is paired. A row shows the `repository` of the place, else the last part of the folder path, through the label function of the thread screens (its issue 01, item 6). Then the folders of `GET /v1/repositories` of runner issue 12 that no summary names, by name. "Add a repository" opens the folder dialog, then "Trust this folder?" with "Trust and add", and sends `POST /v1/repositories` with `trust: true` (thread screens issue 12, item 4). A source with no list (a browser app, an older runner) hides it. The open count: the summaries. The image: the host API. "New threads run on" and the default mode: settings of the app in the shared core, one of each per repository (section 5.14) |
| Settings | Section 5.14 below | |

The "Open" action of a repository row goes back to the full list and scrolls to that group with a short flash.

### 5.14 The settings screens

The shell owns these screens. The thread screens own the mode pick inside a thread. The runner spec (section 8) gives the screens of the keep-awake, "resume a cut turn" and the default mode to "the screens of a thread". That row of the runner spec needs the same change. This spec does not edit the runner spec.

The owner answered on 2026-12-20 that the runner settings live on the runner, behind a settings path that the protocol spec adds. The path is `GET` and `PATCH /v1/settings` (tools for threads spec 5.11). A runner whose answer leaves a field out does not keep that setting, and its row reads "Needs a newer runner" (section 5.24).

| Group | Setting | Values | Where it lives |
|---|---|---|---|
| General | Theme | Light, Dark, System (the default) | Local: the key `theme` of today, with a copy in the main process (section 5.20) |
| General | Show the app in | Dock (the default), Menu bar, Both | The main process (`app.setActivationPolicy` and a `Tray`, section 5.17). ChatGPT offers the same setting (section 2) |
| General | App icon | Dark on green (the default), Green on dark, White on dark | Local: the key `app-icon`, with a copy in the main process. The Mac app sets the Dock tile, the browser sets the favicon (section 5.25) |
| General | Where a new thread runs | This Mac (the default), Host | The shared core settings, stored by the app. "Host" shows only when a host runner speaks the protocol (decision 0014, item 4), as on the new thread page of the thread screens (its issue 06, item 4). Until then, the setting offers This Mac only |
| General | Open the app at login | Off (the default) | The main process (`setLoginItemSettings` of the app, not of the runner) |
| This Mac | The runner | Its state (Running, Starting, Stopping, Updating, Not running, Removed, as in section 5.5), with "Stop the runner" or "Start the runner" | The main process: `stop()` and `start()` of runner issue 07 (section 5.6) |
| This Mac | Remove the runner | A button, with a confirm dialog | The main process: `uninstall()` of runner issue 07. The store stays (section 5.6) |
| This Mac | Runner update | None, or "A runner update waits for the running turns to end." with "Update now" | The main process: the update of runner issue 07, item 5 (section 5.6) |
| This Mac | Runner log | "Show in Finder" | The main process: `shell.showItemInFolder` of the log file of runner issue 07, item 6. No log setting exists (section 5.6) |
| This Mac | Keep the Mac awake while a turn runs | Off, On power only (the default), Also on battery | The runner, through its settings path (`keepAwake`) |
| This Mac | Resume a cut turn after a restart | On (the default) | The runner, through its settings path (`resumeCutTurn`) |
| Repository | New threads run on | Use the default, This Mac, Host | The shared core settings, stored by the app. It overrides "Where a new thread runs" for one repository. The thread screens spec reads it for the default of the place chip. A folder with no repository has no such setting, so its new thread falls back to "Where a new thread runs". "Host" shows only when a host runner speaks the protocol, as in the row "Where a new thread runs" |
| Repository | Resume a cut turn: an override | Use the default, On, Off | The runner, through its settings path (`repositories`, by `owner/name` in lowercase) |
| Repository | Default mode for new threads | "The default of the provider", then the modes of the provider | The shared core settings, stored by the app. `thread.create` requires a mode (protocol section 5.5), so the app always sends one by name. "The default of the provider" sends the default mode of the provider. A folder with no repository has no such setting, so its new thread uses the default mode of the provider. The list of modes of a driver is a gap. Until it exists, the pick reads the fixed provider list of the thread screens (its issue 02) |
| Notifications | Alert on this Mac when a thread needs you | On (the default) | Local, in the window. The window decides when to alert (section 5.18) |
| Notifications | Alert on this Mac when a turn ends | Only when the app is in the background (the default), Always, Never | Local, in the window |
| Notifications | Push notifications | Off (the default), for each device | The hub, by device (`/api/push/subscriptions`). The browser build only |
| Notifications | Push when a thread ends | Off (the default), for all devices | The hub (`/api/push/settings`, hub copy spec section 5.11). The browser build only |
| Notifications | Mail a daily digest | Not built | The host API of today |
| Approvals | Ask before a push or a pull request | As today | The host API. It holds for host runs only. A Mac thread runs in the mode of its provider (runner rule 5) |
| Shortcut | Global shortcut | Off (the default), a key the owner picks | The main process. The picker turns down the keys of macOS and a key with one modifier. When the register call gives `false`, the line "This key could not be set. Pick another." shows under the key picker, and the old key stays |

The settings of the runner itself (keep-awake, resume a cut turn) show only when the runner answers. The rows of the runner state, its removal, its update and its log show whenever the shell runs, so the owner can start a runner that is down. The browser build hides the whole This Mac group. The per-repository rows sit on the repository page of the Repositories screen.

Decision [0013](../../decisions/0013-product-scope.md) cuts themes and a large settings screen from the first build. This list keeps to the switches that the runner spec and the shell need, plus the light and dark switch. Runner issue 07 gives this spec the stop, the remove, the update and the log of the runner (its section "What it does not do").

### 5.15 What this spec replaces and keeps

| Earlier spec | Part | This spec |
|---|---|---|
| App shape (2026-12-15) | Two sidebar views, Threads and Dashboard, with a swap row at the foot | Replaced by the "Workspace" foot row and the section sidebar (section 5.12) |
| App shape | The chord G then D to swap the views | Replaced: ⌘K and the palette "Go to" group, and ⌘, for Settings |
| App shape | The app opens on a new thread | Kept. Codex, ChatGPT and Claude desktop open on a new chat |
| App shape | The search row with its key, skeleton rows, ages with no space | Kept |
| App shape | The six dashboard screens (Home, Runs, Known issues, Schedule, Machine, Usage) | Replaced by the five Workspace screens. Runs, Known issues and Schedule stay reachable from the palette and an agent page. The routes are in the table below |
| Needs you sidebar (2026-12-16) | Sections Needs you, Working, Snoozed, Settled | Replaced by groups by repository, the "Needs you" filter and part 3 of a row. Archived and ended threads leave the list. Archived threads show in the Archived view (section 5.17). Later, the [thread sections](../thread-sections/spec.md) spec brought Working, Snoozed and Settled back |
| Needs you sidebar | The needs Answer, Offer, Failed and New host | Answer and Failed map to cases of the owner label. Offer and New host are dropped in the first build (section 5.10) |
| Needs you sidebar | The hover card | Replaced by the band of the full list, which shows the same words. The thin sidebar has a popover with the facts of the thread (section 5.7) |
| Needs you sidebar | The ⋯ menu and the right-click menu: rename, copy a link, snooze, dismiss | Kept on both the thin row and the band, for both kinds of thread (section 5.17). "Settle" replaced "Dismiss", and the runner holds the snooze ([thread sections](../thread-sections/spec.md), section 4.10) |
| Needs you sidebar | Generated titles and repository marks | Kept. The title comes from the summary. The mark shows the image of the host API with a hub, else its two letters |

Each route of `web/src/router.tsx` today, and what the shell does with it:

| Route | Today | This spec |
|---|---|---|
| `/` | The new thread page | Kept. The app opens on it |
| `/threads/$threadId` | A thread | Kept. A link into a thread opens it (section 5.19) |
| `/overview` | Home: agents, the schedule, tickets, findings | Moved to `/agents`, the Agents screen. The old route sends the owner there |
| `/agents/$agentId` | An agent page | Kept, as the agent page of the Agents screen |
| `/runs` | The list of runs | Kept. The palette and an agent page reach it |
| `/runs/$runId` | The run page of a host run | Kept. Host runs keep it until the host runner moves to the thread protocol (decision 0014, item 4) |
| `/known-issues` | Known issues | Kept. The palette and an agent page reach it |
| `/tickets` | Tickets | Kept. The palette reaches it |
| `/schedule` | The schedule | Kept. The palette and an agent page reach it |
| `/machine` | The machine of the host | Moved to `/machines`, the Machines screen. The old route sends the owner there |
| `/usage` | Usage | Kept, as the Usage screen |
| `/settings` | Settings | Kept, as the Settings screen |
| `/repositories/$owner/$name` | A repository profile | Kept, as the repository page of the Repositories screen |
| `/approve/$runId` | The approval page of a host run, outside the shell | Kept, outside the shell, as today |

The new routes are `/agents`, `/machines` and `/repositories`, one for each Workspace screen that has none today.

### 5.16 The keyboard map

| Key | Action | Where | Products with the same key |
|---|---|---|---|
| ⌘K | Open the palette | Anywhere | Codex (command menu), Slack (start a search) |
| ⌘N | New thread | Anywhere | Codex, Slack (new message) |
| ⌘, | Open Settings | Anywhere | Codex, Slack, GitHub Desktop |
| ⌘B | Hide or show the sidebar | Anywhere | Codex |
| ⌘⇧L | Show or hide the full list | Anywhere | No product found. A pick of this draft |
| ⌘⇧] and ⌘⇧[ | Next and previous thread in the list | Anywhere | Codex |
| ⌘⌥A | Show the "Needs you" filter | Anywhere | Codex: the next chat that needs attention. ChatGPT takes ⌘⇧N for a temporary chat, so this spec does not use ⌘⇧N |
| ⌘⌥S | Open Automations ([automations](../automations/spec.md) section 5.15) | Anywhere | No product found. A pick of the automations spec |
| ⌘/ | Show the list of keys | Anywhere | Codex |
| ⌃` | Show or hide the terminal (thread screens section 5.16) | A thread of this Mac | VS Code, Cursor, Zed |
| ⌘⌥Z | Snooze the open thread until tomorrow, or wake it (section 5.17) | A thread | A pick |
| ⌘⌥E | Settle the open thread, or take it back ([thread sections](../thread-sections/spec.md), section 4.10) | A thread | A pick |
| ⌘↵ | Approve the command of the approval card once. Never the lasting grant | A thread, with an empty field and the command in view | A pick |
| ⌘⌫ | Deny the command of the approval card | A thread, with an empty field | A pick |
| S | Snooze the marked thread until tomorrow, or wake it (section 5.17) | Full list | No product found. A pick of this draft |
| E | Settle the marked thread, or take it back | Full list | A pick |
| ↑ ↓ | Move the keyboard mark | Full list, palette | All |
| j k | Move the keyboard mark | Full list | No product found. A pick of this draft |
| Enter | Open the marked row | Full list, palette | All |
| Esc | Close the top layer: dialog, menu, palette, full list, the "Needs you" filter, Workspace screen, in that order | Anywhere | All |
| Esc | Stop the turn, as the Stop button does | The field of a thread | Claude Code |

- One-key keys (j, k, S) work only outside a text field and with no layer open (`isShortcut` of today).
- In the chat of an open thread, a letter moves the focus to the field and types there (the owner's pick, 2026-12-30). A dead key, an input method and ⌘V do too. So the one-key V and N type a letter in the chat, and New thread shows no N there. V still works from Tree and Timeline, and N on each other screen. An open layer, another field, the terminal, a question card and the review keep their keys. A selection with its "Add note" button is no layer, but the open note form is. Space still scrolls the page or presses a button.
- ⌘↵ and ⌘⌫ press the button of the approval card, and only where a click would press it. The card must stand in view, with the same command and an empty field, for 1 second first. So a press for another card, or a second press of ⌘↵ that queued a message, answers nothing. The time starts again when another card shows, a dialog or a page covered the card, or the window came to the front. A held key does nothing. On a link, the keys stay with the browser (⌘↵ opens a new tab), except on the row of the open thread, where a click leaves the focus. A phone has no such keys.
- ⌘↵ also needs the start of what it approves in view, above the buttons and their fade: the buttons stay at the end of the card while a long text pushes the command under them. That start is the "Command" row, else the first row that is not about the ask itself ("Why", "Session", "Cut"), else the pull request, the changes, the effect (from its command line, if it has one), the question or the head. While it is out of view, a press does nothing and the key is dim. The 1 second starts again when it comes into view. ⌘⌫ does not need it.
- Esc in the field stops the turn when no layer and no list of the field is open. A press that closes one, a held key and an input method never stop the turn. A draft stays in the field. For 1 second after a stop, Esc does nothing, so a double press does not stop the turn of the queued message. In the review, Esc closes the review.
- The composer keys (Enter to send) are the spec of the thread screens.
- One table in `web/` holds the map. The menus, the key list (⌘/) and the palette read it.

### 5.17 Menus

- **The app menu.** About, Check for updates, Settings… (⌘,), Hide, Quit (⌘Q).
- **File.** New thread (⌘N), Close window (⌘W).
- **Edit.** The standard roles: undo, redo, cut, copy, paste, select all.
- **View.** Hide the sidebar (⌘B), Full list (⌘⇧L), Needs you (⌘⌥A), Terminal (⌃`), Reload (only in a dev build), Toggle developer tools (only in a dev build), Actual size, Zoom in, Zoom out.
- **Go.** Next thread, Previous thread, Automations (⌘⌥S), the five Workspace screens.
- **Window** and **Help**, with the standard roles. Help opens the key list.
- **A row menu** (⋯ and right-click on a row or a band): Open, Rename, Copy link, Pin, Settle, Snooze, Archive (`thread.update` with `archived`), Delete (`thread.delete`, after a confirm dialog). The menu is the same on both kinds of thread. Settle and Snooze show a key only where it works on that row: `E` and `S` in the full list, ⌘⌥E and ⌘⌥Z on the row of the open thread.
- **Rename by a click.** A click on the title in the top bar of a thread edits the name in its place. Enter and a press outside save, and Esc cancels. An empty name changes nothing. A name over 120 characters stays in the field, with the words of the rename dialog. When another thread opens, a toast says why the name was not saved. When the runner refuses the name, a toast says why, and the field opens again with the words. The name goes to the thread of the click, also when another thread opens before it is saved. A phone has only the row menu. The title is not a drag area, and the space around it is.
- **Snooze.** "Snooze until" opens a menu of four times, and each row shows its time: In 1 hour, This evening (18:00), Tomorrow (09:00) and Next week (the next Monday, 09:00). "This evening" goes at 18:00. On a Sunday, Tomorrow stands for Next week too. A time counts from the press, in the calendar of the device. The key ⌘⌥Z on the open thread and `S` in the full list snooze until tomorrow, and the row Tomorrow shows the key that works on it. A snoozed thread has the item "Wake now". The runner of the thread holds the snooze, so each device shows the same. A snooze ends at its time, or when the thread asks, needs an approval or fails. The rule is in the [thread sections](../thread-sections/spec.md) spec (section 4.4), and the reasons are in [decision 0025](../../decisions/0025-a-thread-settles-and-snoozes-in-the-runner.md).
- **The project menu** (⋯ and right-click on a group header): "New thread in <project>", "Open folder", Move up and Move down. The header also has a + for the first item. The + and the ⋯ show on hover and on keyboard focus, over the end of the header, so nothing moves. A phone shows no +, and the menu has the item. The new thread starts in the main checkout of the project, on the machine of its newest thread. It opens a fresh page, and a draft with words stays in the list. The group "No project" has "New thread with no project". A project with no known folder has neither. A machine whose address another runner took starts no thread, so a project that is only there has neither too.
- **Open folder** shows only in the desktop app, for a project on this Mac with a thread in its checkout or in a worktree of it. It opens the main checkout for a thread in a worktree. The page names a thread, never a path, and the main process asks the runner for the folder. It opens in the Finder.
- **Settle.** One item, with the key ⌘⌥E on the open thread and `E` in the full list. It replaced "Dismiss", which archived the thread. A settled thread leaves the groups and shows at the end of the list ([thread sections](../thread-sections/spec.md), sections 4.3 to 4.7).
- **The Archived view.** The palette entry "Archived threads" opens the list of archived threads. Its row menu has Unarchive (`thread.update` with `archived` off) in place of Archive. Esc goes back to the list.
- **An archived thread says so.** Its page has one line above the field, also on a phone: "Archived 2d ago" and the button Unarchive. A message also takes the thread out of the archive. The conversation does not move when the line goes.
- **The Dock menu.** New thread, and the threads that need you, at most 5.
- **The menu bar item.** It shows when "Show the app in" is Menu bar or Both (section 5.14). The main process draws it with a `Tray`. A `Tray` needs an image (section 2), so the bundle holds a template image for it. The icon stays in view at a count of 0. Its title is the needs-you count, with no title at 0. Its menu holds what the Dock menu holds: New thread and the threads that need you, at most 5. Then "Show the window" and "Quit". A click on a thread opens the window on it. A click on the item opens the menu only. The window shows through "Show the window". ChatGPT offers the Dock, the menu bar, or both (section 2).

With "Show the app in" at Menu bar, the main process sets the policy `accessory`. Then the app has no Dock icon and no menu bar of its own (section 2). The keys of section 5.16 still work, because the web key table handles them in the window. Not verified: that the Edit keys (⌘C, ⌘V) and ⌘Q work in the window with no menu bar. Issue 16 proves it, or names the fix.

The menus are web menus (Base UI `Menu`) inside the window, except the app menu bar, the Dock menu and the menu bar item, which the main process builds.

### 5.18 Desktop notifications

- An alert shows when a thread starts to need you (section 5.10): an approval or a failure. A question from the agent joins them when the drivers spec adds it (section 5.24). The alert does not show when the window has focus, that thread is open and the owner is at the Mac (`readOwner()`).
- An alert shows when a turn ends (the state name goes from `running` to `idle` or `failed`) only when the app is not in front, or when nobody is at the Mac. A turn that ends in `failed` and starts to need you gives the needs-you alert only, so one change gives one alert. Codex has the same choice (never, in the background, always), and ChatGPT alerts in the background. The owner picked these defaults on 2026-12-20 (section 7). A quiet run gives no alert (automations spec 5.7).
- An alert that did not show because the owner counted as here waits for their next input. With none, they left just before it, so it shows when they count as away: after the 2 minutes, or at a lock. It shows once. It does not show when the thread no longer asks, or when the owner read, snoozed or settled it on another device. A restart of the app keeps it. It shows with the words of that moment: after a restart of the runner cancelled the card, it says so. While the runner is down it waits, for 24h at most. An owner who reads for 2 minutes with no input gets it too, and the owner accepted that on 2026-12-31.
- The alert text: the title of the thread, then one line ("Wants to push to main", "Failed", "Done", "Stopped", "Cut", "Limit").
- A click on an alert opens the window on that thread.
- The Dock badge is the needs-you count. No badge at 0.
- The window decides when to alert, from the summary stream of the shared core. It asks the main process to show it through the preload (`notify`). The main process shows it with the Electron `Notification`. A closed window is hidden, not gone, so it still decides (section 5.2).
- A reminder alerts too, while the switch "Alert on this Mac when a thread needs you" is on. The runner sends it on a stream, and the window answers with whether the alert showed (no-server spec 5.8). A click opens the thread of the reminder, or its automation.
- With the app quit, no Mac alert shows. Push to the phone is the hub's (the spec of the hub copy).

### 5.19 Links into a thread

- The shell registers one scheme. Its name is the name of the app, which waits on the task of the final name (decision 0014, item 7). Until then, the code holds the name in one constant.
- The placeholder name and the app id hold only in local builds, which never leave the Mac. Decision 0014 puts the name task first because the app id and the scheme reach other machines. A build reaches them only through the release job and the feed of updates, which are out of this spec (section 10). So the name task must close before that job, not before issue 01. The label of the launch agent is the constant of runner issue 07 (its pick 1). Its `install` boots out each old label of its list, so a rename leaves no stale agent.
- On macOS, the scheme works only when it is in the `Info.plist` of the app, so only in a package (section 2). A dev build opens a link only while it runs.
- Forms, as in Claude and Codex: `<scheme>://threads/<thread id>` opens a thread. `<scheme>://threads/new` opens a new thread. `<scheme>://settings` opens Settings. Nothing else.
- The main process reads the link, checks that the id has the shape of a thread id, and tells the window to go there (`onGo`). A link never runs a command and never fills the composer. The GitHub Desktop bug of 2017 came from a link that did more than open a place (section 2).
- A link to a thread that the app does not know opens the list with the line "No such thread on this Mac or the hub."
- The web UI keeps its route `/threads/$threadId`, so the same path works in a browser.

### 5.20 Light and dark

The shell uses the Graphite tokens of the base page of the owner's mocks. The settled mocks use the same tokens with no change. The tokens are CSS variables on `:root` with the light values.

| Token | Light | Dark |
|---|---|---|
| `--page` | `oklch(0.975 0 0)` | `oklch(0.115 0 0)` |
| `--bg` | white | `oklch(0.145 0 0)` |
| `--card` | white | `oklch(0.185 0 0)` |
| `--fg` | `oklch(0.145 0 0)` | `oklch(0.985 0 0)` |
| `--border` | `oklch(0.922 0 0)` | white at 10% |
| `--sidebar` | `oklch(0.985 0 0)` | `oklch(0.17 0 0)` |
| `--sidebar-accent` (the selected thin row) | `oklch(0.948 0 0)` | `oklch(0.25 0 0)` |
| `--live` (working) | `oklch(0.5 0.15 255)` | `oklch(0.8 0.11 250)` |
| `--attn` (needs you) | `oklch(0.52 0.11 80)` | `oklch(0.87 0.13 92)` |
| `--pass` | `oklch(0.5 0.12 155)` | `oklch(0.74 0.12 155)` |
| `--fail` | `oklch(0.49 0.2 27)` | `oklch(0.72 0.17 22)` |
| `--r`, `--r-lg`, `--r-xl` | 6px, 8px, 10px | the same |

- One switch sets the scheme: the class `dark` on the root element. `web/src/lib/theme.ts` toggles it today from the theme setting and, for System, from `prefers-color-scheme`. The dark values apply under `.dark`. The base page of the mocks uses a `data-scheme` attribute in its place. The shell keeps the one class.
- The theme lives in `localStorage` of the window, which the main process cannot read before the window exists. So the main process keeps a copy of the theme value in its own file. The window writes the copy on each change, through `setTheme` of the preload.
- At start, the main process reads its copy. It sets `nativeTheme.themeSource` to the same value (`system`, `light` or `dark`), so the menus and the title area match the window. It sets the background color of the window to `--page` of the scheme, so no white flash shows before the web UI paints.

### 5.21 Packaging and updates

The UI build needs only this much:

- A dev command, `bun run desktop`, builds the web UI and starts Electron on it, with no signature.
- A package command makes an unsigned `.app` for a local test.
- The update: the app downloads an update in the background and shows "Restart to update" in the app menu and in a quiet row at the foot of the sidebar. A restart applies it. Claude desktop, Ollama and Slack do this (section 2).
- A restart of the app does not restart the runner. A newer runner in the new app goes through the update of runner issue 07, which waits until no turn runs by itself. So the runner update has no restart button. Its one control is "Update now" in Settings (section 5.6).
- The signature, the notarization, the feed of updates and the release job are out of the UI build (section 10). They need the Apple Developer account of the owner (99 USD each year, decision [0009](../../decisions/0009-the-phone-app.md)).

### 5.22 The shared core and the local state

Decision 0008 shares the protocol and the stream state with the later phone UI. This spec adds to `chat/client`:

| Shared core (`chat/client`) | Why the phone needs it |
|---|---|
| The source list: each source, its base URL, its kind and version from `/v1/info`, its connection state. The host-thread source of the browser build (section 5.4) | The phone reads the hub as one source |
| The joined thread list: the summaries of all sources, joined by id, the runner before the copy | The phone shows the same list |
| The set of threads that need you, from `ownerOf`, its count, and the filter | The phone shows the same count, and push opens the same view. The phone home list uses the same rule (thread screens spec, section 5.12) |
| The tail streams of the threads in the state `waiting`, at most 5 (section 5.10) | The phone answers a card in place too |
| The seen mark: the larger of the two sources, and "new" from it. Until the seen path exists, a local mark for each device | The phone and the Mac must agree on what is new |
| The section of a thread: active, working, snoozed or settled, from the state of the runner ([thread sections](../thread-sections/spec.md), section 4.3) | The phone list, the board and the search give the same answer |
| The band model: the label with its age (part 1) and the lines of part 2. Part 3 is `ownerOf` of the thread screens spec | The phone shows the same parts in a narrow form |
| The search over the summaries | The phone has the same search |
| The settings of the app that are not about one device: where a new thread runs, and for each repository where its new threads run and its default mode | The same choices on the phone |

Local state, in `web/` or `desktop/` only:

| Local state | Where |
|---|---|
| The size and place of the window, the start-at-login switch, the global shortcut, "Show the app in" | `desktop/` |
| The sidebar width, hidden or shown, thin or full, and the folded repository groups | `web/`, per device |
| The keyboard mark, the open palette, the last Workspace screen | `web/` |
| The notification switches of this Mac | `web/` |
| The theme | `web/`, with a copy in `desktop/` (section 5.20) |

### 5.23 Where each part gets its data

Each part maps to a wire path or event, a runner call, the host API of today, or local state. A part with no source is a gap (section 5.24).

Two fakes serve the tests, each for its own layer. The fake runner of issue 02 tests the bridge, the main process and the tail streams of issue 07, because only a socket can count open streams. The fake source of the thread screens (its issues 01 and 05) drives the screens.

| Part | Source |
|---|---|
| The list of rows | `GET /v1/threads` and `GET /v1/threads/events` of each source (wire). On the runner, both wait for the schema of a thread summary (runner issue 08, open question 2). In the browser build: `GET /api/threads/sidebar` and `GET /api/threads` of the host (host API), until the hub copy exists |
| Grouping by repository | The folder of the place in the summary (wire), named by the label function of thread screens issue 01, item 6 |
| Thin row line 1: place, agent, status | The runner and the place, the provider and model, the state name, the time of the last entry (wire). "Question 4m": gap |
| Thin row line 2: title, child count | The title ("New thread" when it is empty, thread screens section 5.2), and the count of summaries whose parent is this thread (wire). The runner gives a thread made in the app the first line of its first message as its title |
| Archived and ended threads leave the list | The archived mark and the state name `ended` (wire) |
| Count line of the full list: open, new, need you, working | Open: not archived and not `ended`. Need you: the needs-you count. Working: the state name `running`. New: the last `seq` against the seen mark (gap: the summary has no seen mark) |
| Part 1: label | The state name, through the table of section 5.9 (wire). Its age: the time the state began (gap). Fallback: the time of the last entry. "Fixing", "Ready", "Merged", "Denied": gap |
| Part 1: latest event | Gap. Fallback: the title on 2 lines |
| Part 2: work produced | Gap. Fallback: the part is empty. "No changes yet" is not shown |
| Part 3: owner, label, text | `ownerOf` (thread screens spec) from the summary and, for a thread that needs you, the open approval (wire). The last `result` with the `run.cancel` and the last card answer of its turn: gap |
| Part 3: the question of an approval | `GET /v1/threads/:thread/events?tail=0`, opened for each thread in the state `waiting`, at most 5 (section 5.10). The tail read is a gap until protocol issue 07 (section 5.13). Fallback: a read with no cursor. The answer goes from the card in the thread |
| Part 3: "Retry" on a failed turn | `turn.retry` (wire) |
| Part 3: a question and its buttons | Gap |
| Part 3: "Agent fixing", "Ready for you", "Waiting for CI", "Merge #n", "Merge when green", "Ask to fix #n" | Gap |
| Needs you count, filter, Dock badge, Dock menu, menu bar item | `ownerOf` in the shared core (local). The protocol rule of the mark: gap until protocol issue 11 |
| Seen: a row is no longer new | `PUT /v1/threads/:thread/seen` when the thread view is open, the window has focus and the last entry is in view, at most once each 2s for each thread (protocol section 5.16). A gap until protocol issue 09 (section 5.16). Fallback: a local mark for each device, and no seen write |
| Search | The summaries in the shared core (local), and `GET /v1/search` for the log text and the archived threads |
| Row menu: rename, archive, unarchive, delete | `thread.update`, `thread.delete` (wire) |
| Row menu: settle, snooze | `thread.settle` and `thread.snooze` (wire) |
| Archived view | `GET /v1/threads?archived=only` and its stream (wire, protocol section 5.21, issue 12). Until issue 12 lands, the summaries with the archived mark: the runner lists each thread, archived ones too |
| Runner states | `ensure()`, `watch()`, `stop()` and the update of runner issue 07, in the main process (local). `GET /v1/info` (wire) |
| Settings: the runner, its removal, its update, its log | The functions of runner issue 07 through the preload (local) |
| Weekly quota | `GET /v1/limits` of the runner (wire). In a browser, `GET /v1/runners` of the hub |
| Agents screen | The host API of today |
| Machines: This Mac | `GET /v1/info` of the runner, and `GET /v1/machine` for the numbers (wire) |
| Machines: other Macs, CPU, memory, disk | `GET /v1/runners` of the hub: the line, the version and the last `machine` frame of each runner (hub copy issue 13). Host card: `/api/machine` (host API) |
| Machines: "Pause new runs" | Gap. It is hidden |
| Machines: "Pair a machine" | `POST /v1/pairings` of the sign-in spec (issue 08). It shows with a hub |
| Machines: "Add over SSH", and the card of a machine over SSH | `/usr/bin/ssh` and the scripts of the main process, through the preload (local). On the host: the `start --json` and `stop --json` of the runner (runner spec 5.19). Section 5.26 |
| Repository mark | The host API (`GET /api/repository-marks` and the mark route) with a hub. Else the two letters and the hue of `markLetters` and `markHue` (local) |
| Repositories: open count | The summaries (wire). Image: host API (section 5.24) |
| Repositories: the rows and "Add a repository" | Built: `GET` and `POST /v1/repositories` of runner issue 12 (wire), shown by thread screens issue 12. A source with no list keeps the fallback: the repositories in the places of the summaries, and the host list with a hub, and "Add a repository" is hidden |
| Settings: keep-awake, resume a cut turn | The settings path of the runner (wire, section 5.14) |
| Settings: where new threads run, default mode of a repository | The shared core settings (local), sent with `thread.create` (wire). The list of modes of a driver: gap. Fallback: the fixed provider list of the thread screens (its issue 02) |
| Settings: theme, notifications on this Mac, open at login, shortcut, show the app in | Local |
| Notifications | The summary stream (wire), shown by the main process (local) |
| Links into a thread | The main process (local). The scheme waits on the name task |
| Updates | The main process (local) |
| Window, menus, keys | Local |

### 5.24 The gaps

The wire is frozen. Each gap below is not in the protocol or the runner spec. Each has a fallback, so the UI build does not wait. The UI build draws each gap part in tests with one fake source: the fake source of the thread screens (its issues 01 and 05), with each gap field below in its fixture summaries. So its layout is real, and one fake serves both specs.

| Gap | Parts | Fallback in the first build | Where it could come from |
|---|---|---|---|
| The rule of the "needs you" mark | The needs-you count, the filter, the badge, the Dock menu, the menu bar item, the alerts | `ownerOf` works it out in the shared core (thread screens spec, its issue `04-owner-label.md`) | Protocol section 5.18, issue 11 |
| The tail read (`tail=<n>`) | Part 3 answers in place | A read with no cursor, which gives the whole log | Protocol section 5.13, issue 07 |
| The seen path (`PUT /v1/threads/:thread/seen`) | "New", the needs-you rule | A local seen mark for each device. No seen write | Protocol section 5.16, issue 09 |
| The seen mark in the summary | "New" count, bold rows | No "new" count. Bold only after a seen mark in this session | Protocol section 5.17 (`seenSeq`), issue 09 |
| The latest event as one line in the summary | Part 1 | The title on 2 lines | Protocol section 5.17 (`latestEvent`, a kind and its values that the app words), issue 10 |
| The time the state began | Part 1 age, thin row status | The time of the last entry | Protocol section 5.17 (`stateSince`), issue 10 |
| A question from the agent and its answer | Part 3, the status "Question 4m", the alert "Asks a question" | Hidden. The thread shows the last text | The drivers spec (protocol section 7, question 6) |
| Pull requests of a thread, their checks, and who fixes them | Part 2, the cases of part 3 that need them, the labels "Fixing", "Ready" and "Merged" | Hidden | A summary field, or an event of the spec of the drivers or the hub copy |
| The last `result` of a thread, with the `run.cancel` of its turn and the last answer of the owner to a card in that turn, in the summary | A cut turn that waits in the filter. Part 3: a cut turn that waits, a failed turn in the state `idle`, and "Stopped". "Stopped" needs the card answer too: a deny in that turn, then a `result` with the status `error` (thread screens spec, section 5.8) | Absent: `ownerOf` gives the fallback of a row with no stream (thread screens spec, section 5.8) | Protocol section 5.17 (`lastResult`, `lastCardAnswer` and `limit`), issue 10. `limit` carries the rejected limit of that turn, so a row with no stream gives the case "A limit stopped the turn" |
| The last answer of the owner to a card, as a label | The label "Denied". The case "Stopped" reads the card answer of the gap row of the last `result` | The next case of the owner label that holds | Protocol section 5.17 (`lastCardAnswer`), issue 10 |
| Files not committed and commits to push | Part 2 | Hidden | The runner reads git in the place, and gives the files to a reader of the thread stream: `changes` of the `session` frame (protocol spec 5.3). A row with no stream has no such field, and commits to push have no field yet. A field of the summary, through the protocol spec |
| Offer and New host as reasons of "needs you" | Part 3, the filter | Dropped | The spec of the hub copy |
| The hub copy of threads | The thread list of the browser build | The host-thread source on `/api/threads` (section 5.4) | The spec of the hub copy |
| The numbers of a machine over SSH (live runs, load, memory, disk) | Machines | Built ([issue 24](issues/24-numbers-on-remote-machine-cards.md)): the card shows them while the connection is up. A runner with no such route gets no row | `GET /v1/machine` of its runner (protocol section 5.31), over the connection of section 5.26 |
| Pause new runs on a machine ("Pause new runs", "Take new runs") | Machines | Hidden | The runner spec, through the protocol spec (This Mac). The host API (Host) |
| A search of log text | Search | Titles, repositories, branches, providers and models only | Built: protocol section 5.22, issue 14 |
| Whether `GET /v1/threads` lists archived threads | The Archived view | The archived threads that the list gives, and the threads archived in this session | Protocol section 5.21, issue 12: the list leaves them out, and `archived=only` gives them |
| A settings path on the runner: keep-awake, resume a cut turn and its override for each repository | Settings | A row whose field the runner leaves out shows its default, off, and reads "Needs a newer runner" | Built: `GET` and `PATCH /v1/settings` give `keepAwake`, `resumeCutTurn` and `repositories` (tools for threads spec 5.11), and the runner acts on each one (runner spec 5.5 and 5.6) |
| The list of modes of a driver | The default mode of a repository | Only the fixed provider list of the thread screens (its issue 02). The app sends the provider's default mode by name | The drivers spec, through the protocol spec |
| The image state of a repository (built for the browser) | The Image column of Repositories | The unpaired shell shows "Pair a hub to see this." | `GET /api/repository-marks?images=1` gives the current profile image state and the creation time for a ready image |
| Agent outcomes (built for the browser) | Runs tab above the toolbar | The agent page requires a host | `GET /api/agents/:id/outcomes` gives the numbers for 7d, 30d or all time |
| The list of repositories of a runner, and "Add a repository" | Repositories | A source with no list: the repositories in the places of the summaries, plus the host list when a hub is paired. "Add a repository" is hidden | Built for the runner of this Mac: runner issue 12 adds the paths on the socket, and thread screens issue 12 shows the rows and the button |
| The mark image of a repository on a runner | The group headers, the top bar of the thread view | The two letters | The spec of the hub copy |
| How an app sends its version | The Version banner from a request that answers "update the app" | The app reads only the range of `GET /v1/info`, and sends no version | Runner issue 08, open question 3: a header `Protocol-Version`, through the protocol spec. The client sends the header once it is settled |
| The name of the link scheme | Links | A placeholder constant | The task of the final name (decision 0014, item 7) |

### 5.25 The app icon

The owner decided this setting on 2026-12-22, from a mock of three places and three texts.

- **The icons.** Three tiles, with the leaf paths of the brand files (`assets/icon.svg`, `web/icons/app-icon.svg`, `web/src/components/brand.tsx`): the dark leaf (`#171717`) on the green tile (`#c2de67`), the default; the green leaf on the dark tile; the white leaf (`#fafafa`) on the dark tile. The measured contrast of leaf to tile is 11.9:1, 11.9:1 and 17.2:1.
- **The row.** One "App icon" row in General, under "Show the app in". It holds three 18px tiles in the segmented control of Theme. Each tile has a name: "Dark on green", "Green on dark", "White on dark". Sketch puts "App Icon" in its General settings ([Sketch docs](https://www.sketch.com/docs/interface-and-settings/mac-app-settings/general/)).
- **The line under it.** The Mac app: "The Dock and Finder show it." The browser: "The browser tab shows it. A Home Screen app keeps the icon it had when you added it."
- **Where it lives.** The key `app-icon` in `localStorage` (no key for the default). The Mac app and the browser each keep their own. `public/theme.js` sets the favicon link before the first paint, so a saved choice never shows the default icon first. `manifest.webmanifest` and `apple-touch-icon.png` stay as they are.
- **The Mac app.** The window sends the choice through `setAppIcon` of the preload. The main process takes only one of the three names, sets `app.dock.setIcon` from a PNG of `desktop/assets/dock`, and keeps a copy in `app-icon.json` of its data folder. At each start it reads the copy and sets the Dock before the window shows. A new Dock tile, after Menu bar, gets the icon again. The main process also writes the choice to the user defaults of the app (the key `AppIcon`) and posts the distributed notification `<app id>.app-icon`. The Dock tile plug-in of `desktop/dock-tile` reads the key and draws the tile while tiller is closed. `desktop:package` builds it into `Contents/PlugIns` and sets `NSDockTilePlugIn` in the `Info.plist`. A packaged build also sets the custom icon of its `.app` with `NSWorkspace.setIcon`, as Get Info does, through `osascript`: at each pick, and at each start when the bundle has no `Icon\r` file (an update replaces the bundle). It always sets an explicit icon, the default too, because the Dock caches a custom icon and keeps it after a removal (Granola). The hidden check leaves the Dock alone, and the main process writes the copy only when the icon changes. The PNGs are 512px (the largest Dock tile, 256pt at 2x), on the grid of the macOS app icon template.
- **Alerts.** An alert keeps the default icon after the owner picks another one. A web push is a declarative push message with no icon field (`platform/notify/web-push.ts`). Safari 18.4 and later shows it with no service worker, with the icon of the site or of the Home Screen app. Another browser runs the push handler of `public/sw.js`, which always sets `icon: "/favicon.svg"`, the default tile: a service worker cannot read `localStorage`. A Mac alert of the shell (`desktop/main/alerts.ts`) sets no icon, so macOS shows the icon that it has for the app.

| Place | What happens | How it was checked | Source |
|---|---|---|---|
| Mac Dock, while tiller runs | The icon changes at once | Hidden Electron 45.7.0 check (no window, no Dock icon): `app.dock.setIcon` returned with no error for each icon. The Dock tile pixels were not read, because no check may capture the screen | Electron calls `setApplicationIconImage` ([browser_mac.mm](https://github.com/electron/electron/blob/v45.7.0/shell/browser/browser_mac.mm), [Electron dock docs](https://www.electronjs.org/docs/latest/api/dock)) |
| Mac Dock, after a quit | The Dock tile plug-in draws the chosen tile. Without it, the Dock goes back to the icon of the bundle, which the Dark, Clear and Tinted icon styles of macOS 26 restyle: in the Dark style the green tile turned dark | The owner saw the dark tile after a quit on macOS 26.6.2 with `AppleIconAppearanceTheme` set to `RegularDark`. A Swift check with no window read `applicationIconImage`: after the set its hash changed, and at the next two starts it was the bundle hash again | Apple: "Customizing an application's Dock tile when the application itself is not running requires that you write a plug-in" ([NSDockTilePlugIn](https://developer.apple.com/documentation/appkit/nsdocktileplugin)). Granola and the ChatGPT Mac app do the same ([Granola blog](https://www.granola.ai/blog/so-you-think-its-easy-to-change-an-app-icon), [OpenAI forum](https://community.openai.com/t/tint-compatible-macos-app-icon/1387598)) |
| Mac Dock, at the next start | tiller sets the saved icon again | Hidden Electron check, second run: the start read the saved choice and called `setIcon` with no error | As above |
| Finder, Launchpad and Spotlight | They show the custom icon of the `.app`. macOS 26 restyles the bundle icon in the Dark icon style (the green tile turned dark in Finder), but not a custom icon | The owner looked at Finder on macOS 26.6.2 in the Dark icon style: the bundle icon was the dark tile, and after `NSWorkspace.setIcon` with `dark-on-green.png` it was the green tile | [setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:)), [Granola blog](https://www.granola.ai/blog/so-you-think-its-easy-to-change-an-app-icon), [heise](https://heise.de/-11075561) |
| iPhone Home Screen web app | It keeps the icon it had when the owner added it | Not run on a device | WebKit bug 216197, closed as "moved" on 2022-02-13 to Apple's own tracker, because the fix is outside WebKit ([bug 216197](https://bugs.webkit.org/show_bug.cgi?id=216197)) |
| Browser tab | The page can change its icon at any time. Chromium loads the new icon at once | Headless Chromium: a saved choice fetched only the chosen icon at load, never the default. A click on a tile fetched the new icon at once. Safari and Firefox were not checked | The HTML spec does not require it: browsers "are not required to update icons when the list of icons changes, but are encouraged to do so" ([HTML spec](https://html.spec.whatwg.org/multipage/links.html#rel-icon)) |

Out of scope: a bundle icon in the new Icon Composer format with dark, clear and tinted versions. The custom icon covers each pick, and the format would cover only the default. The Dock shows the tile of the plug-in only for a tiller that the owner keeps in the Dock. Warp keeps its limit in its help docs, not in the setting ([Warp docs](https://docs.warp.dev/terminal/appearance/app-icons)).

Not verified: the pixels of the Dock tile; the icon that macOS shows in a Mac alert or a Safari push alert after a pick; a flash of the bundle icon at start, before tiller sets the saved icon; the icon of a web app installed from a desktop browser; the browser tab in Safari and Firefox.

### 5.26 A machine over SSH

The shell adds a Linux box, a home server or another Mac over SSH, installs the runner of its own version there, and starts it ([decision 0020](../../decisions/0020-runners-on-other-machines.md), [issue 19](issues/19-ssh-machine.md)). The app then keeps one connection to it, and the window uses the threads and the automations there ([no-server issue 22](../no-server/issues/22-the-mac-app-reads-an-added-machine.md)).

- **ssh.** The main process runs `/usr/bin/ssh` with the owner's own config, keys and agent. It adds `BatchMode=yes`, `StrictHostKeyChecking=yes`, no forwarding, `RemoteCommand=none`, no TTY and `ConnectTimeout=10`, then `--` and the host. A host that starts with `-` or holds a space or a control character is refused. Each script is fixed text that goes to `sh -s` on stdin, so no value of the window reaches a shell line. The app writes no SSH file and asks for no password.
- **Trust.** A host that is not in `known_hosts` stops at the connect step. An askpass program (`SSH_ASKPASS_REQUIRE=force`, `StrictHostKeyChecking=ask`) reads the fingerprint from the prompt of ssh and refuses, so the sheet shows it. "Trust and connect" opens a dialog of the system, "Trust the host key of <host>?", with the full fingerprint, the buttons Cancel and "Trust and connect", and Cancel as the default. Cancel stores nothing, and the sheet says that ssh did not store the key. "Trust and connect" in the dialog connects once more, and the askpass answers only when ssh shows the same fingerprint. Then ssh itself writes `known_hosts`. A passphrase or a password prompt always gets a refusal.
- **The steps.** Connect, check, download, start. The check reads `uname`, the libc, the download tool, the hash tool, the agents that the login shell finds (`claude`, `codex`) and whether logind ends the processes of a session at logout. Linux x86_64 and aarch64 with glibc get `tiller-runner-linux-x64` or `tiller-runner-linux-arm64`. A Mac on arm64 gets `tiller-runner-darwin-arm64`. Other hosts are refused at the check.
- **The install.** The download step gets `SHA256SUMS` and the asset of the app version from the release, with `curl --proto '=https'` or `wget` (with `--https-only` when that `wget` knows the flag). A failed download names the file and its HTTP status. The install call may take 15m, for a slow line. A download that does not match its line in `SHA256SUMS` is removed. The binary goes to `~/.tiller/runner/versions/<version>/tiller-runner` (mode `700`). The store stays in the data folder of runner spec 5.2, so each version shares it. After a start that answers `up`, the install removes each other folder under `versions/`, and keeps: the newest other one with a runner binary, by its time (the version before, so a step back needs no download), each one whose binary a process runs, each one that the start line names, and each one that an install may still write (a download or a download error changed in the last 60 minutes, or no binary and a change in that time). It prints a `pruned <version>` line for each folder it removes, before the start line. Each install writes in its folder, so the time of a folder is the time of its last install. A host with no `ps` keeps every folder. The remove touches nothing outside `versions/`, and no folder name that is no version (issue 23).
- **The start.** `tiller-runner start --json` (runner spec 5.19). The card keeps its line. A runner that the socket answers with no run file of a plain start gets the notice "A runner that this app did not start serves <host>. The app keeps it as it is." The app does not stop it. A runner of another version keeps serving (runner spec 5.19): the card shows its version, with the notice "<host> runs runner <version>, and this app is <version>. To run <version>, remove the runner from the host, then add the machine again." A runner of another binary outside `~/.tiller/runner/versions/` counts as a runner that this app did not start. The card shows no runner version for a runner that this app did not start, because the app does not know it. A Linux host where logind ends the runner at logout (`KillUserProcesses=yes`) gets a notice that names the fix: the host admin sets `KillUserProcesses=no` in a file whose name ends in `.conf` under `/etc/systemd/logind.conf.d/`, such as `90-keep-processes.conf`, and reloads systemd-logind. This changes every user on the host. A runner that started in a user scope (runner spec 5.19, the user scope) gets no notice: linger keeps it. A start with linger off gets this notice in place of the first: "<host> ends your processes at logout, and linger is off for your user, so the runner stops at logout. To keep it, run loginctl enable-linger on the host. At its next start, the runner moves to a user scope that lives past a logout. With no polkit on the host, the host admin runs sudo loginctl enable-linger <user>." The card fills in the user of the host when the host names one. Any other runner in the session scope gets the first notice. The card keeps the scope of the start that started the runner: a start that finds the runner running does not move it.
- **The connection.** The main process keeps one ssh to each added machine, from the start of the app and from each add and Reconnect. That ssh starts the runner there when none runs. A second call asks it to forward a local socket (mode 0600, in a folder of mode 0700) to the socket of the runner. The bridge serves the machine under `app://app/remote/<runner id>/`, with the same rules as `app://app/runner/`. A path of a runner that no card has answers 404. The page never gets a socket path. Each request carries the id of the runner in `Runner-Id`, and a runner with another id refuses it with 410, so nothing goes to a machine that took the address of an old one. The bridge answers 502 to a redirect of a runner, because the window would follow it to another runner.
- **In the window.** Each machine that has a runner id is one more source of the thread list, beside This Mac. Each row, the thread and the automations show its name: the host as the owner typed it, without the user. New thread opens on This Mac. With an added machine, its place chip picks the machine, and then the folders of that machine. Settings, Repositories shows the folders of each added machine in a group "Folders on <name>", and there the owner adds and trusts a folder by its path, or removes one (no-server issue 23). New thread offers only the trusted folders, and opens no trust dialog for an added machine. Only that machine itself approves a setup script. The terminal works. "Open in" and "Show in Finder" do not show, because the folder is on another machine. A machine that is off keeps its rows in the open window, the list says "<name> does not answer.", and Send is off for it: the app holds no message for it. This Mac and each other machine keep working. A machine that the hub also copies shows once, from its runner.
- **One card for each runner.** The first card in the list keeps the runner. An add, a Reconnect or a connection that finds the runner of another card, or the runner of this Mac, is refused, and the card or the add says which machine has it. So a host that has two names gets one card.
- **When the connection ends.** The app tries again after 1s, 2s, 5s, 10s, then each 30s. ssh ends a silent peer after 45s. A wake or an unlock of this Mac, and a request that fails, check the connection at once. A Reconnect, a Reinstall and a removal close it first, so two starts do not run at once. A host key, a sign-in, a missing runner, another runner, a runner that has a card or a version that does not match stops the tries until a Reconnect or a wake. Meanwhile each request answers 503 `runner_unreachable` at once, and this Mac keeps working. The quit and the removal end ssh with SIGKILL. The runner there and its runs go on.
- **The card.** After This Mac, with the host, the system, the CPU and the runner version, and a state: Runner up, Runner down, Runner removed, Connecting, Host key not known, Host key changed, No sign-in, Another runner, Same runner, Version does not match or Unreachable. The state follows the connection. While the connection is up, a row under the head shows the live runs, the load, the memory and the disk, from `GET /v1/machine` of its runner. The card of This Mac has the same row. The page reads it each 5s, and only while it shows. From 90% on, a number turns amber and says "busy" or "almost full". A number that the runner cannot read says "Unknown". A runner with no such route shows no row. A read that fails is tried once more, then the row goes until the next good read: after about 11s for a machine that hangs. On the card of This Mac, "Live runs" is the count of the threads under the row: each open turn of a thread that is not archived, also one that waits for you. No "Pause new runs" (section 5.24). The menu: Reconnect (one `start --json`), "Remove from this Mac…" (a stop, then the app forgets the host) and "Remove the runner from the host…" (a stop, then `~/.tiller/runner` goes; the store stays). The stop runs `stop --json` of each version on the host until one answers with more than `other-binary`. When none stops the runner, both keep the machine, leave the host as it is and show why. A runner that this app did not start (`managed: "other"`) stops both in the same way, so the remove never deletes the binaries of a runner that still serves. So while the host answers, the owner first stops such a runner with the tool that started it. A host that does not answer is still forgotten. Before the stop, both remove the service that the runner installed itself for an automation (runner spec 5.20), and a service that cannot be removed also keeps the machine. The card says what a reboot does to the automations, as of the last connect: "tiller runs there as a service. It starts again after <host> reboots." or "The automations on <host> stop at a reboot, until this app connects again." When a service would lose a variable of the runner, the card also names it. A changed key shows `ssh-keygen -R <host>`, and no sign-in shows `ssh-copy-id <host>`. The app changes neither.
- **The list.** `remote-machines.json` in the data folder of the shell holds the host as the owner typed it and the result of the last connect. No key and no secret. The browser build has none of this.

## 6. Decisions

The owner decided items 1 and 2 on 2026-12-20, for this build. The runner spec records them in its sections 5.7 and 6, item 2.

1. The runner is its own program, started at login as a launchd agent. Its binary lives outside the app bundle.
2. The app reaches the runner over a Unix socket of mode `0600`. The main process passes the requests of the window.

Items 3 to 12 are each a reversible pick of this draft under the product rule. The owner may change each one.

3. **The bridge is a path of the app origin with an origin check, not IPC and not a second scheme.** It keeps one client code and a base URL for each source (protocol section 5.11). The fetch stream works as it is. A second scheme is another origin, which needs `corsEnabled`, CORS headers and an answer to each preflight (section 5.3). The IPC bridge is the fallback. No product data. This is a security choice. The origin check, the `Sec-Fetch-Dest` check, the `sandbox` header and the navigation lock make it hold.
4. **The web UI loads from inside the app, not from the hub.** The app must work with no hub (decision 0007, item 7).
5. **The shell calls the install, the start, the stop, the remove and the update of runner issue 07, and owns only their screens.** Runner issue 07 already builds them in `runner/launchd/`, with the `launchctl` cases that it measured (status 5, status 113, the wait after `bootout`). Two builds of the same steps would drift. The install way is runner issue 07, open question 1. The three products found (Docker Desktop, Tailscale, Ollama) each install their service from the app. A coordinator decision of 2026-12-20, after runner issue 07 landed.
6. **The window does not open at login.** ChatGPT and Docker Desktop have it off by default. Ollama is the exception.
7. **Closing the window hides it, and the app stays.** The Mac default, and Claude desktop runs with no window. The owner's answer of 2026-12-20 adds the menu bar (section 7).
8. **⌘K, ⌘N, ⌘,, ⌘B and ⌘⌥A** as Codex, Slack and GitHub Desktop have them. ⌘⇧L and j/k have no product behind them.
9. **The link forms of Claude and Codex**: one path to open a thread, one for a new thread, one for Settings. A link only opens a place.
10. **An update downloads by itself and applies at restart.** Claude desktop, Ollama and Slack do this.
11. **The browser build keeps the host threads of today.** Until the hub copy exists, it reads `/api/threads` and hides the runner parts (section 5.4). A coordinator decision of 2026-12-20, so the browser app does not lose its list.
12. **The app opens on a new thread.** Kept from the app shape spec. Codex, ChatGPT and Claude desktop do this.

## 7. Settled questions

The owner answered all five questions on 2026-12-20. The source is the owner's answers of 2026-12-20. The spec is written with each answer in place.

1. **Where the runner settings live: a settings path on the runner.** The protocol spec adds the path, `GET` and `PATCH /v1/settings`. An older runner without a field reads "Needs a newer runner" for it (section 5.24). The phone can read a path through the hub. A file in the data folder would work only on the Mac and only from the shell. T3 Code keeps the same two settings in its settings contract (runner spec section 2). The default mode of a repository is not part of this answer: the app stores it and sends it with `thread.create` (section 5.14).
2. **Which events alert on the Mac by default: "needs you", plus a turn end while the app is in the background.** Codex offers the background choice for a turn end. It keeps approvals on their own switch. ChatGPT alerts when a reply ends in the background (section 2).
3. **The global shortcut: off, with a key picker in Settings.** Claude and ChatGPT both use Option+Space, so a default would clash. On macOS `globalShortcut.register` gives `true` for a key that another app holds (Electron 45.7.0), so Electron fails with no sign there. The picker turns down the keys of macOS and asks for two modifiers or more (section 5.14).
4. **The Workspace layout: a section sidebar of the five screens.** It is the default of the owner's mocks, and the open count stays in view (section 5.12).
5. **The menu bar icon: a setting "Show the app in", with Dock, Menu bar and Both.** The default is Dock. The menu bar item shows the needs-you count and the threads that need you, as the Dock menu does. ChatGPT offers this setting (section 2). Sections 5.14 and 5.17 hold it, and issue 16 builds it.

## 8. Waves

No time is given: no measured base exists for one.

| Issue | What it builds | Depends on |
|---|---|---|
| [01](issues/01-electron-shell.md) | The shell: main process, window, `app://app` load of the web build, navigation lock, the first preload calls, the theme copy, Chrome tools attach | None |
| [02](issues/02-runner-bridge.md) | The bridge: `app://app/runner/` to the socket, the origin and `Sec-Fetch-Dest` checks, the `sandbox` header, the stream with no buffer, the close on cancel | 01 |
| [03](issues/03-runner-states.md) | The runner states and the banners | 02, 04, 05 |
| [04](issues/04-shared-thread-list.md) | The shared core: the source list with the host-thread source, the joined list, the needs-you set from `ownerOf`, the band model, the search | The thread screens issue 04 |
| [05](issues/05-thin-sidebar.md) | The thin sidebar on the runner list, the browser build on the host list, the routes | 04, the thread screens issues 01 and 05 (the fake source) |
| [06](issues/06-full-list.md) | The full list: the grow in 280ms, the bands, the three parts, the count line, the keyboard mark | 05, the thread screens issues 04 and 05 |
| [07](issues/07-needs-you-filter.md) | The "Needs you" filter, the tail streams with their cap, the way from a row to its approval | 02, 05, 06, 12, the thread screens issues 04 and 05 |
| [08](issues/08-palette.md) | The palette and the search | 04, 05, the thread screens issue 05 |
| [09](issues/09-workspace.md) | The Workspace row, the quota, the section sidebar and the five screens | 05, 06 |
| [10](issues/10-settings.md) | The settings screens, with the runner group behind a port and a fake, and the rows of the runner state, its removal, its update and its log | 09, 11, 12, 15, the thread screens issue 02 |
| [11](issues/11-keys-and-menus.md) | The keyboard map, the app menu, the row menu with the snooze, the Archived view, the Dock menu | 02, 05, 06, 08, 12 |
| [12](issues/12-notifications.md) | The alerts and the Dock badge | 02, 04 |
| [13](issues/13-thread-links.md) | Links into a thread, with the scheme in one constant | 01, 12, 14 |
| [14](issues/14-local-package-and-update-row.md) | The dev command, the unsigned package, the "Restart to update" row | 01, 05, 12 |
| [15](issues/15-runner-install.md) | The bundled runner, and the calls of the main process to the install, start, stop, remove, update and watch of runner issue 07 | 03, 14, runner issue 07 |
| [16](issues/16-menu-bar-item.md) | The setting "Show the app in" and the menu bar item | 10, 11, 12 |

Five issues of the thread screens sit in these waves. Its issues 01 (the fake source) and 04 (the owner label) have no dependency, and run in wave 1 beside issue 01. Its issue 02 (the composer, with the fixed provider list of modes) has no dependency on this spec. It runs in wave 2, after its issue 01. Issue 10 of this spec, and the thread screens issue 06, need it. Its issue 05 adds the list paths to the fake source. It needs issue 04 of this spec, so it runs in wave 3. Its issue 06 (the new thread) runs in wave 4, beside issue 05 of this spec. It reads the settings of issue 10 through a port, with a fake until issue 10 lands.

| Wave | Issues |
|---|---|
| 1 | 01. The thread screens issues 01 and 04 run beside it |
| 2 | 02, 04. The thread screens issue 02 runs beside them |
| 3 | 12. The thread screens issue 05 runs beside it |
| 4 | 05. The thread screens issue 06 runs beside it |
| 5 | 03, 06, 08, 14 |
| 6 | 07, 09, 11, 13, 15 |
| 7 | 10 |
| 8 | 16 |

These parts wait:

| Part | It waits for |
|---|---|
| The socket server of the runner | Runner [issue 08](../runner/issues/08-socket-server.md) and the owner's answers to its open questions. Its two list paths also wait for the schema of a thread summary (its open question 2, `threadSummarySchema`). Until both land, done-when item 1 passes with the fake runner of issue 02 |
| The launch agent of the runner: its install, start, stop, remove and update | Runner [issue 07](../runner/issues/07-launch-agent.md) and the owner's answer to its open question 1. Issue 15 needs it on a real Mac. Until then, a runner runs by hand with `bun runner/main.ts` (runner issue 08, item 5) |
| The runner group of Settings, wired to the runner | The settings path of the runner, through the protocol spec (the owner's answers of 2026-12-20). Built: tools for threads spec 5.11 |
| The protocol rule of the "needs you" mark | Protocol issue 11 (section 5.18). Until then, `ownerOf` works it out in the shared core |
| The tail read | Protocol issue 07 (section 5.13). Until then, a read with no cursor |
| The seen path | Protocol issue 09 (section 5.16). Until then, a local seen mark |
| The host threads in the shell, and the browser build on `/v1/threads` | The sign-in spec and the spec of the hub copy |
| HTTP/2 on the hub, so the streams of section 5.10 leave a connection for other requests | The sign-in spec or the spec of the hub copy |
| The Mac alerts and "Open the app at login", if issue 12, 14 or 10 records that one fails from an unsigned build | The signature (the Apple Developer account of the owner, decision [0009](../../decisions/0009-the-phone-app.md)) |
| Part 2 of a band, and the gap cases of part 3 | The gap table (section 5.24) |
| The sign-in and the requests to the hub | The sign-in spec |
| The signature, the notarization, the feed of updates and the release job | The Apple Developer account of the owner, and a spec of the release |
| The name of the link scheme and the id of the app | The task of the final name |

## 9. Done when

1. The shell opens on a Mac with the runner and shows its threads, with no hub. Until the runner has its socket server and the schema of a thread summary (runner issue 08 and its open question 2), this passes with the fake runner of issue 02.
2. A test sends a request from a sandboxed frame in the window to `app://app/runner/v1/info`. It gets no 2xx (403 or a network error), and the fake runner logs no request.
3. A `POST` with a JSON body from the page to `app://app/runner/v1/threads/:thread/commands` gets a 2xx, with no CORS error.
4. A click on a markdown link to an HTML attachment under `app://app/runner/` opens nothing in the window.
5. A test stops the runner and starts it again. The window shows "Reconnecting…" after 5s and then the threads, and each stream goes on from its cursor, sent in the `Last-Event-ID` header.
6. The full list grows in 280ms. A recording at 60 frames per second shows each row in its place in each frame.
7. The band model gives the label of each state name of section 5.9. Part 3 shows each case of the owner label table of the thread screens spec (its section 5.8), and each row of its fallback table, as `ownerOf` gives it.
8. "Open" on an approval in the "Needs you" filter shows the card in the thread and sends no command. The answer in the thread takes the row out of the filter.
9. The browser build at `/` lists the host threads of today, with no runner banner.
10. With "Show the app in" at Menu bar, the app has no Dock icon, and the menu bar item shows the needs-you count.
11. Each row of section 5.23 is built, or shows its fallback.
12. `bun preflight` passes.

## 10. Out of scope

- Everything inside a thread: the turns, the composer, the cards, the right panel, the new thread flow, the trust step, the outcome of a restart: the spec of the thread screens.
- The owner label function, its table and the rule of "needs you": the spec of the thread screens.
- The phone home list and the phone thread screen: the spec of the thread screens holds their rules, as input to the later phone app spec (decision 0014, item 1). That spec owns the shell of the phone app. This spec only puts the shared state in the core.
- The sign-in, the pairing of a Mac and the requests to the hub: the sign-in spec.
- The signature, the notarization, the feed of updates and the release job of the app.
- The final name, the app id and the link scheme name: the task of the final name.
- A second window, and Windows or Linux builds.
- A change to the wire: the protocol spec.
- A change to the runner spec: section 5.14 names the one change it needs.
- The code of the install, the start, the stop, the remove and the update of the runner: runner issue 07. This spec owns their screens and preload calls (section 5.6).
