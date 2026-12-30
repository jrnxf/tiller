# The ahead count is wrong after a runner push until the next fetch

Status: done. Fixed in the PR of branch `fix/ahead-after-push`. Measured before the fix: two commits pushed by `pr.open`, then a read gave `ahead: 2`, with no fetch.

The first option is not safe: a hook-off `update-ref` still fires `reference-transaction`, and a config hook that an agent adds between the list call and the real call runs (a review won that race 40 of 40 times, see `hooksOff` in `runner/github/git.ts`). A fetch of the one branch writes a ref too. So the runner writes no ref. It keeps the pushed commit of each branch in memory (`pushedHead`), with the remote ref at the time of the push. The read counts from the pushed commit while the remote ref has not moved. The limit: a runner restart forgets the push, and the count is wrong again until the next fetch.

Spec: [the owner's git buttons](../spec.md), section 5.3, the push and the pull request.

## What happens

The runner pushes a branch by URL from a temporary bare copy (`push`, `runner/github/git.ts:458`, called at `:629`). After the push it sets only the upstream config of the branch (`setUpstream`, `git.ts:644-665`). It writes no `refs/remotes/origin/<branch>`, because a ref write fires the `reference-transaction` hook (`git.ts:649-652`).

The changes read counts the commits ahead from `refs/remotes/origin/<branch>` when that ref exists, else from the merge base (`runner/thread/changes.ts:461-476`, `:1289`). So until the next fetch, the count after a push is wrong:

- With no remote ref yet, it counts each commit since the base, not 0.
- With an old remote ref, it counts from that old commit.

## Why

The owner pushed, and the git step still says commits wait for a push. The next step can then offer Push again when Create PR is the right step.

## What to do

First option: after a push that worked, write `refs/remotes/origin/<branch>` to the pushed commit with `git update-ref`. Turn every hook off for that call, as the other calls of `git.ts` do.

Keep the rule that no hook of the owner runs. If a hook-off `update-ref` cannot be made safe, say so in the issue. Then look for another way, such as a fetch of the one branch.

## Acceptance check

- Right after a runner push, the ahead count is 0, with no fetch.
- No hook of the checkout runs during the push or the ref write.
- `bun preflight` passes.

## Tests

One runner test, bug name "the ahead count after a runner push counts every commit since the base".

## Dependencies

None.

<!--
Sources of each fact:
- push and setUpstream: read, runner/github/git.ts:458-480 and :629-665 on origin/main 78884c641.
- Why no ref is written: read, runner/github/git.ts:649-652 on origin/main 78884c641.
- The ahead count reads the remote ref or the merge base: read, runner/thread/changes.ts:461-476 and :1287-1290 on origin/main 78884c641.
-->
