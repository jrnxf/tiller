# The docs of `uncounted` say "a new text file", which is no longer true

Status: done in the PR of branch `docs/uncounted-meaning`. The four texts now say "a file whose lines the runner did not count, new or not". The two longer texts give an example list of causes, read in `runner/thread/changes.ts` on main 28ed344b1: size (of the file or its old copy), the byte budget, a file or folder the runner cannot read, a name that is not UTF-8, the cap of 1000 names, and a committed change that the work tree diff does not show. Only a file past the budget is counted by a later read on its own.

Spec: [the thread protocol](../spec.md), section 5.3, "The changes of the place".

## What happens

Four texts say that an `uncounted` row is a new text file over 8MB or past the byte budget:

- the doc comment of `uncounted` in `chat/protocol/session.ts:479-482`,
- the doc comment of `uncounted` in `chat/client/thread-panel.ts:327`,
- the `uncounted` row of the field table in section 5.3 of this spec (`docs/specs/thread-protocol/spec.md:165`),
- the Changes part of section 5.7 of the thread screens spec (`docs/specs/thread-screens/spec.md:293`): "not counted" for a new file that the runner did not count.

After PR 826, a modified file at mode 000 and a row in a folder that the runner cannot search also get `uncounted`. Neither is always new. After PR 850, a row also gets `uncounted` when the runner cannot pass its name to git, because the name is not UTF-8 (`runner/thread/changes.ts:827-829` and `:1108-1110`). A row also gets `uncounted` past a cap of 1000 names (`:1116-1132`). The label on screen ("not counted") is still true, so the owner sees no wrong text.

## What to do

Change all four texts to this meaning: "A file whose lines the runner did not count. For example, it is too large, it is past the byte budget, the runner cannot read it, or the runner cannot pass its name to git." Change no code.

`chat/protocol/` was on the stop list of build 3. The change needs the owner's grant, or it goes into the next small docs pull request. Thread protocol issue 22 changes the reader that sets `uncounted`, so the two can land in one pull request.

## Acceptance check

- No text in the repository says that an `uncounted` row is always new.
- `bun preflight` passes.

## Tests

No test. Only comments and the spec change.

## Dependencies

PR 850 (merged) added the `unreadable` field after `uncommitted` in the same three files. It also edited the Changes text of `docs/specs/thread-screens/spec.md:293`. It kept the text of `uncounted` in all four places. PR 826 (merged) added the new causes of `uncounted`. Open PR 860 changes other sections of the same two specs: section 5.18 of the thread protocol spec, and sections 5.3 and 5.8 of the thread screens spec. It does not change the lines of this issue. The one that lands second rebases on the other.

<!--
Sources of each fact:
- session.ts says "A new text file that the runner did not count: over 8MB, or past the byte budget of one read": read, chat/protocol/session.ts:479-482 on origin/main 16bfeec55.
- thread-panel.ts says "A new file that the runner did not count: no line counts.": read, chat/client/thread-panel.ts:327 on origin/main 16bfeec55.
- The spec table says "true for a new text file that the runner did not count": read, docs/specs/thread-protocol/spec.md:165 on origin/main 16bfeec55.
- The thread screens spec says ""not counted" for a new file that the runner did not count": read, docs/specs/thread-screens/spec.md:293 on origin/main 1758113c5.
- A modified file at mode 000 and a row in a closed folder reach the mark: read by the PR 826 re-check, and by the PR 826 writer for the blocked folder and the unreadable file. On origin/main 195be5f48: unreadable() at runner/thread/changes.ts:1153-1192 and uncountUnsearchable() at :1194-1228 (read).
- A name that is not UTF-8 and a row past the cap of 1000 names get `uncounted`: read, runner/thread/changes.ts:827-829, :1108-1110 and :1116-1132 on origin/main 195be5f48.
- PR 850 kept the text of `uncounted` and put `unreadable` after `uncommitted`: read, chat/protocol/session.ts:479-494 and chat/client/thread-panel.ts:327-335 on origin/main 195be5f48. PR 860 is open and changes sections 5.18, 5.3 and 5.8 of the two specs: read, its diff at head 921f95cbe.
- The label "not counted" is still true: read, web/src/components/thread/thread-panel.tsx:625-627 on origin/main 195be5f48.
- The new wording: the re-check's proposed fix.
- The owner agreed to a follow-up issue: read, the base ruling on the PR 826 fix round 1 report.
-->
