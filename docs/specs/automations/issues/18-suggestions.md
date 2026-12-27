# The suggestions

Status: built (#1112). Changed from the plan:

- The file has twelve suggestions: item 5 of [the event triggers issue 12](../../event-triggers/issues/12-docs-and-version-bump.md) added "Review each new pull request", and "Tell me when main goes red" starts on the event `check.failed`. It is a reminder now, because no agent has to work to tell the owner about an event.
- The grid at rest shows three suggestions and "Customize a blank one", as the approved mock does. That wins over the "shows the four" of item 2.
- The prompt of the file reaches the automation word for word. Before, a model wrote it again from the sentence, and the rules of the worktree suggestion would be gone. Spec section 5.16 has the rules for a changed sentence.
- The sentence of a suggestion with no change shows its preview at once, with no model call.
- The preview has "Show all" for a prompt of more than three lines.
- An event suggestion with no known repository asks for one and makes nothing.
- `thread.list` gives the folder of each thread. Without it, a run could not see which worktree has a thread.
- With an agent that reads no sentence, a suggestion opens the form with each field filled in.
- Test 2 is in three parts. `runner/worktrees/place.test.ts` had the refusal `worktree_gone` already. `runner/tools/read.test.ts` checks that a run sees the folder of a thread. The real run below checks the prompt.

**The real run.** A scratch repository with its own remote, a test service, a test runner and real Claude Code. The owner's threads and repositories were not used. A stand-in for `gh` knew two merged pull requests. Each worktree was idle for 5d, but for one.

| Worktree | Sonnet | Haiku |
|---|---|---|
| Merged and clean | Removed | Removed |
| Merged and clean, with a space in its path | Removed | Removed |
| Squash merged, its branch gone at the remote | Removed | Kept: "unpushed commit" |
| Merged, with a changed file | Kept | Kept |
| Merged, with an untracked file, and `status.showUntrackedFiles=no` | Kept | Kept |
| Its pull request merged, then one more commit that is not pushed | Kept | Kept |
| Not merged | Kept | Kept |
| Merged, with reflog activity 2h ago | Kept | Kept |
| Merged, locked | Kept | Kept |
| No branch | Kept | Kept |
| Merged, clean and idle, of a tiller thread | Kept, with the title of the thread | Kept, with the title of the thread |

- No branch was deleted. A second run with no change was quiet with both models.
- The thread took a message after the run. After a removal of its worktree by hand, the next message got `worktree_gone`.
- git still knew a worktree whose folder was on a disk that was not there: the prune takes only a record older than 30 days.
- With a remote that does not answer, the run removed nothing. In a run inside a merged worktree, that worktree stayed.
- Not tested: a real `gh` with a real merged pull request, Codex, and a run whose `thread.list` fails.

Wave 4. Spec: [automations](../spec.md), section 5.16.

## What

1. A JSON file with the suggestions of spec section 5.16, and a zod schema for it. A test checks the file against the schema, the limits and the list of tools that a thread has.
2. The grid of the page shows the four that the owner does not have yet, and "See all 12" opens the full list. The number is the count of the file, not a fixed text.
3. A suggestion fills the sentence field. It makes nothing by itself.
4. The prompt of the worktree suggestion holds the five rules of spec section 5.16.

## Why

A suggestion is data, so a new one needs no code.

## Acceptance check

- `bun preflight` passes.

## Tests

1. "a suggestion names a tool that a thread does not have"
2. "the worktree suggestion removes the worktree of a thread, and the thread refuses the next message"

## Dependencies

The Automations page.
