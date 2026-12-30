# The dialog and the settings groups

Status: in review.

Wave 1. Spec: [the settings dialog](../spec.md), sections 3, 4, 5.1 to 5.3.

## What

1. A settings dialog component: the frame of pick 5, the grouped section list of pick 1, the pane header with the crumb of pick 3, and the phone layout of pick 6.
2. The search parameter `settings` on the shell route (section 5.1), and a small module that parses it, builds it and opens, moves and closes the dialog.
3. The section table with the stable ids of section 4, in `web/src/components/nav.ts` beside the other screen ids. The dialog id is `settings`, as its key row.
4. The sections General, Notifications, Approvals, Shortcut, Providers, Devices, and an empty Automations section with a clean slot for automations issue 19. They show the groups of today's Settings screen, regrouped as section 4 says.
5. ⌘,, the menu command `settings` and the palette open the dialog at the last section. `/settings` and `tiller://settings` open it over the new thread page.
6. Until issue 02, Machines, Repositories and Usage in the list open their Workspace screens, and the groups This Mac and Hub show in General. The Settings row of the Workspace section sidebar opens the dialog.

## Why

The frame, the address and the ids are what every other issue builds on. Moving only the Settings screen keeps each pull request small and shippable.

## Acceptance check

- ⌘, opens the dialog over a thread. Esc closes it, and the thread keeps its scroll position.
- Back closes the dialog. Reload keeps it open at its section.
- At 390 wide, the dialog is full screen, with the section list first.
- `bun preflight` passes.

## Tests

1. "a settings link with a detail opens the wrong pane, or Back leaves the page" (a unit test of the parse and build of the parameter).

## Dependencies

None.
