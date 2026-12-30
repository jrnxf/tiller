# The run profile spec

Status: built in PR 226.

Wave 1. Spec: [sandbox memory](../spec.md).

## What

Write `docs/specs/run-profile/spec.md`. Docs only.

1. Each repository owns its run profile: an image file on top of the pinned base image, its limits and its check command.
2. The platform applies a profile only after the owner approves its exact content.
3. The first profile is for `jrnxf/tiller`: the Postgres 17 programs, and a check command that runs the checks one at a time.

## Why

Today the limit belongs to the agent, and the agent downloads its own programs (spec section 2). The limit, the image and the check command will belong to the repository (an owner decision, spec section 3). This build writes only the spec.

## Acceptance check

- The spec is in the repository.
- Each open choice has a review page with one pick per choice, for the owner.
- `bun preflight` passes.

## Tests

None. Docs only.

## Dependencies

None.
