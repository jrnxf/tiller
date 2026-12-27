# Repository marks find their names in the thread copies

Status: built in PR 1129. Changed from the plan: see "What changed from the plan".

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
- On a throwaway service with a fake runner on the line: a thread whose place carries the repository name `example/app` makes `GET /api/repository-marks` name `example/app`, with no run in the database. A thread whose place has only a folder adds no row and no error. The first form of this check asked for any thread in a folder of the repository. That needs the name from the runner, which issue 10 adds.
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

## What changed from the plan

1. The name is in `summary.place.repository` of a copy. A thread from the repository list of the runner has it. A thread in a folder from "Choose a folder" has none, and neither has the next thread in that folder: 1 of 3 copies of a test database had a name. The build goes on with the names that are there, and issue 10 makes the runner fill the rest. The web app finds an image only by that same field, so a thread with no name showed letters before this issue too.
2. An automation names a repository in two places, its place and the filter of its event trigger. Both count. A gone copy and a deleted automation do not.
3. A text of a runner that is not an `owner/name` names nothing, because the name goes into the path of a GitHub read.
4. `platform/http/routes/repository-marks.ts` and `platform/repo/marks.ts` did not change: they take each name from the queries. The option of issue 06 for the profile states is not built yet, so the route reads the states as before.
5. The reads scan the copies, with no new index. On 5,000 copies with no name, `namesARepository` took 3ms. On 10,000 copies with 40 names, the list took 10ms.
6. A repository that only an agent in code used keeps its mark, and its daily check stops. The list then shows its name in lowercase, the key of its mark.
