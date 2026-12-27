# Leave npm

Status: done, merged in [PR 908](https://github.com/jrnxf/tiller/pull/908). The owner picked the config folder (spec section 4.2, issue 05).

Spec: [the tiller identifiers](../spec.md), section 4.

## What

1. Remove the npm steps from `.github/workflows/release.yml`: `npm publish`, `npm dist-tag`, the `id-token: write` permission and the environment `npm`. Keep the pack step and the GitHub release with its `.tgz` file.
2. Rewrite the npm parts of `docs/release.md` (lines 110 to 152): the check of `npm view`, the trusted publisher and the publish by hand. Say that a release is the GitHub release file.
3. Rewrite the install and update steps of `README.md` (lines 88, 120 to 129), `docs/agents.md:11` and `docs/host.md` (lines 5, 322 to 371): the app installs from the release file, and the agents live in the config folder of issue 05.
4. Drop the pin of `examples/starter/package.json` and `examples/daily-digest/package.json`, and update their READMEs and `examples/starter/.github/workflows/ci.yml:26`. With the config folder of issue 05, the examples set the folder in their scripts.
5. Check whether the shadcn CLI takes a tarball URL in the `dependencies` of a `registry.json` item. If it does, use the release URL in the three items. If not, drop the entry and say in `docs/decisions/0005-chat-registry-items.md` to install the app first.

## Why

The owner leaves npm: "make sure we're not using the npm agents repo anymore." A release that still publishes keeps the old path alive.

## Acceptance check

- A search of the repository for `npm publish`, `npm dist-tag`, `bun add --exact @jrnxf/agents` and `environment: npm` finds hits only in the older specs and decisions.
- A dry run of the release workflow on a branch (or a read of the workflow) shows no npm step.
- A fresh copy of the starter installs by the picked path, and `bun run check` passes in it.
- `bun preflight` passes.

## Tests

None new. `scripts/pack-check.ts` already installs the packed file into copies of the examples.

## Dependencies

The config folder (issue 05). Lands with issues 02, 03, 05 and 06 before the tag `v0.1.0-pre.36`.
