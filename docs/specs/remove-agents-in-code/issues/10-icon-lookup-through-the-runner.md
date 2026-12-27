# The runner reads the icon of a repository

Status: built in PR 1133. Changed from the plan: see "What changed from the plan".

Wave 2. Spec: [remove the agents in code](../spec.md), section 5, task 6, and section 2.5, the last row.

## What

1. The mark lookup (`platform/repo/marks.ts`) reads the file tree of a repository with the GitHub App today. It is the one caller of the App that the removal keeps. After this issue it reads no GitHub.
2. The runner finds the icon file in the folder of a thread, with the ranking that `marks.ts` has today (`markNames` and the folder order). It reads the working tree with `git ls-files`, so it sees only files that git tracks, and it never follows a link out of the folder.
3. The runner sends the icon to the hub once for each repository, and again when the content hash of the file changes. Use the file path of the hub (`PUT` of a hub file, hub copy spec 5.10) or a new line frame: read both first and pick the one that needs no new credential rule. The size limit, the type check and the sandbox CSP of an SVG stay as `marks.ts` and the image route have them today.
4. The hub stores it through `storeLookedUpMark`. An upload of the owner still wins, and a repository with an upload is never read.
5. A runner that is older than this issue sends no icon. The hub then keeps the mark that it has, and a new repository shows the letter mark.
6. `createMarkLookup` no longer takes a GitHub client, and `platform/main.ts` starts it with no check for the App. The daily check through the App goes.
7. The protocol gets the new frame or field with a version rule: an older hub ignores it.
8. The runner fills an empty `place.repository` from the `origin` remote of the folder (`originOf` of `runner/github/git.ts`). It does so at `thread.create`, and for the threads that it already holds, so that their copies get the name too. A name that the client sent stays. A folder with no `origin` on GitHub gets no name.

## Why

The owner picked that the service drops the GitHub App with the agents in code (spec section 2.5). The runner already has the files of each repository, with the owner's sign-in, so the icon needs no App. This also gives an icon to a private repository that the App cannot read.

Item 8: the hub and the web app find an icon only by `place.repository`, and not each thread has it. `create` in `runner/thread/host.ts` keeps the place that the client sent, and `folderItem` in `chat/client/new-thread.ts` sends no name. Measured for issue 09 with a real runner core, a real hub and two clones with the origin `example/app`:

| Thread | `summary.place.repository` of its copy |
|---|---|
| In a clone from the repository list of the runner | `example/app` |
| In a clone from "Choose a folder" | none |
| The next thread in that same folder | none |

## Files

`platform/repo/marks.ts`, `platform/repo/marks.test.ts`, `platform/db/repository-marks.ts`, `platform/main.ts`, a new file in `runner/` for the lookup and its send, the place where the runner learns the folder of a thread, `chat/protocol/` for the frame or field, `platform/hub/` for the receive, `docs/specs/hub-copy/spec.md` or `docs/specs/thread-protocol/spec.md` for the new frame, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `rg -n "github" platform/repo/marks.ts` finds nothing.
- A real run: a throwaway service and a throwaway runner in temp folders, and a thread in a clone that holds `web/public/favicon.svg`. `GET /api/repositories/<owner>/<name>/mark` then gives that file, with the sandbox CSP.
- An SVG with a script shows as an image only: the test of the image route of today passes.
- A file over the size limit and a link that points out of the folder are not sent.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a repository shows no icon after the GitHub App is gone": the runner side picks `favicon.svg` before `logo.svg` in a temp git folder, and the hub side stores what the runner sent.
2. "an icon file that links to a file outside the repository leaves the Mac": the lookup refuses a symlink that leaves the folder.
3. "an older runner removes the icon of each repository": a hub with a mark keeps it when the runner sends none.
4. "a thread in a folder from the dialog never gets its icon": a `thread.create` with only a folder, in a clone with a GitHub `origin`, gives a summary with the repository name, and so does a thread that the runner held before with no name.

To delete: the tests of `marks.test.ts` that fake the GitHub tree read. The ranking keeps its test, moved to the runner.

## Size

About 700 lines.

## Dependencies

- Issue 09.
- It can run at the same time as issues 03 to 08. It changes `runner/` and `chat/protocol/`: read the open pull requests of other builds for a change of the line first.

## Rollback

It changes no table. A service that goes back one version reads GitHub again, while the App keys are set.

## What changed from the plan

1. Three line frames, not the file path of the hub: `PUT /v1/runner/files/:sha256` refuses a file that no entry names, so an icon would need a new rule for the runner credential. The runner offers a hash, the hub asks for the bytes, and the runner sends them ([thread protocol](../../thread-protocol/spec.md) 5.29).
2. `createMarkLookup` belongs to the line server, not to `platform/main.ts`: it needs the open lines, and it has no timer to start or stop.
3. `repositoriesToCheck`, `touchLookedUpMark` and `markLookupFailed` are gone with the daily check. The columns `checked_at` and `failed_at` stay, so a rollback of one version works.
4. A repository that only an automation names, with no thread yet, shows its letters until its first run makes a thread.
5. The name of a thread that the runner already held goes in the `place` of its row in the runner store. The log does not change, and no migration is needed.
6. The test of issue 09 that asserted `repositoriesToCheck` asserts the list of the marks now. The test of twenty unreachable repositories is gone with the sweep that it guarded.
