# The sidebar foot, and the end of the Workspace view

Status: in build.

Wave 3. Spec: [the settings dialog](../spec.md), sections 5.2 and 5.4.

## What

1. The foot of the sidebar: a "Settings" row that opens the last section, and the quota bar beside it that opens Usage.
2. The phone bottom bar: "Settings" with the quota in it, in place of "Workspace".
3. The section sidebar, the Workspace row, `workspacePaths`, `workspaceOf` and the key `tiller:workspace-last` go.
4. The Go menu of the shell lists Agents only.
5. Docs: the desktop shell spec notes that this spec replaces its section on the Workspace layout.

## Why

The Workspace view is the second app that decision 0022 removes.

## Acceptance check

- No screen shows the Workspace view. The Agents screen opens from the palette with the thread sidebar.
- A click on the quota bar opens Usage.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None new. The shell browser test that walks the Workspace screens walks the dialog sections.

## Dependencies

Issue 02.
