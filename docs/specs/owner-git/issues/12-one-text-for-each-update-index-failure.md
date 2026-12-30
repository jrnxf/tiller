# The owner commit gives one text for every update-index failure

Status: done in PR 939. Measured before the fix (git 2.54.0, macOS): a path beyond a linked folder and a path in a submodule both gave the folder text. The stderr of each cause: a folder prints `is a directory - add files inside instead`, a link `is beyond a symbolic link`, a submodule `appears as both a file and as a directory`, an unreadable file `open("<path>"): Permission denied`. A ticked submodule itself commits.

Spec: [the owner's git buttons](../spec.md), section 5.2, the commit.

## What happens

The owner commit stages the ticked paths with `git update-index` in a temporary index. When that call fails, the commit always says "A ticked path is a folder, or git cannot read it. Tick the files in a folder." (`runner/github/commit.ts:330-334`).

The call can fail for other causes too, such as a path under a linked folder, or a submodule path. The text names only two of the causes.

## Why

The owner reads a cause that may not be true, and cannot tell what to change.

## What to do

1. Read the stderr of the failed `update-index` call. Match it to the known causes: a folder, a path that git cannot read, a path beyond a link, a submodule path.
2. Give each one its own text, which names the path and what to do.
3. Keep the current text for a cause that does not match.

## Acceptance check

- A ticked path beyond a linked folder gets a text that names the link.
- A ticked submodule path gets a text that names the submodule.
- A ticked folder still gets the folder text.
- `bun preflight` passes.

## Tests

One runner test in `runner/github/commit.test.ts`, bug name "a ticked path beyond a linked folder says it is a folder".

## Dependencies

None.

<!--
Sources of each fact:
- The one text for a failed update-index: read, runner/github/commit.ts:318-334 on origin/main 78884c641.
- The other causes (a linked folder, a submodule path): from the review of PR 796. Not measured here.
-->
