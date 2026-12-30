# A valid name that starts with a quote shows "name not readable"

Status: built in PR 930. The label is "quoted name", shorter than the plan, so it fits a 195px row. A tap, a hover or Enter opens the long text in a popover. In a row with no room for the words (a container query on the name box), the mark is a 24px quote pill, never a cut word. At that width, the "new" and "deleted" marks of the row are 24px plus and minus pills too, so the name keeps its 40px floor while the row has room for the floor and the pills. In a row with wide counts or "folder not readable", the name gives way under 40px. No mark paints over them while the name box holds the marks: 30px plain, 42px with the dot, 60px with a "new" or "deleted" pill, 72px with both. Every row that the runner makes has that room in a 195px panel. The name is the only part of the box that shrinks, so it needs no floor class of its own.

Spec: [the screens of a thread](../spec.md), section 5.7, the Changes part of the thread panel. The mark is in [the thread protocol](../../thread-protocol/spec.md), section 5.3, the `unreadable` row.

## What happens

The runner sends a name as git quotes it, with the `unreadable` mark, when the name is not valid UTF-8, starts with `"` or holds a control byte (`wirePath`, `runner/thread/changes.ts:535`). The protocol spec sets this rule on purpose (`docs/specs/thread-protocol/spec.md:167`).

The panel shows the mark as "name not readable" (`web/src/components/thread/thread-panel.tsx:615-619`). A name such as `"lead.txt` is valid UTF-8, and the runner reads it. Its row still says "name not readable". The commit takes the row by its quoted path.

## Why

The label tells the owner something false about a file that the runner reads.

## What to do

1. Keep the mark and its rule.
2. Change only the label, in the panel and in section 5.7 of this spec (`docs/specs/thread-screens/spec.md:293`), to a text that is true for each case, such as "name shown as git quotes it".
3. Say in the pull request what comparable products show for a quoted name, or say that no data exists.

## Acceptance check

- The row of `"lead.txt` shows the new label.
- The row of a name that is not UTF-8 shows the same label.
- `bun preflight` passes.

## Tests

No new test. The change is a label.

## Dependencies

Thread screens issue 21 changes the same `FileRow` row of `web/src/components/thread/thread-panel.tsx`, and issue 22 adds a mark to it. Open PR 860 changes other sections of this spec (5.3 and 5.8). Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- The rule of the mark: read, wirePath at runner/thread/changes.ts:535 and docs/specs/thread-protocol/spec.md:167 on origin/main 195be5f48.
- The label "name not readable": read, web/src/components/thread/thread-panel.tsx:615-619 on origin/main 195be5f48.
- "lead.txt gets unreadable: true in the read, and its commit by the quoted path succeeds: measured, git 2.54.0 on a Mac, on origin/main e20a5f505. wirePath and runner/github/commit.ts are the same on 195be5f48 (read).
- The spec text of the mark: read, docs/specs/thread-screens/spec.md:293 on origin/main 195be5f48.
- PR 860 changes sections 5.3 and 5.8 of this spec: read, its diff at head 921f95cbe.
-->
