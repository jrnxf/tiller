# Spec: the settings dialog

Status: approved mock, picks made on 2026-12-26. In build.
Date: 2026-12-26.

Decision: [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md), item 1. Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Settings open in a dialog over the app. Machines, Repositories, Usage and the groups of the Settings screen become sections of it. The Workspace view goes. The foot of the sidebar holds "Settings" and the quota bar, and a click on the bar opens the Usage section.

The build is a success when all of these are true:

1. ⌘,, the menu item "Settings…", the palette, the sidebar foot and the phone bottom bar open one dialog over the page that shows. Closing it leaves that page as it was, with its scroll position.
2. The dialog has a section list in three groups and one pane. A detail (one machine, one repository) opens in the pane with a back crumb.
3. The open section is in the address, so Back walks out of a detail and then closes the dialog, and a link opens a section.
4. Nothing in the app shows the Workspace view: no section sidebar, no Workspace row, no Workspace button on the phone.
5. Each section and the dialog have a stable logical id in code.

## 2. Facts

| Fact | Where |
|---|---|
| The Workspace view swaps the thread list for a section sidebar with five screens: Agents, Machines, Usage, Repositories, Settings | `web/src/components/workspace/section-sidebar.tsx`, `web/src/components/shell.tsx` |
| The five paths are `workspacePaths`. `workspaceOf` maps a path to its screen. The shell keeps the last screen in local storage (`tiller:workspace-last`) | `web/src/components/nav.ts`, `shell.tsx` |
| The foot of the thread sidebar has a "Workspace" row with the quota bar (`QuotaMeta`) | `web/src/components/thin-sidebar.tsx`, `web/src/components/workspace/parts.tsx` |
| The phone home list has a bottom bar with "Workspace" and compose | `web/src/components/phone-home.tsx` |
| The Settings screen has the groups General, This Mac, Hub, Providers, Notifications, Approvals, Shortcut, Devices, New threads, Repositories (marks) and This device | `web/src/routes/settings.tsx` |
| The key row `settings` (⌘,) and the menu command `settings` open `/settings` | `web/src/lib/keys.ts`, `shell.tsx`, `desktop/main/menus.ts` |
| The Go menu of the shell lists the five Workspace paths (`GO_SCREENS`) | `desktop/main/menus.ts` |
| The deep link `tiller://settings` opens `/settings` | `desktop/main/thread-links.ts` |
| Machines has no detail page today: the host metrics show inline in its card | `web/src/routes/machines.tsx`, `web/src/routes/machine.tsx` |
| A repository has a settings page (`/repositories/$owner/$name/settings`) and a run profile page (`/repositories/$owner/$name`) | `web/src/routes/repository-settings.tsx`, `web/src/routes/repository-profile.tsx` |
| Each screen draws `PageHeader` and `WorkspaceColumn` | `web/src/components/page.tsx`, `web/src/components/workspace/parts.tsx` |
| The app has a wide dialog: the window less 16px a side, 200ms, a zoom from 98% | `DialogWideContent` in `web/src/components/ui/dialog.tsx` |
| T3 Code sizes its settings modal to the window less 24px a side, 40px from 1024px wide, up to 1280 by 960, radius 16px, full screen on a phone | `apps/web/src/components/AppRouteModal.tsx` of `pingdotgg/t3code`, read on 2026-12-26 |
| Another lane changes the "Try now" button of Machines | [runner issue 52](../runner/issues/52-try-now-is-a-ghost-button.md) |
| The Automations section waits on the automations API | [automations issue 19](../automations/issues/19-settings-section.md) |

## 3. The owner's picks

The owner approved a full mock of the dialog on 2026-12-26. The picks:

| # | Idea | Pick |
|---|---|---|
| 1 | The section list | Grouped under three small headings: App, Where work runs, Account |
| 2 | The settings of This Mac and the hub | Inside the This Mac detail of Machines |
| 3 | The back control of a detail | A crumb in the pane header: ‹ Machines / This Mac |
| 4 | A step inside the dialog (pair a machine, add over SSH, add a repository) | It opens in the pane. Only a confirm opens over the dialog |
| 5 | The size | The window less 24px a side, 40px from 1024px wide, up to 1280 by 960, as T3 Code. The content column stays 760px wide |
| 6 | The phone | Full screen: a list of sections, then each one pushed |
| 7 | The address | The open section is a search parameter: `?settings=machines/this-mac` |

## 4. The sections

