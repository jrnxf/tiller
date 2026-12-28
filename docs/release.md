# Release check

Run these steps in order before each release of the app. A merge to `main` deploys nothing. CI runs the checks of `bun run check` on each pull request and on `main`, split in jobs that run at the same time (`.github/workflows/ci.yml`). A Mac gets a new version when its owner builds the app again (`docs/desktop.md`). A machine that the app added over SSH keeps its runner until you remove the runner there and add the machine again.

## Contents

- [Before the merge](#before-the-merge)
- [After the merge](#after-the-merge)
- [Version and tag](#version-and-tag)

## Before the merge

1. Run `bun run check`. It must pass with no warning (criteria 28 and 68). It runs typecheck, lint, format check, `bun test`, the pack check (`bun run pack:check`) and the Playwright tests. The pack check packs the app, installs the tarball in a folder of its own, and checks the chat doors and their types. It needs the network for `bun install`, or a warm Bun cache.
2. Run `bun run test:desktop`: the hidden Electron check of the Mac app. CI runs it too.
3. Merge the pull request into `main`.

## After the merge

4. Wait for the ci workflow on the merge commit. It must pass.

## Version and tag

A release is a version tag on `main` and a GitHub release that carries the packed app as a `.tgz` file with the runner binaries and their `SHA256SUMS`. The release file is the release: nothing goes to npm, and `"private": true` in `package.json` makes `npm publish` refuse. The `.tgz` file holds the chat parts for another app (the four chat doors). `registry.json` names it by its URL, `https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz`. The Release workflow (`.github/workflows/release.yml`) makes the release when a version tag is pushed.

`bun pm pack` names the file after the package: `@jrnxf/tiller` at `0.1.0-pre.36` gives `jrnxf-tiller-0.1.0-pre.36.tgz`. The releases up to `0.1.0-pre.35` carry `jrnxf-agents-<version>.tgz`, from the old package name.

1. Bump `version` in `package.json` in its own pull request. In the same pull request, change the release URL of `@jrnxf/tiller` to the new version in the three items of `registry.json` that list it. Before 0.1.0, the version is `0.1.0-pre.<n>`, one more than the last release. The new URL answers 404 until the tag of step 3 makes the release. The pack check does not read it.
2. Merge it. The tag waits for the owner. Wait for the Check workflow on the merge commit. It must pass.
3. Tag the merge commit and push the tag:

   ```sh
   git tag -a v0.1.0-pre.7 -m 0.1.0-pre.7 <merge commit>
   git push origin v0.1.0-pre.7
   ```

4. The push starts the Release workflow. It does these steps, and stops at the first that fails:
   1. It refuses a tag that is not on `main`, or whose `package.json` version is not the tag without its `v`.
   2. It packs the tag with `bun install --frozen-lockfile` and `bun pm pack`. The pack builds the type declarations.
   3. It builds `tiller-runner-linux-x64`, `tiller-runner-linux-arm64` and `tiller-runner-darwin-arm64` from the tag with `scripts/build-runner.ts --sums`, which also writes `SHA256SUMS` in the format that `sha256sum -c` reads (runner issue 35).
   4. It checks that the `.tgz` file holds the version of the tag.
   5. It makes the GitHub release with the `.tgz` file, the runner binaries and `SHA256SUMS`, in one call. A version with a `-`, such as `0.1.0-pre.7`, is marked as a pre-release.

   Watch the run with `gh run watch`, or in the Actions tab.

5. Edit the notes of the release to say what changed for a user.
6. Check that the release has the file: `gh release view v0.1.0-pre.7 --json assets --jq '.assets[].name'` must list the `.tgz` file.

Never replace the file of a release. Releases are immutable (Settings, then General, then Releases), so GitHub never lets a release file change, and an install keeps the hash of the file in its `bun.lock`. A fix is a new version.

### Run a release again

Run the workflow by hand for a tag that exists, for example after a failed run. If the release already has the `.tgz` file, the run downloads it, checks its version and makes nothing. It builds no runner binary: an immutable release takes no new file, so a release made without them stays without them. If the release does not exist, the run packs the tag and makes it. Do a dry run first. It packs and checks the tag, and makes no release:

```sh
gh workflow run release.yml -f tag=v0.1.0-pre.7 -f dry_run=true
gh workflow run release.yml -f tag=v0.1.0-pre.7
```
