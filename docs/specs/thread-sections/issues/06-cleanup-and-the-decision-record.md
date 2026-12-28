# Cleanup and the decision record

Status: done, less the mover of local snoozes (item 1). It stays until each device of the owner has started once with this build.

Wave 4. Spec: [thread sections](../spec.md), sections 4.8 and 7. Needs: tasks 3, 4 and 5.

## What

1. Remove the mover of local snoozes, the `snoozes` part of the local marks, `snoozeEndedBy` and their tests. The seen mark stays.
2. Remove `dismiss` from the list store and each caller.
3. Write a decision record in `docs/decisions/`: the settle and the snooze live in the runner store as reader state, one pure rule gives the section, and what T3 has that tiller left out.
4. Update the desktop shell spec where it describes the sidebar, the snooze and "Dismiss", with a link to this spec.
5. Set the status line of each issue file of this build.

## Why

One path in the code. The owner is the only user, so the mover has done its work after one start of each device.

## Before the build

Check that each device of the owner started once with the build of task 3. If that cannot be checked, keep the mover and say so in the pull request.

## Acceptance check

- No code reads a snooze from local storage.
- A search of the repository for `dismiss(` in `chat/client/threads/` finds nothing.
- The decision record names this spec and the research.
- `bun preflight` passes.

## Tests

None. The task removes code and its tests.
