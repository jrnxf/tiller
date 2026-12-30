# The docs and the version bump

Status: built. Changed from the plan:

- The version bump to 0.1.0-pre.36 landed before this task, in PR 1101. The tag came before the docs page, so the next version has the page.
- The page is `docs/automations.md`. It had only the GitHub events, and it now covers all of it. The README has one short entry and one link.
- The three specs held most changes of this build already. This task added what they lacked:
  - The protocol spec: the `quiet` field of `from`, the frames `draft.ask`, `draft.cancel`, `draft.answer`, `home.ask` and `home.answer`, the paths of automations, the code `service_command`, and what the mailbox does with a command of the service.
  - The hub copy spec: the constant `RUNNER_FEATURES`, the features `secret.answer` (removed on 2026-12-27, see [the secret prompt spec](../../secret-prompt/spec.md)) and `thread.home`, the paths of automations, and the pushes of the service.
  - The tools for threads spec: the path `/mcp/run`, the later tools and the specs that own them, and the `automation` kind of `from`.
- The page says that a run that went well sends no push to the phone. The code has the "Done" push, but its switch is always off (`threadEnd` in `platform/notify/thread-push.ts`).
- Section 8 of the spec: two lines do not hold as written. The spec says how.

Wave 5. Spec: [automations](../spec.md), section 8.

## What

1. The README and the docs describe automations: the three ways to make one, the two weights, the limits and the rule that a run waits for its machine.
2. The protocol spec, the hub copy spec and the tools for threads spec hold each change of this build.
3. The version bump, in its own pull request. The tag waits for the owner's word.

## Why

A release needs its docs, and each protocol change must be in the protocol spec.

## Acceptance check

- `bun preflight` passes.

## Tests

None.

## Dependencies

Each other task.
