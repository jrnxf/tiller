# The read and the events

Status: planned.

Wave 3. Spec: [event triggers](../spec.md), sections 5.3, 5.4 and 5.6.

## What

1. One more query in `runner/github/client.ts`, in the form of spec section 5.3, and one method of `GithubClient` that runs it for a repository and a list of parts (the pull requests, the issues, the default branch, named branches). It asks only for the parts that it gets.
2. A pure function that turns an answer into the events of spec section 5.4, each with its key, its time and the facts of the filter: private, write access of the author, and whether the author is the signed-in account.
3. A title and a login lose each line break and each `<` and `>`. A title is cut to 200 characters.
4. Two tables in the store of the runner, written with Drizzle through `runner/store/`: `event_watches` and `event_seen` (spec section 5.6). The migration takes the next free place in `STEPS`.
5. The first read of a repository and an event writes each key to `event_seen` and gives no event.
6. A repository that the sign-in cannot read gives the state `no_access`, not an error of the loop. More than 50 open pull requests give the state `partial`.
7. The fake `gh` of the tests (`runner/github/fake-gh.ts`) answers the new query.

No loop and no report yet: the next task adds them.

## Why

The keys decide whether one event starts one run. They are pure functions of an answer, so a test can pin each one with no clock and no network.

## Acceptance check

- For one recorded answer, the function gives the same keys in two calls.
- A second failed run on the same head commit gives no new key. A new commit that fails gives one.
- `bun preflight` passes.

## Tests

1. "a new automation runs for each pull request that was open before it"
2. "a failed check on the same commit starts a run at each read"
3. "a label of last week starts a run at each read"

## Dependencies

The trigger list for the runner. Measure the read.
