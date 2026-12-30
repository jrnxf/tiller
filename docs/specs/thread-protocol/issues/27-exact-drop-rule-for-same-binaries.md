# A -diff file under some attributes may keep a time-only row

Status: closed with no code change: no row stays. Measured on main 28ed344b1 (git 2.54.0, macOS). Found in the review of PR 794.

The measure. Each case: commit a `-diff` file `f.x`, delete it and check it out again (so the work tree holds the converted bytes), touch it 1.1s later, then compare the read with `git status --porcelain`:

| Setting | The work tree bytes | `git status` | The read |
| --- | --- | --- | --- |
| `core.autocrlf true` | `61 0d 0a 62 0d 0a` | Clean | No row |
| `eol=crlf` | `61 0d 0a 62 0d 0a` | Clean | No row |
| `ident` | `$Id: 8b25302e… $` | Clean | No row |
| `working-tree-encoding=UTF-16LE` | `61 00 0a 00 62 00 0a 00` | Clean | No row |
| No setting (control) | `61 0a 62 0a` | Clean | No row |

Issue 26 measures the `text=auto` case with a CR in the committed copy: no row either.

Spec: [the thread protocol](../spec.md), section 5.3, the changes of the place.

## What happens

`dropSameBinaries` drops a binary row only when two hashes match the old blob. These are the hash with conversions and the raw hash with `--no-filters` (`runner/thread/changes.ts:674`, `:773`, `:780`). The raw hash is there for a `text=auto` file whose index copy holds a CR (`changes.ts:656-659`).

The raw hash runs for every file whose converted hash matched. So a `-diff` file under `core.autocrlf`, `eol=crlf`, `ident` or `working-tree-encoding` may fail the raw hash when only its time changed. Its row may then stay. This is from a read of the code, not a run.

## Why

The owner sees a row for a file with no change.

## What to do

1. Measure first: build a `-diff` file under each of the four settings, touch it, and read the changes.
2. If rows stay, narrow the raw hash to the case it is for: the attribute is `text=auto` and the index copy holds a CR. Every other file drops on the converted hash alone.
3. If no row stays, close this issue with the result.

## Acceptance check

- A touched `-diff` file under each of the four settings shows no row.
- The `text=auto` case with a CR in the index copy still keeps its row when the bytes differ.
- `bun preflight` passes.

## Tests

One runner test in `runner/thread/changes.test.ts`, bug name "a touched -diff file under eol=crlf keeps a time-only row", only if step 1 shows the row.

## Dependencies

[Issue 26](26-crlf-copy-of-a-binary-keeps-a-row.md): the same function. Fix both in one change.

<!--
Sources of each fact:
- The two hashes and why the raw one exists: read, runner/thread/changes.ts:651-785 on origin/main 78884c641.
- The four settings that may keep a row: from the review of PR 794. Not measured.
-->
