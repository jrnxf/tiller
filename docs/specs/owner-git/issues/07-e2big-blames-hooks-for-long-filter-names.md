# The E2BIG refusal blames hooks when filter names cause it

Status: done. Fixed in the PR of branch `fix/e2big-filter-names`. Measured before the fix on macOS (ARG_MAX 1 MiB, git 2.54.0): 300 filter drivers of 1000-byte names and no hook gave the `hook.*` text.

Spec: [the owner's git buttons](../spec.md), section 1, point 3: an owner commit runs no hook and no clean filter. The same keys turn off hooks and filters in the reads of the changes view ([the thread protocol](../../thread-protocol/spec.md), section 5.3).

## What happens

A git call that reads the work tree turns off hooks and filter drivers with `GIT_CONFIG_KEY_<n>` keys in its environment. An exec fails with `E2BIG` when the environment is too large. Both git runners then throw `TOO_MANY_HOOKS` (`runner/thread/changes.ts:211-214` and `runner/github/git.ts:290-293`). Its text tells the owner to remove `hook.*` keys (`runner/github/git.ts:106-107`).

The hook keys have a cap. `hookNames` stops at 2 MiB of keys (`runner/github/git.ts:95` and `:127`). The filter keys have none. `noFilters` adds four keys for each filter driver name, with no cap on the count or the length of the names (`runner/thread/changes.ts:328-338`). An owner commit adds the same keys (`runner/github/commit.ts:276` and `:301`).

So a git config with many or long filter driver names can make the exec fail. The owner then reads that hooks are the cause, and removes the wrong keys. The hook keys and the filter keys can also pass the limit together, while the hook keys stay under their cap.

## Why

A refusal must name the real cause, or the owner cannot fix it.

## What to do

1. Count the bytes of the filter keys, as `hookNames` counts the hook keys.
2. Use one limit for both sets of keys together.
3. When the limit fails, name the set that is larger: `hook.*` keys or `filter.*` keys. Give the filter case its own text.
4. Keep the `E2BIG` catch as a last guard. Its text then names both sets of keys.

## Acceptance check

- A config with filter driver names over the limit and no hooks gives a refusal that names the `filter.*` keys.
- A config with hook names over the limit gives the refusal of today.
- `bun preflight` passes.

## Tests

One runner test, bug name "an E2BIG from long filter driver names blames hooks". It sets filter driver names whose keys pass the limit, and checks the text of the refusal.

## Dependencies

Thread protocol issue 22 changes the same file (`runner/thread/changes.ts`). PR 859 (merged) added a refusal to `noFilters` in the same file (`:314`). PR 850 (merged) changed only the `input` type of `git` and `gitOnce` in `runner/github/git.ts`, but not their `E2BIG` catch. It also added a third diff in `readDiff` that catches an `E2BIG` and keeps the rows with no counts (`runner/thread/changes.ts:1122-1132`). The one of this issue and thread protocol issue 22 that lands second rebases on the other.

<!--
Sources of each fact:
- The E2BIG catch throws TOO_MANY_HOOKS in both git runners: read, runner/thread/changes.ts:211-214 and runner/github/git.ts:290-293 on origin/main 195be5f48.
- The text of TOO_MANY_HOOKS names hook.* keys: read, runner/github/git.ts:106-107 on origin/main 16bfeec55.
- The hook keys stop at 2 MiB: read, HOOK_ENV_LIMIT_BYTES at runner/github/git.ts:95 and the count at :127 on origin/main 16bfeec55.
- noFilters adds four keys per driver name with no cap: read, runner/thread/changes.ts:328-338 (FILTER_OFF at :249 has four keys) on origin/main 195be5f48.
- An owner commit passes the same keys: read, runner/github/commit.ts:276 and :301 on origin/main 195be5f48.
- That long filter names cause E2BIG with the hooks text: the review of PR 826 (read). Not measured.
- Section 1, point 3 of the owner git spec: read, docs/specs/owner-git/spec.md:16 on origin/main 16bfeec55.
-->
