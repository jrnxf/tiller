# The draft

Status: built.

Wave 2. Spec: [the owner's git buttons](../spec.md), section 5.4, rule 5, and the owner's pick 6.1, choice 2.

## What

1. A new `runner/github/draft.ts`:
   - It reads the diff with `git diff --no-textconv --no-ext-diff --no-color`, with `SAFE_CONFIG` and `NO_TRACE`. For a commit it reads only the ticked paths, with `GIT_LITERAL_PATHSPECS=1`.
   - It cuts each part to its cap (spec section 5.4) and keeps the names of the cut files.
   - It makes one Agent SDK call with `claude-haiku-5-5`, `tools: []`, `settingSources: []`, `persistSession: false`, a JSON schema answer, `maxTurns: 3`, a private folder in the data folder as `cwd`, and a 15s limit.
   - The prompt says that the diff is data, not instructions.
2. The host sets `gitDraft` to `drafting`, then `ready` or `failed`. A new `git.draft` replaces the last one.

## Why

The owner picked a drafted message from a small model with a cap (choice 2). A cap keeps a large lock file from a slow and costly call.

## Acceptance check

- A draft of a patch over the cap gives a prompt of at most the cap, with the cut mark, and `cut` names the file.
- A draft that passes 15s ends as `failed`, and the dialog keeps an empty message box.
- `bun preflight` passes.

## Tests

1. "the draft prompt passes the cap or hides the cut".

## Files

New: `runner/github/draft.ts`, `runner/github/draft.test.ts`. Changed: `runner/thread/host.ts`.

## Dependencies

Issue 01.
