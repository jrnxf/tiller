# Pass core.untrackedCache=keep on change reads

Status: closed, no change needed. Step 1 shows no write. Measured on main 28ed344b1, git 2.54.0, macOS: a change read with `core.untrackedCache` unset, `true` or `keep`, with and without an untracked cache already in the index, left `.git/index` with the same bytes and the same mtime each time. A `git status` run after each read as a control did rewrite the index, and with `true` it added the untracked cache. So the read writes no untracked cache, and `keep` adds nothing.

Spec: [the thread protocol](../spec.md), section 5.3, the changes of the place.

## What happens

Each git call of a change read runs through `git()` in `runner/thread/changes.ts:148-180`. It sets `GIT_OPTIONAL_LOCKS=0` and other keys, so git takes no optional lock of the index (`changes.ts:164-166`). The read lists the untracked files with `git ls-files --others --exclude-standard` (`changes.ts:1282`).

No call sets `core.untrackedCache`. When the owner's config turns that cache on, an untracked list can update the cache in the index. Whether `GIT_OPTIONAL_LOCKS=0` stops that write is not checked.

## Why

A change read must not write the index of the owner's checkout. A write there can race a git command that the owner runs at the same time.

## What to do

1. Check first: with `core.untrackedCache=true` in the config, run the read and see if the index file changes.
2. If the index can change, pass `core.untrackedCache=keep` in the config of each change read. With `keep`, git uses a cache that exists and does not add or remove one.
3. If the index does not change, close this issue and write the result in it.

## Acceptance check

- With `core.untrackedCache=true` in the owner config, a change read leaves the index file as it was (same bytes, same mtime).
- `bun preflight` passes.

## Tests

One runner test in `runner/thread/changes.test.ts`, bug name "a change read writes the untracked cache to the index", only if step 1 shows the write.

## Dependencies

None.

<!--
Sources of each fact:
- git() and its env: read, runner/thread/changes.ts:148-180 on origin/main 78884c641.
- The untracked list call: read, runner/thread/changes.ts:1282 on origin/main 78884c641.
- No core.untrackedCache in runner/: read, a search of runner/ on origin/main 78884c641.
- Whether GIT_OPTIONAL_LOCKS=0 stops the cache write: not checked.
-->