| Group | Section | Id | Content | From today |
|---|---|---|---|---|
| App | General | `general` | Look (theme, chat width, app icon), App (show in, open at login), New threads (where a new thread runs, model, effort, agent) | The groups General and New threads |
| App | Notifications | `notifications` | The alerts of this Mac and the push settings | The group Notifications |
| App | Approvals | `approvals` | Ask before a push or a pull request | The group Approvals |
| App | Shortcut | `shortcut` | The global shortcut | The group Shortcut (shell only) |
| Where work runs | Machines | `machines` | The machine cards. Details: `this-mac`, `host`, a remote machine by its id | The screen Machines, and the groups This Mac and Hub |
| Where work runs | Repositories | `repositories` | The table and the repository marks. Detail: a repository by `owner/name` | The screen Repositories, its settings page, and the group Repositories |
| Where work runs | Providers | `providers` | One row for each agent on this Mac: version, sign-in, default model, or its problem and the fix | The group Providers |
| Where work runs | Automations | `automations` | Empty in this build. Automations issue 19 fills it | New |
| Account | Usage | `usage` | The plan windows of each provider | The screen Usage |
| Account | Devices | `devices` | The paired devices, and Sign out in the browser | The groups Devices and This device |

A section that has no content in a build (Shortcut in the browser, Devices with no hub) does not show in the list.

The full id of a section is `settings/<id>`, and of a detail `settings/<id>/<detail>`. The dialog id is `settings`, the id of its key row in `keys.ts`.

## 5. Behavior

### 5.1 The address

- `?settings=<section>` opens the dialog at a section. `?settings=<section>/<detail>` opens a detail. The parameter rides on the page that shows, so the page stays under the dialog.
- `?settings=all` is the section list. A phone shows it. A wide window shows General for it.
- A change of section replaces the history entry. Opening a detail pushes one. Back from a detail goes to its section. Back from a section closes the dialog. Close and Esc remove the parameter.
- An unknown section or detail opens General.
- The old paths send the owner to the dialog over the new thread page, with their query: `/settings` to `general`, `/machines` to `machines`, `/usage` to `usage`, `/repositories` to `repositories`, `/repositories/$owner/$name/settings` to `repositories/$owner/$name`. The run profile page (`/repositories/$owner/$name`) stays a page, and the repository detail links to it.

### 5.2 Opening

- ⌘, and "Settings…" open the last section of this window, or General. The palette rows open their section.
- The Settings row of the sidebar foot opens the last section. The quota bar beside it opens Usage.
- On the phone, the bottom bar has "Settings" with the quota in it. "Settings" opens the section list, the quota opens Usage.

### 5.3 The dialog

- Desktop: the window less 24px a side, 40px from 1024px wide, at most 1280 by 960, radius 16px, the motion of `DialogWideContent`. The section list is 200px wide. The pane has a 52px header with the title, the actions of the section and Close. The content column is at most 760px wide.
- A detail header holds the crumb: the parent as a back button, a slash, the mark or icon, and the name.
- Phone (below 768px): full screen. The section list first. A section and a detail push over it, each with a back button that names the screen under it, and Close on the right.
- A step (pair a machine, add over SSH, add a repository) opens in the pane as a detail, with the crumb. A confirm (remove, leave) opens over the dialog as an alert dialog.

### 5.4 The Workspace view goes

- The section sidebar, the Workspace row and its last screen, `workspacePaths`, `workspaceOf` and the key `tiller:workspace-last` go.
- The Agents screen and the agent pages stay pages, with the thread sidebar, until the removal of the agents in code (decision 0022, item 2). The palette reaches them.
- The Go menu of the shell lists Agents only. Its Settings item is the "Settings…" item.

## 6. Waves

| Wave | Issues | Why this order |
|---|---|---|
| 1 | [01, the dialog and the settings groups](issues/01-dialog-and-settings-sections.md) | The frame, the address and the ids. It moves only the Settings screen, so the Workspace screens keep working |
| 2 | [02, Machines, Repositories and Usage](issues/02-machines-repositories-usage.md) | The three screens and their details move into the frame |
| 3 | [03, steps in the pane](issues/03-steps-in-the-pane.md) and [04, the sidebar foot and the end of Workspace](issues/04-sidebar-foot-and-workspace-removal.md) | Both need 02. They touch different files |

## 7. Out of scope

- The content of the Automations section: automations issue 19.
- The removal of the Agents screen and of the usage of the agents in code: decision 0022, item 2.
- The "Try now" button of Machines: runner issue 52. Issue 02 moves the card as it is.

## 8. Done when

1. Each criterion of section 1 holds, on the desktop shell and in the browser, at 1280 and 390 wide, light and dark.
2. `bun preflight` passes, and `bun run test:desktop` passes after issue 04.
3. No route, test or doc names the Workspace view, outside history and decision records.
