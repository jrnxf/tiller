# The Needs you count with profiles has no caller

Status: built in PR 999. Option 1: a waiting profile counts in Needs you, and leads its filter. Found in the repro of PR 835 (a deleted profile waits for approval).

Spec: [the desktop shell](../spec.md), section 5.10 (Needs you). The row "Needs you" shows the number of threads that need the owner.

## What happens

`useNeedsYouCount` (`web/src/api/queries.ts:337-341`) adds the run profiles that wait for approval to the count of threads that need the owner. No code calls it. So no count in the app includes a waiting profile.

The thread sidebar never lists a profile row, in any state. A waiting profile shows in three places, and none of them is in the sidebar: "Waits for you" on the Repositories screen, the line "The profile waits for approval" in a run transcript (`web/src/api/transcript.ts:78`, placed at `:586-592`), and the approve button on the repository profile page (`web/src/routes/repository-profile.tsx:100-114`). So an owner who looks only at the sidebar does not see that a profile waits for them.

## What to do

Pick one, and say which in the pull request:

1. Show a waiting profile in the Needs you count (and its filter), through `useNeedsYouCount` or the shared count of section 5.10. Then update section 5.10 to say that a waiting profile needs the owner.
2. Keep profiles out of Needs you. Then remove `useNeedsYouCount`, and say in section 5.10 that a waiting profile shows only on the Repositories screen.

The pull request names what comparable products do, or says that no data exists.

## Acceptance check

- Option 1: with one profile that waits for approval and no thread that needs the owner, the "Needs you" row shows 1, and its filter leads to the profile.
- Option 2: `useNeedsYouCount` is gone, `bun preflight` passes, and section 5.10 states the rule.

## Tests

- Option 1: one test, bug name "a profile that waits for approval is missing from the Needs you count".
- Option 2: no test. It removes dead code.

## Dependencies

None. PR 835 (merged) added the `removed` profile state to the same sidebar read.

<!--
Sources of each fact:
- A waiting profile shows in the run transcript and on the repository profile page: read, web/src/api/transcript.ts:78 and :586-592, and web/src/routes/repository-profile.tsx:100-114, on origin/main 16bfeec55.
- useNeedsYouCount adds data.profiles.length to the needs-you total: read, web/src/api/queries.ts:337-341 on origin/main 16bfeec55.
- No caller: read, `git grep useNeedsYouCount -- web chat desktop` on origin/main 16bfeec55 finds only its definition. The PR 835 writer reported the same.
- The thread sidebar never lists profile rows in any state, and it was so before PR 835: the PR 835 writer's report (method not given: unknown whether measured or read).
- The Repositories screen reads sidebar.profiles for "Waits for you": read, web/src/routes/repositories.tsx:236-244 and :119 on origin/main 16bfeec55.
- The "Needs you" row shows the number of threads that need the owner: read, docs/specs/desktop-shell/spec.md:338 on origin/main 16bfeec55.
- PR 835 adds the removed state to the sidebar API: measured by the PR 835 writer in the repro (`state":"removed"`). PR 835 merged as 866e14f15.
-->
