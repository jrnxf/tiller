# The sidebar setting "Child threads" and the finished fold

Status: built.

Spec: [the thread family](../spec.md), section 5.8.

## What

1. `SidebarRows` gets `children`: `needs` (default), `always` or `never`. The read gives the default for a kept choice that has no such part.
2. The List options popover gets the control "Child threads" under "Needs you", with "Needs you" (its tooltip says "When they need you"), "Always" and "Never". Its stable id is `sidebar-child-threads`.
3. One pure function gives the child rows of a parent, from the setting, the open parents, the needs-you set, the open thread and the fold of the finished ones. It takes the place of the `folded` set of the sidebar. The row order of the keys and the mark of a hidden row read it too.
4. The count on a parent row is a button only in "When they need you". In the other two it is plain text, with no hover state and no pointer.
5. In "Never" the parent row shows the most urgent mark of its children. In the other two it shows its own mark.
6. With 3 or more finished children in a list that shows each child, they fold behind the button "Show 4 finished" and "Hide finished", with a chevron. Its stable id is `sidebar-finished-children`. The open thread never folds.
7. The tree line ends at the last child row. The button has no elbow and no outline.
8. The tools for threads spec (section 5.7) and the thread sections spec (sections 4.10 and 4.11) describe the setting and the fold.

## Why

A parent with many children fills the list with rows that need nothing. The owner wants a row for a child only while that child needs them, and one click to see the rest.

## Files to touch

- `web/src/lib/sidebar-rows.ts`: the part `children`.
- `web/src/components/sidebar-filter.tsx`: the control.
- `chat/client/threads/child-rows.ts` (new): the function of the child rows.
- `web/src/components/thin-sidebar.tsx`: the rows, the keys and the marks read the function.
- `web/src/components/sidebar-row.tsx`: the count as text, the fold button, the end of the tree line.
- `web/src/index.css`: the button, when a class is not enough.
- `docs/specs/thread-tools/spec.md`, `docs/specs/thread-sections/spec.md`.

## Acceptance check

Run each on a local build with the fake source, in the thin sidebar and in the full list:

- "When they need you", closed parent, one child with an open approval: the parent row, and one child row. A click on the count shows each child.
- "Always": each child shows, and the count has no hover state.
- "Never": no child row, and the parent has the needs-you mark.
- Four finished children under an open parent show as "Show 4 finished". A click shows them, and the button says "Hide finished".
- The open thread is a finished child: its row shows while the others fold.
- The keys for the next and the previous thread visit only rows in view.
- The filter "Needs you" and the cards show a child that needs the owner under each setting.
- Take one screenshot of each setting in the dark and the light theme. No line is brighter where two meet, and nothing covers the project icon.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

In `chat/client/threads/child-rows.test.ts`, on the function of the child rows:

| Test | The bug it catches |
|---|---|
| "When they need you" with a closed parent gives only the child that needs the owner | A child that waits for an approval is out of sight under its parent |
| "Never" gives no child row, and the open child is reported as hidden under its parent | In "Never" the open thread has no mark in the list |
| Three finished children fold, and a child that needs the owner or is open stays | The fold hides the thread that the owner reads, or one that waits for them |
| Two finished children do not fold | A button takes the place of two rows and saves no room |

No browser test. Each rule is in the pure function. A browser test of it scores under 60.

## Dependencies

None.
