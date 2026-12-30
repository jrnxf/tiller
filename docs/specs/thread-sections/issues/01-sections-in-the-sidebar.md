# Sections in the sidebar

Status: done.

Wave 1. Spec: [thread sections](../spec.md), sections 4.3, 4.5, 4.10 and 4.11. Needs: nothing.

## What

1. Add `sectionOf` in `chat/protocol/sections.ts`: the pure rule of spec 4.3, with the rule for a parent and its children, and the order of spec 4.5. It takes the snooze as an input value. Settled enters the rule in task 2, with its field.
2. In this task the snooze input comes from the local marks of today (`chat/client/threads/marks.ts`). Task 3 changes its source.
3. The sidebar makes the sections from the threads of the snapshot (`chat/client/threads/sections.ts`), after its project filter. So a section counts only the threads that it shows.
4. The sidebar shows the sections as the default: the Active rows with no header, then Working and Snoozed, at the bottom of the list when it has free space. Each section is a header item of the virtual list. A fold is kept on the device.
5. Give the search row the look of T3, and add the filter button with its menu, as in spec 4.10. The menu filters by project and holds the choice "Sections" or "Repository", kept on the device. The repository view holds the Active and Working threads in its groups, and shows Snoozed as a section under them.
6. Each row has three lines, and a snoozed row has one, as in spec 4.11. The mark is the icon file of the repository (`RepoMark`), and the runner also reads a PNG or ICO icon.
7. Take in the uncommitted work of mock B on this branch (the title and icon tokens, `hasNews`). Check the lines of the look that the research marks "Not checked" against mock B, and change only what differs.
8. The set and the count of "Needs you" do not change in this task. "Needs you" and "Automations" move from the rows over the list to icon buttons in the foot bar, as in the spec.
9. Give each section a stable id: `section-working`, `section-snoozed`.

## Why

It is the smallest change that the owner can use: a thread that works leaves the active list and returns to its top. It needs no change in the runner, so it ships alone.

## Before the build

Done: the owner chose the row, the search row, the filter and the foot bar on a mock.

## Files

- `chat/protocol/sections.ts` (new), `chat/client/threads/sections.ts` (new), `chat/client/threads/groups.ts`.
- `web/src/components/thin-sidebar.tsx`, `sidebar-filter.tsx` (new), `pull-request-icon.tsx` (new), `window-bar.tsx`, `web/src/index.css`.
- `runner/repositories/icon.ts`, `chat/protocol/icons.ts`.

## Acceptance check

- A thread whose turn runs is under "Working". When the turn ends, the thread is the first row of the active list.
- A thread with a live background task and no turn is under "Working".
- A thread that asks a question is in the active list, also while its process runs.
- A parent whose child asks a question is in the active list.
- A snoozed thread is under "Snoozed", with its wake time.
- The fold of a section survives a reload.
- "Next thread" walks the rows in the order on screen.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

One table test of `sectionOf`. Each row of the table is one of these bugs:

- "A thread that asks me a question hides under Working."
- "A thread still runs a background task, and it sits in my active list as if it were done."
- "A child thread asks me a question, and its parent hides it under Working."
- "A thread returns from Working to the middle of the list, not to the top."

No browser test.
