# The hub goes

Status: not started.

Wave 5. Spec: [tiller with no server](../spec.md), section 7.

## What

1. Remove `platform/`, `relay/`, the database code, the host page, the hub parts of `chat/` and each dependency, script, check and environment key that only they use.
2. The package, `bun preflight`, the CI jobs and AGENTS.md match what is left. The CI needs no PostgreSQL.
3. The README and `docs/` describe one route, with the four steps of spec section 1.

## Why

The parts have no reader.

## Acceptance check

- The checks pass. The README names no server.
- A search for the hub, PostgreSQL and graphile-worker finds only history: the decisions, the old specs and the changelog.

## Tests

- None new.

## Dependencies

19.
