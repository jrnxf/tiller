# 0022: Settings open in a dialog, and the agents in code go

Status: the owner made these three picks on 2026-12-26, in a review page with mocks, during the plan of automations (decision [0021](0021-automations.md)). Item 2 is built, apart from the drop of the tables ([issue 17](../specs/remove-agents-in-code/issues/17-drop-the-tables.md)). Each pick is a build of its own.

Amended on 2026-12-28. The parked receive path of item 3 goes with the hub (decision [0024](0024-tiller-needs-no-server.md)).

This record reverses two earlier picks:

- [The desktop shell spec](../specs/desktop-shell/spec.md), settled question 4 (2026-12-20): "The Workspace layout: a section sidebar of the five screens."
- The place of the agents in code in the product. Decision [0007](0007-the-runner-owns-its-threads.md) describes them as "the agents that run alone on the host".

## Question

The app has a second view, Workspace, with five screens: Agents, Machines, Usage, Repositories and Settings. Automations needed a place, and the owner asked whether that second view is right at all, and whether the agents in code are worth keeping.

## The data

| Fact | Number or source |
|---|---|
| Comparable products that were read (official docs only, 2026-12-25) | 9: Claude Desktop, ChatGPT and Codex, Cursor, T3 Code, Linear, Raycast, Zed, VS Code, Conductor |
| Machines, remote hosts or environments | In settings: 3. A place of their own: 0. A picker or a small window: 3 |
| The configuration of repositories or projects | In settings: 4. Projects as a place in the sidebar: 3 |
| Usage or limits | In settings: 3. A place of its own: 1. A ring or the status bar: 2 |
| Scheduled work or automations | A place of their own: 4. In settings: 1 |
| How settings open | Only 4 of 9 state it. VS Code: an overlay by default. Zed: a window of its own. Linear and Conductor: a page |
| Commits in the last 7 days, to the agents in code | 12 |
| Commits in the last 7 days, to threads, the runner, the hub and the desktop app | 323 |
| Code of the service that only the agents in code use, without tests | About 66,600 of 90,800 lines, by a survey of imports on 2026-12-26. About 18,100 more lines are shared and need a trim |
| Web code that only the agents in code use | About 25,600 lines, by the same survey |

Limits of this data: the survey read imports and did not run the code. The Cursor documentation redirected to another host. The owner knows whether an agent in code still does useful work on the host: the repository cannot show it.

## Decisions

| # | Decision | Options that lost | Why |
|---|---|---|---|
| 1 | **Settings open in a dialog over the app.** Machines, Repositories, Usage and the settings groups are sections of it. The Workspace view goes. The foot of the sidebar holds "Settings" and the quota bar, and a click on the bar opens the Usage section | A settings page with a section sidebar. Keep Workspace, with Automations as a sixth screen | The five screens are of two kinds: things that the owner sets up and then reads at a glance, and places where work shows. Workspace mixed both, so it read as a second app. The other products agree kind by kind. A dialog keeps the thread behind it, with its scroll position. The count of products for a dialog against a page is thin, so this pick rests on the first and the third reason |
| 2 | **The agents in code are removed now:** the engine and its screens | Keep the engine for now, with no screen. Keep it, with a screen | The work moved to threads on 2026-12-20. The owner picked the removal, knowing that two jobs exist only in the engine today: it runs while the Mac sleeps, and it starts work from an event |
| 3 | **The receive path for webhooks stays in the repository:** the relay Worker, the queue reader and the signature check | Remove it too, and build it again from git history | The event triggers of automations are a named next step and need this door (decision 0021, item 14) |

## What the removal must keep

Automations and threads use these parts of the service. The removal keeps them:

1. The job queue on graphile-worker, without the tasks of the agents in code.
2. The time zone and slot math (`platform/triggers/slots.ts`).
3. The push channel and web push.
4. The hub: the thread copy, the mailbox, sign-in and device access, the push of runner threads, and the files of threads.
5. The receive path of decision 3, parked.

## What the removal must solve first

The survey found couplings that a plain delete would break. The draft in [the removal spec](../specs/remove-agents-in-code/spec.md) lists them. The largest:

1. A production build in the browser has no source for the thread protocol, so the phone opens each thread on the run page of the agents in code. The removal of that page needs a thread page for runner threads on the phone first.
2. Helpers that the hub uses live in files of the agents in code (`platform/db/runs.ts`, `platform/http/routes/runs.ts`, `platform/http/routes/threads.ts`).
3. The service does not start without the registry and the executor (`platform/main.ts`, `platform/http/server.ts`).
4. The Usage section and the quota bar read `/api/usage`, which counts runs of the agents in code. After the removal, usage comes from the runner (`/v1/limits`).

## Consequences

- Automations is a row at the top of the sidebar, beside Needs you (decision 0021).
- The Automations page has no group for agents in code, and no Schedule page is left to fold into it.
- Until automations have an event trigger and a run place that is always on, tiller has no work that starts from an event or runs while the Mac sleeps. The owner accepted that.
- One step outside this repository: the webhook Worker that fans GitHub deliveries out must lose its subscriber for the agents, or each delivery shows as failed there. The subscriber comes back with the event triggers.
- A detail inside the dialog (one repository, one machine) needs a back control in the pane. A step that opens over the dialog is a layer on a layer, and each one needs care.

## What can reverse it

Decision 1: a section that outgrows a dialog, such as a table that needs the full width, is the sign to give that section a page. Decision 2 is a one-way door in practice: the code stays in git history, but the data of the host (runs, tickets, stores) goes with its tables.
