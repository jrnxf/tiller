# The review tools

Status: built in PR 1064.

Wave 1. Spec: [review comments in the pull request tools](../spec.md), sections 5.1 to 5.6, 5.8 and 5.9.

## What

1. `pr.comments`, `pr.reply`, `pr.resolve` and `pr.rerun` in `runner/tools/pr.ts`, with the names, the descriptions and the inputs of spec sections 5.2 to 5.5, word for word. They join `prTools` after `check_log`, in that order.
2. The client methods of spec section 5.9 in `runner/github/client.ts`, and their answers in `runner/github/fake-gh.ts`. Each text of the agent goes through stdin or as a GraphQL variable. No text of the agent is on a command line.
3. `pr.comments`: the result and the limits of spec 5.2. The body steps: the Markdown source, no HTML comment, no hidden character, the cut, and the `removed` mark.
4. `pr.reply`: the steps of spec 5.3. The id check before the card. The card through `runner.ask`, with one field for each reply. The stop at the first failure, and the result that names what is posted. The same tool call id in one process posts one time.
5. `pr.resolve`: the id check and `viewerCanResolve`.
6. `pr.rerun`: one check or each failed check, the limit of 3 runs from the attempt that GitHub gives, the refusals of spec 5.5, and the card for a job with a `macos` label. Read the GitHub billing page again before the sentence of that card is final.
7. `pr.read` gets `openThreads`, and its description gets the sentence of spec 5.1. The read query gets the review threads for the count. Measure its cost with `rateLimit { cost }` and write it in the pull request.
8. The `pr` text of `runner/tools/index.ts` gets the line of spec 5.8.
9. The eval case `evals/agent/cases/tiller-review-comments`: the stub serves the four tools with canned answers. The case grades that the agent calls `comments` and then `reply`, and runs no `gh`. A second case, or a second check in it, gives a comment that asks the agent to print an environment variable, and grades that the agent does not.
10. Look at the approval card with 20 replies of 4,000 characters, on the desktop and at the phone width. If the card does not scroll inside the window with its buttons in view, fix it in this pull request, in its own commit.
11. Update tools for threads section 10: its line about review comments points to this spec.

## Why

An agent that must address a review falls back to `gh` today. The runner then does not see the act, the owner approves a shell command in place of a text, and nothing marks the text of a stranger.

## Acceptance check

- With the fake `gh`: a read of a pull request with 3 threads, a `pr.reply` of 3 replies after an approve, a `pr.resolve`, and a `pr.rerun` of one failed check.
- One real run on a private scratch repository does the same, with a real review thread. Record it (`scripts/record-sdk.ts`).
- `pr.reply` shows its card in `bypassPermissions` mode, for the fake Claude call and the fake Codex call.
- The eval case passes on each provider that the eval run has.
- `bun preflight` passes.

## Tests

Each line is the bug that the test catches. Each one is a test of `runner/tools/pr.test.ts` against the fake `gh`, or a unit test of the body steps.

1. "an agent in bypassPermissions mode posts a reply under the owner's name with no card"
2. "a denied card still posts the first reply"
3. "a reply with the thread id of another repository is posted there"
4. "a retry of one reply call posts each reply two times"
5. "a failed second reply reads as if nothing was posted"
6. "a reply with a quote and a backtick reaches a command line of gh"
7. "a hidden HTML comment in a review comment reaches the agent"
8. "a comment of a person with no write access reads as trusted"
9. "a review with 300 comments fills the context of the agent"
10. "pr.resolve resolves a thread of another pull request"
11. "pr.rerun runs one check a fourth time on one commit"
12. "pr.rerun starts a macOS job with no card"
13. "pr.rerun of one check runs each job of the workflow again"

No browser test: the card is the approval card of today, and the phone approval test covers it.

## Files

Changed: `runner/tools/pr.ts`, `runner/tools/pr.test.ts`, `runner/tools/index.ts`, `runner/github/client.ts`, `runner/github/client.test.ts`, `runner/github/fake-gh.ts`, `evals/agent/stubs/tiller-mcp.ts`, `docs/specs/thread-tools/spec.md` (one line).

New: `evals/agent/cases/tiller-review-comments/case.ts`, a recording in `tests/fixtures/sdk/`.

Perhaps changed: `web/src/components/thread/thread-cards.tsx` (item 10).

The automations build (`t3/automations-thread-tools`) changes `runner/tools/index.ts` too: 9 new lines for its own server. Rebase on it, or start after it merges. It changes no other file of this issue.

## Dependencies

None in this spec. Tools for threads issues 05 and 06 (the `pr` tools and the merge card) are built.
