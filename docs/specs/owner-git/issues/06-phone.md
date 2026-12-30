# The phone

Status: built. Hub copy issue 07 (PR 786) removed the block. The check through a real hub was not run, because it creates a real pull request on GitHub.

Wave 4. Spec: [the owner's git buttons](../spec.md), section 5.6, and the owner's pick 6.1, choice 4. Thread screens: section 5.12.

## What

1. The phone sheet of the thread panel shows the next step and the dialogs of issue 05.
2. The dialog footer stacks below 640px.
3. The four commands go to `POST /v1/threads/:thread/commands` of the hub. The hub copy spec section 5.8 gives the route, the mailbox and the receipt.
4. `gitDraft` and the new fields of `PlaceChanges` reach the phone in the `state` frame of the line. No new hub code reads them.

## Why

The owner picked the phone in the same release as the Mac (choice 4). Claude Code on the web, Conductor cloud workspaces and Cursor create pull requests from the web or the phone.

## Acceptance check

- The phone commits two of three files, pushes and creates a pull request through a real hub, with the Mac line open.
- A `git.commit` that waited in the mailbox while `HEAD` moved gets `head_moved`.
- `bun preflight` passes.

## Tests

None new. Issue 02 tests the `head` refusal, and hub copy issue 07 tests the mailbox.

## Files

Changed: `web/src/components/thread/git-dialogs.tsx`, and the phone sheet of the thread panel if it needs a change.

## Dependencies

Issue 05. Hub copy issue 07 (the mailbox through the line), which builds `POST /v1/threads/:thread/commands`.
