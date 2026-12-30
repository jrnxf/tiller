# The package, the CLI, the client name and the lint rules

Status: done, merged in [PR 905](https://github.com/jrnxf/tiller/pull/905).

Spec: [the tiller identifiers](../spec.md), sections 5.1, 5.2, 5.7, 5.8 and 5.11.

## What

1. The package `@jrnxf/agents` becomes `@jrnxf/tiller`, and the desktop package `@jrnxf/agents-desktop` becomes `@jrnxf/tiller-desktop`. Change each import (433 files), `registry.json`, `scripts/pack-check.ts:35`, the file name of the packed file in `.github/workflows/release.yml:81, 85`, and `bun.lock`. Edit the 3 lines of `bun.lock` by hand, then check them with `bun install --frozen-lockfile`: `bun install` drops the libc fields of the Linux entries.
2. The export condition `agents-source` becomes `tiller-source`, in the 9 entries of `exports` and in `tsconfig.json:17`.
3. `repository.url`, the `$schema` URL of `platform/profile/schema.ts:17` (and its test), `web/src/routes/agents.tsx:30` and the README links name `jrnxf/tiller`.
4. The bin `tiller` runs `platform/cli.ts`. No `agents` bin ships. Each help text, error text and doc names `tiller` (spec section 5.2 lists the places). `skills/agents-runs/` becomes `skills/tiller-runs/`.
5. The Codex `clientInfo` in `runner/providers/codex.ts:91` becomes `{ name: "tiller", title: "tiller" }`, and the ACP `clientInfo` in `runner/providers/acp.ts:184` and `runner/drivers/acp/driver.ts:866` becomes `{ name: "tiller" }`. The Codex MCP server names `agents_thread`, `agents_pr` and `agents_chat` become `tiller_thread`, `tiller_pr` and `tiller_chat` (`codexServerName`, `runner/drivers/codex/map.ts:49`). In a separate commit, send the app version in `version`, as the Codex docs ask.
6. The lint plugin becomes `scripts/lint/tiller-plugin.ts` with the prefix `tiller/`. Change `.oxlintrc.json`, the disable comments of 9 files, `scripts/lint/agents-plugin.test.ts`, and `AGENTS.md`, which holds a disable comment too.
7. The version becomes `0.1.0-pre.36` in `package.json` and the examples, in a PR of its own after the other PRs of this issue.
8. The project folder `.agents/` becomes `.tiller/`. The service reads only `.tiller/Containerfile` and `.tiller/profile.jsonc` (`platform/profile/load.ts:15`), and the PR tool counts only `.tiller/` (`platform/tools/pr.ts:408`). No code reads `.agents/` (spec section 5.8). Update `AGENTS.md`, `docs/decisions/0006-base-image-contents.md` and the docs that name the folder.
9. The environment variables `AGENTS_*` become `TILLER_*` in `platform/config.ts`, `platform/cli.ts`, `desktop/main/`, `.env.example`, the docs and the tests. No code reads an `AGENTS_*` name. `docs/host.md` names the vault step (spec section 7, step 9).
10. Each doc line that names an identifier of this issue changes, in the older specs, the closed issue files and the decisions too (spec section 5.11). This issue also changes the lines that name the product in prose ("the agents service", `jrnxf/agents`), by the rules of spec section 5.11.
11. If remote runner PR 3 merges first, rename its new names too: `AGENTS_RUNNER_PLAIN` becomes `TILLER_RUNNER_PLAIN`, and its doc lines follow the rules of spec section 5.11.

## Why

The name that a machine reads must match the name of the app (decision 0016). No code reads an old name, so the owner's host unit, the vault keys and the private project change in one deploy (spec section 7, step 9).

## Acceptance check

- A search for `@jrnxf/agents`, `agents-source`, `agents/chat-wall`, `name: "agents"`, `.agents/Containerfile`, `.agents/profile.jsonc` and `AGENTS_` finds hits only in the identifiers spec and its issues, and in these 7 record lines, which stay:
  - `docs/decisions/0014-thread-system-plan.md:19`: item 7, "The specs use the name "agents" for now", and the option '"agents" for good', name the old name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:7`: 'used the name "agents" for now' names the old name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:17`: "GitHub redirects `jrnxf/agents` to `jrnxf/tiller`" names the old repository name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:19`: "The owner may deprecate `@jrnxf/agents`" names the old npm package as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:28`: "the owner published `@jrnxf/agents` there" names the old npm package as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:37`: the option row '"agents" for good … `bunx agents`' names the old name as the thing that was renamed.
  - `docs/decisions/0016-the-app-is-named-tiller.md:45`: "The npm package `@jrnxf/agents` gets no new version" names the old npm package as the thing that was renamed.
- After issues 02, 03 and 06 land, `git grep -n -P -f docs/specs/tiller-identifiers/sweep.pattern -- docs/specs docs/decisions ':(exclude)docs/specs/tiller-identifiers'` prints only these 7 record lines (spec section 5.11).
- `bunx tiller --help` in a copy of the starter prints the help, which names `tiller`. The `bin` of the packed `package.json` holds only `tiller`.
- `bun install --frozen-lockfile` passes, and `bun.lock` keeps its libc fields.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None new. The lint test already checks the package names that the rules read.

## Dependencies

None. Lands with issues 01, 03, 05 and 06 before the tag `v0.1.0-pre.36`.
