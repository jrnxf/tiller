# The automation rules in a shared folder

Status: not started.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. A new top folder `shared/`, with `shared/automations/`: the slot engine (`platform/triggers/slots.ts`), `trigger.ts`, `limits.ts`, `modes.ts`, `first-message.ts`, `late.ts`, `github-states.ts`, and the pure filter of `door.ts` (`passes`). Take also `platform/notify/urls.ts`, which `github-states.ts` imports, and each pure rule that sits next to a query in `platform/triggers/automation.ts` and, in `platform/automations/`, `track.ts`, `settle.ts`, `send-check.ts` and `asks.ts`, when it splits with no change of behavior.
2. Their tests move with them, with no change of an assertion.
3. The path alias, the typecheck, the lint rules, the package files and the docs know the folder. The web app imports from `@shared/automations/`, not from `@platform/automations/`.
4. No file in `shared/` imports from `platform/`, `runner/` or `web/`. A lint rule or a typecheck setting guards it.

## Why

The runner needs the rules, and `platform/` leaves in the last wave.

## Acceptance check

- The tests of the engine pass in the new place with no change.
- The web app imports no code of `platform/automations/`.

## Tests

- None new. The moved ones.

## Dependencies

None. This issue sets the folder up. Issue 02 runs at the same time and takes its setup at the merge.
