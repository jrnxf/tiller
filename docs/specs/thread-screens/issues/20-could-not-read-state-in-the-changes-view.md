# A "could not read" state in the changes view

Status: built in PR 1017. Step 5 is a yes (owner pick, 2026-12-26): `changesError` carries the cause next to `"reading"` too, so a failed first read names it in place of "Retrying". The line is 11px, not the 12.5px of the mock, so it stays one 28px row in the panel and two tight lines of 28px at 195px. Fix round 1: a failed read doubles the safety wait up to 60s (at most one frame a minute for a repo that git refuses), the heading is "Can’t read changes." so it keeps one line at 195px, and the cause names no path outside the folder. Fix round 2: no part of a path outside the folder shows ("a file outside the folder"), the runner reads at most 2,048 characters of git's line, a failed read that a file event asked for sends no frame unless its reason changes, a tap or Enter opens the full cause in a popover, and one live region above the remounting parts says the cause. Fix round 3: a bare outside path keeps git's words after it (a ": " right after the path stops it), a path glued to a word or after a quote with no close hides whole, the live region gets its text two frames after it mounts, focus moves to the Changes section when a good read removes the cause that held it, and a read that a stir adds to a failed read does not double the wait again (the first wait stays 10s). Fix round 4: the cause hides exact known prefixes in place of a word scanner that guessed where a path starts and ends (three rounds of word rules each broke real git lines): the folder reads relative, the home folder reads `~`, the runner's user name as its own path part reads `…`, and every other character of git's line stays. The live region gets its text from a 50ms timer, so a hidden window gets it too. Fix round 6: plain text swaps of the exact folder and home spellings only, with no user-name step and no pattern built from a name or a path (a user name with `-` ended the runner). A name in a path outside the home folder shows as git printed it, and a cause that cannot be built falls back to git's plain line. Fix round 7: merged with PR 1035, which built the old-list line first with a `readFailed` mark on the list. `changesError` stays the one signal (next to a list it means the list may be old, and it carries the cause and the retry time), so `readFailed` is gone and the panel shows one old-list line. Step 5 is [issue 35](35-name-the-cause-of-a-failed-first-read.md), built here. Found in the security re-check of PR 826 (fix round 1).

Spec: [the screens of a thread](../spec.md), section 5.7, the Changes part of the thread panel. The field is in [the thread protocol](../../thread-protocol/spec.md), section 5.3, "The changes of the place".

## What happens

When a read of the changes throws after a successful read, the runner keeps the last list and sends no sign of the error (`readOnce`, `runner/thread/changes.ts:1505-1512`). The owner then sees an old list as if it were current.

An agent could cause this on purpose before PR 826. PR 826 (merged) closes that path: it counts a path that is not a regular file or a link as blocked (`unreadable`, `runner/thread/changes.ts:1153-1192`), so the read no longer throws for a FIFO. Any other error in a read still leaves the old list on screen with no sign.

A first read that fails keeps `"reading"`. After 15s the panel shows "Couldn’t read changes yet. Retrying…" (`PendingChanges`, `web/src/components/thread/thread-panel.tsx:690-705`). A refusal that will not clear still shows "Retrying", and the text does not say why. PR 859 (merged) adds a refusal that does not clear: a filter driver name that is not UTF-8 keeps the panel at "Retrying" (read, not measured).

## Why

The changes view is how the owner sees what a push will send. A list that goes stale with no mark can hide a change from the owner before a push.

## What to do

1. Add a form of the `changes` field for a failed read after a successful one, in the protocol spec, section 5.3, and in `chat/protocol/session.ts`. It keeps the last lists and adds an error mark, so the panel can show both.
2. In `readOnce` (`runner/thread/changes.ts:1498`), send that form when a read throws. Keep the timeout backoff as it is.
3. In the thread panel, show a short line above the list, such as "Could not read the changes. The list may be old." Keep the rows in place, with no layout shift. The next successful read clears it.
4. Say in the pull request what comparable products show when a git read fails, or say that no data exists.
5. Decide with the owner whether the `"reading"` form gets an error too, so that the panel can name the cause of a failed first read in place of "Retrying". The panel gets only `changes === "reading"` today (`web/src/components/thread/thread-panel.tsx:725` and `:767`), so it has no cause to name. This is a `chat/protocol` change. If the panel names a cause, its text must be true. The text of the PR 859 refusal says "A filter driver name in the git config of this folder is not UTF-8." (`runner/thread/changes.ts:251-252`). The global, system and included config fire it too, so "of this folder" is not exact (read, not measured).

`chat/protocol/` was on the stop list of build 3. A change there needs the owner's grant.

## Acceptance check

- A read that throws after a successful read shows the "could not read" line, and the old rows stay.
- The next successful read removes the line.
- A failed first read keeps `"reading"`, as the spec says today, unless step 5 decides otherwise. A yes in step 5 is built in this pull request or gets a new issue. If it is built here, a failed first read names its cause in place of "Retrying".
- The pull request records the decision of step 5.

## Tests

One runner test, bug name "a read that throws keeps the old list with no sign of the error". It makes a read throw after a good read, and checks that the sent frame carries the error mark.

## Dependencies

PR 826 (merged) added the lstat check in `unreadable()` and the commit diff of the branch view in the same reader. Thread protocol issue 22 changes the same file. PR 850 (merged) changed the same file. It also changed `PlaceFile` in `chat/protocol/session.ts`, the field table of section 5.3 and the `Changes` list of `thread-panel.tsx`, but not `readOnce`. PR 859 (merged) changed `noFilters` in the same file. Open PR 860 changes other sections of the two specs: section 5.18 of the thread protocol spec, and sections 5.3 and 5.8 of the thread screens spec. Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- readOnce keeps the last list with no sign of the error: read, runner/thread/changes.ts:1505-1512 on origin/main 195be5f48 ("Keep the last list, or "reading" until the first successful read."). The re-check cited :1307-1313 on PR 826 head 2b6675bb.
- An agent could cause this on purpose before PR 826: measured by the PR 826 re-check.
- The panel gets only changes === "reading" for a first read: read, web/src/components/thread/thread-panel.tsx:725 (the type) and :767 (the prop) on origin/main 195be5f48.
- On main too: the PR 826 re-check said so before PR 826. After PR 826, the catch block still returns with no sign: read, runner/thread/changes.ts:1505-1512 on origin/main 195be5f48.
- PR 826 counts a non-regular file (not a link) as blocked: read, runner/thread/changes.ts:1153-1159 (doc comment of unreadable) on origin/main 195be5f48, and measured by the round 3 writer (mutation: lstat removed gives 1 fail).
- The changes field forms ("reading", object, left out) and "A failed first read keeps reading": read, docs/specs/thread-protocol/spec.md:141-149 on origin/main 195be5f48.
- chat/protocol on the stop list: read, the coordinator's note on the re-check verdict.
- A failed first read shows "Couldn’t read changes yet. Retrying…" after 15s: read, web/src/components/thread/thread-panel.tsx:690-705 on origin/main 195be5f48.
- PR 859 refuses a filter driver name that is not UTF-8 with a GitError on each read, so no read succeeds while that name is in the config: read, runner/thread/changes.ts:314 and the catch of readOnce at :1505-1512 on origin/main 195be5f48. Not measured.
- The PR 859 text says "the git config of this folder", and noFilters reads `git config --get-regexp` with no scope option, so every scope and include counts: read, runner/thread/changes.ts:251-252 and :287-298 on origin/main 195be5f48. Not measured.
-->
