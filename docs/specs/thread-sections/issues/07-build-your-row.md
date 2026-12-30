# Build your row

Status: done.

Spec: [thread sections](../spec.md), sections 4.10 and 4.11. Needs: task 1.

## What

1. The panel of the filter button: the project, the groups, the form of the threads that need the owner, three presets, and a place for each field.
2. The rows of one or two lines, the marks, and the small and the full form of each field.
3. The cards of "Needs you" as a choice.
4. The children closed by default, the pins, and the strip over the foot bar.
5. The hover card gets the latest activity and the changes.

## Why

One fixed row is too full for one user and too empty for another. The computer of a thread says nothing to a user with one machine.

## Files

- `chat/client/threads/list-rows.ts`, `chat/client/threads/row-marks.ts`.
- `web/src/lib/sidebar-rows.ts`, `web/src/components/sidebar-row.tsx`, `row-fields.tsx`, `sidebar-filter.tsx`, `thin-sidebar.tsx`.

## Acceptance check

- Each grouping and each preset shows each open thread once, in light and in dark.
- With "Cards", a thread that waits is a card and not also a row.
- The wide list, the "Needs you" filter and the drag of the projects work in each choice.
- `bun preflight` and `bun run test:desktop` pass.

## Later

The narrow sidebar with icons only. It changes the layout of the shell, so it is a task of its own.
