# The Repositories count shows 0 while a repository waits

Status: built in PR 1007. Reproduced on main 28ed344b1: with one repository that only a waiting profile names, and one that only an image names, the Workspace row said 6 and the screen listed 8 (6 thread groups of the dev source). Now both read `useRepositoryRows`, which needs no Podman: the marks read also names each repository with an approved run profile, and only the Repositories screen reads the images. Found in the repro of PR 835.

Known gaps:

- A repository that only a profile names shows in lowercase (`acme/api` for `Acme/API`). The host stores profile keys in lowercase, so it has no other spelling to give.

Spec: [the desktop shell](../spec.md), section 5.12. The Workspace group shows "Repositories a count" at the right of the row.

## What happens

In the repro, the sidebar row said "Repositories 0" while the Repositories screen listed a repository with "Waits for you".

## A likely cause (read, not measured)

The count and the screen build their rows from different lists:

- The count (`RepositoriesMeta`, `web/src/components/workspace/section-sidebar.tsx:96-107`) passes the thread groups and the repository marks to `repositoryRows`.
- The screen (`RepositoriesScreen`, `web/src/routes/repositories.tsx:258-266`) passes the thread groups, the marks, the repositories with an image, and the repositories whose profile waits.

So a repository that only an image or a waiting profile names gets a row on the screen and no count in the sidebar.

## What to do

1. Reproduce it on main first: one repository with a waiting profile, no thread and no mark.
2. If the cause above holds, make the count and the screen use one list. One shared function that both call keeps them equal.

## Acceptance check

- With one repository that only a waiting profile names, the sidebar row says "Repositories 1", and the screen shows one row.
- With one repository that only an image names, the same holds.

## Tests

One test, bug name "the Repositories count leaves out a repository that only a waiting profile or an image names".

## Dependencies

None.

<!--
Sources of each fact:
- "Repositories 0" while a repository waits: seen by the PR 835 writer in the repro, on PR head 7435efc1. The writer did not compare it with main.
- "Repositories a count" in the Workspace group: read, docs/specs/desktop-shell/spec.md:369 (section 5.12) on origin/main 16bfeec55.
- The count passes groups and marks only: read, web/src/components/workspace/section-sidebar.tsx:96-107 on origin/main 16bfeec55.
- The screen passes groups, marks, image keys and profile waits: read, web/src/routes/repositories.tsx:258-266 on origin/main 16bfeec55.
- PR 835 does not change section-sidebar.tsx or repositories.tsx: read, the file list of its merge commit 866e14f15.
- That this cause explains the repro: not measured.
-->
