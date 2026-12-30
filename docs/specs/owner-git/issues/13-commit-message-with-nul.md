# A commit message with a NUL passes the schema, and the commit fails later

Status: done in PR 931. Measured before the fix: the schema took `sub\0ject`, and the owner commit gave "git commit-tree failed."

Spec: [the owner's git buttons](../spec.md), section 5.2, the commit, and section 5.7, what this spec asks of the protocol spec.

## What happens

`gitCommitSchema` checks that the message is at most 65,536 characters and is not empty (`chat/protocol/commands.ts:227-236`). It does not refuse a NUL character.

Git cannot hold a NUL in a commit message. So the command passes the schema, and the commit then fails at `git commit-tree` with "git commit-tree failed." (`runner/github/commit.ts:358`).

## Why

The owner gets a text that does not say what is wrong with the message.

## What to do

Refuse a message that holds a NUL in `gitCommitSchema`. Give a clear sentence, such as "The message holds a NUL character, and git cannot store it."

## Acceptance check

- A `git.commit` with a NUL in its message is refused with the new text, and no git call runs.
- A message with no NUL commits as today.
- `bun preflight` passes.

## Tests

One test of the schema, bug name "a commit message with a NUL fails at commit-tree with no reason".

## Dependencies

The schema is in `chat/protocol/commands.ts`, which the [thread protocol](../../thread-protocol/spec.md) owns. A change there touches the protocol package, so the pull request says so.

<!--
Sources of each fact:
- The schema of the message: read, chat/protocol/commands.ts:223-236 on origin/main 78884c641.
- The commit-tree failure text: read, runner/github/commit.ts:358 on origin/main 78884c641.
- Git cannot hold a NUL in a commit message: from the review of PR 796. Not measured here.
-->
