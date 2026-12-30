# Two files of the web API layer import from components

Status: done in PR 980. `effortName`, `modelShown`, `effortShown` and `EffortFace` live in `web/src/lib/picker-faces.ts`. The settings screens raise the toast through `useSavedRunnerSettings` of `mac-settings.tsx`. A `no-restricted-imports` override on `web/src/api/**` refuses `@/components` and `**/components`, and each path under them. Found in a follow-up list after PR 845.

Spec: [app shape](../spec.md). The app-shape spec has no section on the layers of the web app.

## What happens

The files in `web/src/api/` read and shape the data that the screens show. Two of them import from `web/src/components/`, the screen layer:

- `web/src/api/new-thread-view.ts:4-8` imports `effortShown`, `modelShown` and the type `EffortFace` from `@/components/new-thread/pickers`. PR 845 added this import.
- `web/src/api/runner-settings.ts:27` imports `toast` from `@/components/ui/toast`, and raises a toast from the API layer (`runner-settings.ts:112`).

No lint rule stops such an import. The `no-restricted-imports` rule in `.oxlintrc.json:113-123` names only `cn`. The `tiller/chat-wall` and `tiller/desktop-wall` rules guard other folders.

## Why

An API file that imports a component pulls screen code into each reader of the data. A change to a picker or to the toast can then break a data read. The next import of this kind gets no warning, because no rule names the folder.

## What to do

1. Move `effortShown`, `modelShown` and `EffortFace` out of the pickers component, to `web/src/lib/`. `new-thread-view.ts:9` already imports from `@/lib/thread-defaults`. The pickers then import them from there.
2. Raise the toast in the caller of `runner-settings.ts`, not in the API file.
3. Add a lint rule that refuses an import of `@/components/` and of `../components/` in `web/src/api/`. A `no-restricted-imports` override replaces the top-level setting, so it must list the `cn` path again, as the `chat/client/threads` override does (`.oxlintrc.json:163-190`).

## Acceptance check

- No file in `web/src/api/` imports from `@/components/`.
- A new import of `@/components/` in `web/src/api/` fails `bun run lint`.
- `bun preflight` passes.

## Tests

No new test. The lint rule guards the rule.

## Dependencies

None.

<!--
Sources of each fact:
- The picker import: read, web/src/api/new-thread-view.ts:4-8 on origin/main 164722353.
- PR 845 added it: commit b0594178 (#845).
- The toast import and call: read, web/src/api/runner-settings.ts:27 and :112 on origin/main 164722353.
- The lint rules: read, .oxlintrc.json:113-128 on origin/main 164722353.
-->
