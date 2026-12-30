# The buttons and dialogs on the Mac

Status: built.

Wave 3. Spec: [the owner's git buttons](../spec.md), sections 5.1 to 5.5, and decisions 6.2.1 and 6.2.2. Thread screens: [the screens of a thread](../../thread-screens/spec.md), section 5.7.

## What

1. `chat/client/thread-panel.ts` gets three pure functions: the next step (spec section 5.1), the reason that the step is off (a turn runs, or a path has a filter), and the state of the ticked files.
2. A new `web/src/components/thread/git-dialogs.tsx` with the commit dialog and the pull request dialog. They use the Base UI parts of `web/src/components/ui/`: `Dialog`, `Checkbox`, `Textarea`, `Input` and `Skeleton`. The draft shows a skeleton in the shape of the message, never a "Loading..." text.
3. `web/src/components/thread/thread-panel.tsx` shows the next step in the end slot of the Changes head, or the reason line in its place.
4. `chat/client/thread-panel.ts` gets the stable ids `git-commit`, `git-push` and `pr-create`, as the type `GitStepId`. `web/src/lib/keys.ts` gets no row, because each row of its table binds a key.
5. `web/src/api/fake-source/thread.ts` answers the four commands and sets `gitDraft`.
6. The new step in the Changes head and the emptied file list show the result. No toast shows, because the receipt holds no commit id and no pull request number.

## Why

The owner commits from the panel with no terminal. The fixed lines say that hooks do not run and that the commit is not signed, so the owner knows what the button skips.

## Acceptance check

- With changed files the head shows "Commit". After the commit it shows "Push", then "Create PR", then "Open PR".
- During a turn the step is at half opacity, and the line names the step: "The agent is working. You can commit when the turn ends.", "The agent is working. You can push when the turn ends." or "The agent is working. You can create the pull request when the turn ends."
- A changed file with a filter shows "A changed file uses a git filter, so commit it from a terminal." in place of the step.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. A browser test on the fake source, scored 62: "an unticked file goes into the owner's commit". It unticks one file in the dialog, presses "Commit", and checks that `git.commit` holds only the ticked paths. The risk sits in the wiring from the checkbox to the command, which the pure function tests of the panel do not reach.

## Files

New: `web/src/components/thread/git-dialogs.tsx`, the browser test. Changed: `chat/client/thread-panel.ts`, `web/src/components/thread/thread-panel.tsx`, `web/src/api/fake-source/thread.ts`.

## Dependencies

Issues 02 to 04.
