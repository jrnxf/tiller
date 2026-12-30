# The config without the types of the agents in code

Status: built in PR 1131. Changed from the plan: see "What changed from the plan".

Wave 2. Spec: [remove the agents in code](../spec.md), section 3, coupling 9, the config part.

## What

1. `agentIdPattern` moves from `platform/define/ids.ts` to a file that stays, with no change of the pattern. `platform/config.ts` and `relay/src/index.ts` import it from there. Each other caller imports it from the new place too, as in issue 01.
2. The three sandbox defaults that `platform/config.ts` reads (`memoryTotalMb`, `keepDays`, `minFreeDiskGb`) move the same way.
3. `scripts/cut-list/couplings.txt` loses the two lines of `platform/config.ts` and the line of `relay/src/index.ts`.

## Why

The config and the relay Worker stay. With these imports, a delete of `platform/define/` or `platform/sandbox/` breaks the start of the service and the build of the relay. [Issue 01](01-shared-helpers.md) moved the other shared helpers and left these out, because the "config folder" build changes `platform/config.ts`.

## Files

`platform/config.ts`, `relay/src/index.ts`, `platform/define/ids.ts`, `platform/sandbox/defaults.ts`, one new file beside `platform/config.ts`, `scripts/cut-list/couplings.txt`.

## Acceptance check

- `bun scripts/cut-list.ts --couplings` shows no line for `platform/config.ts` and none for `relay/src/index.ts`.
- `bun scripts/cut-list.ts --check` passes.
- No string and no default changes: `git diff` shows only moved lines and import lines.
- `bun preflight` passes.

## Tests

None is new: the change moves code. None is deleted.

## Size

About 100 lines.

## Dependencies

- Issue 01.
- The "config folder" build is merged: it changes `platform/config.ts`.
- It can run at the same time as issues 04, 05, 08, 09 and 10.

## What changed from the plan

1. The new file is `platform/config-values.ts`. It holds all of `sandboxDefaults`, so `platform/sandbox/defaults.ts` is gone. It imports nothing, because the relay Worker bundles it.
2. `platform/define/ids.ts` stays with `skillNamePattern`, which only the agents in code use.
3. The callers in `platform/define/`, `platform/http/routes/agents.ts`, `platform/runs/executor.ts` and `platform/sandbox/podman.ts` changed their import line.
