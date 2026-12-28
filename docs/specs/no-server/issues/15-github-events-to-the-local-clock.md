# GitHub events to the local clock

Status: built in PR 1162. Changed from the plan:

- The runner no longer reads GitHub for an automation of the hub, and it does not name `triggers.github` to the hub. Such an automation shows the state "too old" until the hub goes.
- The store keeps how the reads go and when the owner heard that they stopped (version 21). So a restart does not tell the owner twice.
- The push of stopped reads ends at `clock.onNews`, with the kind `reads_stopped`. The push task sends it.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.9.

## What

1. The loop of `runner/events/loop.ts` takes its list of wanted triggers from the local automations and hands each new event to the clock.
2. The runner writes the seen key and the run in one transaction.
3. The filter of `shared/automations/` decides which automations an event starts. The daily limit and the state of the read behave as in the hub, with the push that tells the owner that the reads stopped.

## Why

Event triggers work with no server.

## Acceptance check

- An event starts one run, also after a restart between the read and the run.
- A stranger starts no run that the filter refuses.

## Tests

- "one new pull request started two reviews"
- "a pull request that came during a restart got no review"
- "a stranger started my agent with an issue"

## Dependencies

11, 06.
