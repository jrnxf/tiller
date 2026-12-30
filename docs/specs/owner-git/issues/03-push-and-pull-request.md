# The push and the pull request

Status: built.

Wave 2. Spec: [the owner's git buttons](../spec.md), section 5.3.

## What

1. `git.push` calls `pushBranch` of `runner/github/git.ts`, after the `head` check.
2. Move the body of `prOpen` in `runner/tools/pr.ts` (the push, the base, the create and the link) into one shared function. The agent tool and `pr.create` both call it.
3. `pr.create` checks `head`, then calls the shared function with the owner's title, body and draft mark.
4. Both commands go through the `HostOptions.git` case of issue 02, with its `turn_running` refusal.

## Why

One push path and one pull request path keep the safe flags, the default branch refusal and the link to the thread the same for the agent and the owner.

## Acceptance check

- An owner push of a branch with new commits reaches the remote, and `ahead` goes to 0.
- An owner pull request links to the thread, as an agent pull request does.
- `bun preflight` passes.

## Tests

None new. The tests of `pushBranch` and of `pr_open` cover the shared path. The move must keep them green.

## Files

Changed: `runner/tools/pr.ts`, `runner/github/git.ts` (only if the shared function needs an export), `runner/thread/host.ts`.

## Dependencies

Issues 01 and 02.
