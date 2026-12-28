# The test with no server

Status: item 1 built in PR 1172. Items 2 and 3 are open. Changed from the plan: the tests that only the hub has run apart (`bun run test:e2e:hub`), and only that run starts PostgreSQL. Issue 20 deletes that run. `e2e/shape.ts` starts no hub now.

Wave 5. Spec: [tiller with no server](../spec.md), section 6.2.

## What

1. The browser tests of the product flows run on a real runner at its door, with the scripted driver and no PostgreSQL. A flow that only the hub has goes with the hub in issue 20.
2. One run with no hub in reach: a thread opens at the door, a message starts one turn, a push arrives in a desktop browser, an automation fires.
3. Write the result into the spec.

## Why

It proves each replacement before the hub goes.

## Acceptance check

- The four steps pass on one run, and the record says which commit.

## Tests

- The moved browser tests. Each keeps its score of 60 or more.

## Dependencies

All of waves 1 to 3: 02 to 16.
