# Cut the code of a refused file put before the log

Status: built in PR 987.

Spec: [the hub copy and the mailbox](../spec.md), section 5.10. Issue 10 built the sender, and issue 17 wired it.

## What

1. `codeOf` in `runner/hub/files.ts` reads at most a small part of the body of the answer, such as 4 KiB, and cancels the rest.
2. The log line of a refused file shows 64 characters of the code at most, with no control character (C0, DEL and C1), and quoted. It is the rule of the refused pairing in `runner/hub/pairing.ts`.

## Why

`codeOf` reads the whole body of each answer to a put with `response.json()`, of any size. The sender then logs the code as it came in "The hub refused the file …". A server at the URL of the hub, or a proxy in front of it, chooses that text. A large body costs the runner memory, and a long code or a control character makes the log hard to read or fakes a line of it.

## Acceptance check

- A refusal with a code of 10,000 characters logs 64 at most.
- A code with a newline logs one line.
- An answer with a large body does not grow the memory of the runner by its size.
- `bun preflight` passes.

## Tests

1. "a long code of a refused file logs 64 characters"

## Files

Changed: `runner/hub/files.ts` (`codeOf` and the log line of `sendOne`), `runner/hub/files.test.ts`.

## Dependencies

Issue 17.
