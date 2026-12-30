# The proxy redaction has no test row for closing text before the head

Status: done in PR 964. Found in a follow-up list after PR 774. A mutation of `end < start` to `end === -1` in `hideProxyUser` fails only the new row. The `driver.ts` line numbers below are from origin/main 164722353: the code is `hideProxyUser`, `proxyHead` and `causeOf`.

Spec: [the runner](../spec.md).

## What happens

Claude Code prints a bad proxy setting as it is, in a line such as `Invalid proxy URL in HTTPS_PROXY: "<value>" cannot be parsed as a URL.` The value can hold a password. `hideProxyUser` redacts the whole value (`runner/drivers/claude/driver.ts:420-428`):

1. It finds the head, `Invalid proxy URL in <KEY>: "` (`proxyHead`, `driver.ts:398`).
2. It finds the last closing text, `" cannot be parsed as a URL.` (`proxyTail`, `driver.ts:399`), with `lastIndexOf`.
3. When no closing text follows the head (`end < start`, which includes -1), it redacts all text after the head.

The table test of the cause is at `runner/drivers/claude/driver.test.ts:988-1062`. It has a row for closing text inside the password (`:1019-1023`), and a row for a line with no closing text (`:1024-1028`). It has no row for a line where the closing text comes before the head and not after it.

## Why

Only that row reads the `end < start` branch with an `end` that is not -1. A change to `end === -1 ? ""` passes every row of the table today. But for such a line, `line.slice(end)` then starts before the head, and the value after the head stays as it is. Two later steps of `causeOf` redact some passwords again: `scrubSecrets` and `bareUser` (`driver.ts:409-413`). They miss a password with a `/`, such as `http://user:fixture/secret@proxy.example.com:8080`, so that password shows in the thread.

## What to do

Add one row to the table. Its first line holds the closing text, then the head, then a password with a `/`, and no closing text after the head. All three are on the first line, because `causeOf` reads only the first line. Expect the text up to the end of the head, then `[redacted]`.

## Acceptance check

- The new row fails when the branch reads `end === -1 ? ""`, and passes with `end < start ? ""`.
- `bun preflight` passes.

## Tests

One row in the table of `driver.test.ts`. It guards a named leak: the password of a proxy setting in the thread.

## Dependencies

None. PR 871 changes `causeOf` next to `hideProxyUser`, so the `driver.ts` line numbers here move after it merges. It does not change `hideProxyUser` or the table.

<!--
Sources of each fact:
- hideProxyUser, proxyHead and proxyTail: read, runner/drivers/claude/driver.ts:398-428 on origin/main 164722353.
- The table rows: read, runner/drivers/claude/driver.test.ts:988-1062 on origin/main 164722353.
- Claude Code prints the value raw: the comment at driver.test.ts:977-980 on origin/main 164722353.
- PR 871 changes causeOf and not hideProxyUser: read, the diff of PR 871 at head 67d23d45 against origin/main 164722353.
- The later steps miss a password with a /: a run of a copy of causeOf in the review of this issue.
-->
