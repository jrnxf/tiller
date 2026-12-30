# Machines, Repositories and Usage in the dialog

Status: in review.

Wave 2. Spec: [the settings dialog](../spec.md), sections 3, 4 and 5.1.

## What

1. The sections Machines, Repositories and Usage show the screens of today in the pane, under its header. A screen draws its header and its column through the pane, so the screen files change little.
2. The details: This Mac (its card, then the groups This Mac and Hub of today, pick 2), Host (its card and metrics), a remote machine (its card and actions), and a repository (its settings page of today, and a link to its run profile page).
3. A machine card and a repository row open their detail.
4. The old paths `/machines`, `/usage`, `/repositories` and `/repositories/$owner/$name/settings` send the owner to the dialog (section 5.1).

## Why

These three are the screens of the Workspace view that move into the dialog.

## Acceptance check

- Each section and detail shows what its screen showed, light and dark, at 1280 and 390 wide.
- The crumb of a detail goes back to its section.
- `bun preflight` passes.

## Tests

None new. The browser tests that open the old paths move to the dialog.

## Dependencies

Issue 01. Rebase on runner issue 52 if it lands first: it changes the "Try now" button in `web/src/routes/machines.tsx`. Do not redo it.
