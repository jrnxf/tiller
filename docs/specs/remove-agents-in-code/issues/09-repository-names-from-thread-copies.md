# Repository marks find their names in the thread copies

Status: open.

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 8.

## What

1. `platform/db/repository-marks.ts` reads the names of repositories from `runs` (the columns `repository`, `subject_repository`, `handoff_repository`) and from `workspaces`, in `repositoriesToCheck` and in `namesARepository`. Both read the place of each thread copy in their stead: the repository that the summary of a copy names (`thread_copies`, read through `platform/db/copy-reads.ts`), and the repository of each automation (`automations`).
2. Read the summary of a copy first, and write in the pull request which field holds the repository name and how many copies of a test database have one. If a copy holds only a folder and no repository name, stop and report: the runner must then send the name, and that is issue 10.
3. The two raw SQL parts (the loose scan over `runs` and `workspaces`) go. Write the new queries with Drizzle.
4. `platform/http/routes/repository-marks.ts` gives each repository that has a mark or that a copy names. The field of the run profile state leaves `GET /api/repository-marks` only in issue 13. Until then the route takes the profile states through the option of issue 06.

## Why

`runs` and `workspaces` go with the engine, and the sidebar still shows a mark for each repository of a thread. Today a repository that only runner threads use gets a mark only when an agent in code once ran on it.

## Files

`platform/db/repository-marks.ts`, the tests that call its queries (`rg -l "repositoriesToCheck|namesARepository" --glob '*.test.ts'`), `platform/http/routes/repository-marks.ts`, `platform/repo/marks.ts` (the caller of `repositoriesToCheck`), `scripts/cut-list/couplings.txt`.

## Acceptance check

- `rg -n "runs|workspaces" platform/db/repository-marks.ts` finds no table of the agents in code.
- On a throwaway service with a fake runner on the line: a thread in a folder of the repository `example/app` makes `GET /api/repository-marks` name `example/app`, with no run in the database.
- A repository with a mark that no thread names any longer still shows its mark.
- `bun preflight` passes.

## Tests

1. New: "a repository that only threads use never gets its icon". It writes one thread copy and no run, and asserts that `repositoriesToCheck` names the repository.

To delete: the tests of those files that write runs or workspaces to name a repository. Each one gets a copy in place of the run when it guards a rule of the marks (the daily check, the upload that wins), so no rule loses its test.

## Size

About 250 lines.

## Dependencies

- Issue 01.
- It can run at the same time as issues 03 to 08. Issue 10 changes `platform/repo/marks.ts` too: build 09 first.

## Rollback

It changes no table and no row. A service that goes back one version reads the names from `runs` again.
