# The Mac identifiers

Status: done, merged in [PR 834](https://github.com/jrnxf/tiller/pull/834).

Spec: [the tiller identifiers](../spec.md), sections 5.3, 5.4, 5.5 and 5.11.

## What

1. `APP_ID` becomes `co.jrnxf.tiller` and `DATA_FOLDER` becomes `tiller` (`desktop/identity.ts:15, 21`). `APP_NAME` is already `tiller` on `main`. `APP_BUNDLE_ID` in `runner/launchd/plist.ts:25` follows. The Electron `userData` folder becomes `~/Library/Application Support/tiller`.
2. `LINK_SCHEME` becomes `tiller` (`chat/protocol/link-scheme.ts:3`). No code reads the old `agents://` prefix.
3. The launch agent label becomes `co.jrnxf.tiller.runner`. `OLD_LABELS` becomes `["com.github.jrnxf.agents.runner"]`.
4. `RUNNER_DATA_FOLDER` names `tiller` (`chat/protocol/runner.ts:13`), the Linux data folder names `tiller` (`runner/launchd/paths.ts:36`), and the log folders become `Library/Logs/tiller` and `$XDG_STATE_HOME/tiller/logs` (`runner/launchd/paths.ts:47, 50`).
5. The binary becomes `tiller-runner`, in `runner/launchd/paths.ts:64`, `runner/service/cli.ts`, `desktop/main/runner.ts:38`, `desktop/scripts/package.ts`, `scripts/build-runner.ts` (the release assets at 177), `.github/workflows/ci.yml:107, 115` and `docs/release.md:124`. The temporary prefixes become `tiller-runner-cli-` and `tiller-runner-shells-`.
6. The systemd user unit becomes `tiller-runner.service` (`runner/systemd/unit.ts:36-37, 158, 160`), and the scope form becomes `tiller-runner-<id>.scope` (`runner/system/scope.ts:18`). No list of old unit names (spec section 5.5). This holds only while no tag cut before the rename holds PR 805.
7. Change the tests and the fixture path that name these values (spec section 5.5), and `docs/desktop.md`. Change each doc line that names an identifier of this issue, in the older specs, the closed issue files and the decisions too (spec section 5.11).
8. If remote runner PR 3 merges first, rename its new names too: the release assets `agents-runner-darwin-arm64` (and `-darwin-x64`, if present) become `tiller-runner-…`, the `start` and `stop` lines name `tiller-runner`, and any remote install path with `agents` names `tiller`.

## Why

The bundle id, the scheme and the label reach other machines once a build leaves the Mac (decision 0014, item 7). No build has left the Mac yet, so the change costs one install.

## Acceptance check

- `bun run desktop:package` makes `build/desktop/tiller.app`. Its `Info.plist` holds `CFBundleIdentifier` `co.jrnxf.tiller` and the URL scheme `tiller`.
- On a test user folder, the packaged app opens, installs `co.jrnxf.tiller.runner`, and writes its data to `Application Support/tiller` and its logs to `Logs/tiller`.
- After issues 02, 03 and 06 land, `git grep -n -P -f docs/specs/tiller-identifiers/sweep.pattern -- docs/specs docs/decisions ':(exclude)docs/specs/tiller-identifiers'` prints only the 7 record lines that issue 02 lists (spec section 5.11).
- An install with an old plist of `com.github.jrnxf.agents.runner` boots it out and removes the plist.
- The menu bar shows `tiller` in lower case.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "an install leaves the old launch agent running" (one case in `runner/launchd/agent.test.ts` with the old label in `OLD_LABELS`, if the current tests do not already cover a non-empty list).

## Dependencies

None. Lands with issues 01, 02, 05 and 06 before the tag `v0.1.0-pre.36`. Issue 04 needs it.
