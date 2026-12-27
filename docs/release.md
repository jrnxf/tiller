# Release check

Run these steps in order before each release of the app. A merge to `main` deploys no part of the app: this repository holds the app and no agents. The one thing that deploys from `main` is the relay Worker in `relay/`. Cloudflare Workers Builds deploys it, once the owner connects it. CI runs the checks of `bun run check` on each pull request and on `main`, split in jobs that run at the same time (`.github/workflows/ci.yml`). A host gets a new version when its project updates `@jrnxf/tiller`. See "Update" in `docs/host.md`.

## Contents

- [Before the merge](#before-the-merge)
- [After the merge](#after-the-merge)
- [A change of the Agent SDK or of Bun](#a-change-of-the-agent-sdk-or-of-bun)
- [The 7-day digest check](#the-7-day-digest-check)
- [The event watcher checks](#the-event-watcher-checks)
- [Version and tag](#version-and-tag)

## Before the merge

1. Run `bun run check`. It must pass with no warning (criteria 28 and 68). It runs typecheck, lint, format check, `bun test` (with the tests of `relay/`), the pack check (`bun run pack:check`) and the Playwright tests. The pack check packs the app, installs the tarball into a copy of each example project, and runs the type check, the tests and `tiller check` of each copy. It needs the network for `bun install`, or a warm Bun cache, and Postgres 17. It takes about 3 to 4 minutes.
2. Run `bun run test:sandbox` on a Linux machine with rootless Podman (criterion 49 of the [coding agent spec](specs/m4-coding-agent.md)). `bun run check` does not run it. It needs the proxy image, as steps 5 to 7 of "The sandbox" in `docs/host.md` show, and the sandbox image built from the files of the same checkout (`bun platform/cli.ts sandbox ensure`): the suite refuses an image that does not fit. It also needs HTTPS to `registry.npmjs.org`. It pulls nothing. Its sweeper test starts a Postgres, and skips when `initdb` is not on `PATH`. Each test that runs must pass with no warning.
3. Run `bun run test:live`. It calls the real model and costs tokens. It needs these credentials in the environment:
   - `CLAUDE_CODE_OAUTH_TOKEN` for the plan-pool tests. With none, those tests use the stored login of the machine.
   - `TILLER_LIVE_PLAN_TOKEN_FILE` for the sandbox tests (`bun run test:live sandbox`) and the coding test (`bun run test:live coding`): the path of a file that holds the plan token. The test reads the file itself, so the token is not on the command line. With no such file, these tests use `CLAUDE_CODE_OAUTH_TOKEN`, and with neither they skip.
   - `ANTHROPIC_API_KEY` for the API-pool tests.

   Run one file with `bun run test:live <part of the name>`, for example `bun run test:live steer`. Run all files before a release. Also run it before a change of the Agent SDK version.

   These checks need rootless Podman and the sandbox image, as step 2 does:
   - `bun run test:live agent-skills` runs `claude` in a real sandbox with a skill of the agent project and a skill of the repository of the same name. It uses a fake model API, so it costs nothing. It checks that `claude` loads the plugin from the read-only mount, runs `/shared:<name>`, lists the skills that the init check expects, gives an agent with no skills none, and leaves the work tree clean. It also checks that code of the run cannot write a skill, and that a follow-up loads no skill that the owner removed.
   - `bun run test:live sandbox` runs `claude` in a real sandbox, with a local bare repository in place of GitHub. Its memory check also needs the volume `tiller-run-bench-golden-babel`, and skips without it. A machine that ran `v0.1.0-pre.37` or older has it under the old name. Copy it once: `podman volume create tiller-run-bench-golden-babel && podman volume export agents-run-bench-golden-babel | podman volume import tiller-run-bench-golden-babel -`.
   - `bun run test:live coding` clones a real repository through the GitHub App and opens a real pull request. It needs `TILLER_LIVE_GITHUB_APP_ID` (the id of the App), `TILLER_LIVE_GITHUB_APP_KEY_FILE` (the path of the PEM file of its key) and `TILLER_LIVE_REPOSITORY` (a scratch repository with the App, as `owner/name`). It skips without one of them. At its end it closes the pull request and deletes its branch.
4. Do the phone check (criterion 22). Use an iPhone with iOS 16.4 or later, and the UI on its Home Screen.
   1. Open `PUBLIC_ORIGIN` on the phone over the private network. Check that the browser trusts the certificate.
   2. Add the UI to the Home Screen. Open it from there.
   3. Turn on notifications with the button in the UI.
   4. Start a run that needs an approval.
   5. Check that a notification arrives in 10 seconds or less.
   6. Tap it. Check that the approval screen of that run opens.
   7. Tap Approve. Check that the run continues.

   If step 5 fails, the fallback is Pushover (spec 5.12 and risk R12). Stop the release and tell the owner.
5. Merge the pull request into `main`.

## After the merge

6. Wait for the Check workflow on the merge commit. It must pass. If the release changes `relay/`, check that the Cloudflare build of `tiller-relay` passed.
7. In a project that runs on a host, update `@jrnxf/tiller` to the merge commit and deploy it. The deploy must run `tiller sandbox ensure` as the account of the service after the install and before the restart (step 5 of "The sandbox" in `docs/host.md`). It builds the sandbox image when the version of the Agent SDK or a file of `sandbox/` changed, and pulls a new proxy image, and does nothing otherwise. A run of an agent with a workspace fails at its start when the image does not fit the service. Open the UI on the host. Check that the Agents list shows and that no run is stuck.

## A change of the Agent SDK, of Bun or of the browser

The sandbox image holds its own `claude`, its own Bun and its own browser. Do these steps in the pull request that changes one of them.

1. After a bump of `@anthropic-ai/claude-agent-sdk`, read the `version` in the `manifest.json` of the new SDK. That is the version of its bundled `claude`. When it changed, the service refuses each image that holds the old `claude`.
2. Build the image again and check it. In this repository, run `bun platform/cli.ts sandbox ensure` as the account that runs the sandbox tests. It builds a new image when the `claude` version changed, and checks its labels.
3. Read the label `tiller.claude` of the new image, as step 6 of "The sandbox" in `docs/host.md` shows. It must equal the version of step 1.
4. Run `bun run test:sandbox` and the two live checks of the coding agent (steps 2 and 3 of "Before the merge").
5. After a bump of Bun in `package.json`, also change `BUN_VERSION` and `BUN_SHA256` in `sandbox/Containerfile`. `BUN_VERSION` is in two stages of that file. Take the checksum from the release page of that Bun version. No check finds a Bun version in the image that differs from `package.json`.
6. To change `agent-browser`, change `AGENT_BROWSER_VERSION` in both stages of `sandbox/Containerfile` and `AGENT_BROWSER_SHA256` to the checksum of `agent-browser-linux-x64` of that GitHub release. To change the browser, change `CHROMIUM_VERSION` to the version of `chromium-headless-shell` at `DEBIAN_SNAPSHOT`. The build opens a page and takes a screenshot, so a browser that does not work fails it.
7. To change `uv`, change `UV_VERSION` in both stages of `sandbox/Containerfile` and `UV_SHA256` to the checksum of `uv-x86_64-unknown-linux-gnu.tar.gz` in the file `sha256.sum` of that GitHub release.
8. Each change of a file of `sandbox/` needs a new build of the image on the host before the service restarts: `tiller sandbox ensure` (step 5 of "The sandbox" in `docs/host.md`) builds it, with the check that `tiller sandbox build` skips. The change that added the browser and `agent-browser` is one.

## The 7-day digest check

Criterion 27: on the host, the digest runs for 7 days in a row with no manual action. A first release waits for this check. The host runs the owner's project, which holds the digest agent of [examples/daily-digest](../examples/daily-digest).

1. Set the feed list. In the web UI, open `daily-digest`, then the Store tab, then Add key. Name it `feeds`, add one URL per item and save. The row shows the list and its new time. Or, on the host in the folder of the project, run `./node_modules/.bin/tiller store set daily-digest feeds '["https://example.com/feed.xml"]'` as the account, with the service environment from `--env-file`, as in step 7 of the install in `docs/host.md`. Check it with `./node_modules/.bin/tiller store get daily-digest feeds` in the same way.
2. Set the mail variables (`SMTP_*`, `MAIL_FROM`, `MAIL_TO`) and `ANTHROPIC_API_KEY`.
3. Note the start day. The schedule is 07:00 UTC each day.
4. Each day for 7 days, check the run feed of `daily-digest`. Do not start or retry a run by hand.
5. Each day, check that one mail arrived, or that the run says it found no new item.
6. After day 7, the check passes if all 7 slots ran with no manual action. If the service was down at a slot, the run must start late inside the 12-hour catch-up window and say so in its transcript.

A failed day restarts the count. Fix the cause first.

## The event watcher checks

Run these checks on the host after the relay setup and the GitHub App setup of `docs/host.md`. Run a check again after a change of the part that it covers. Use a scratch repository that has the GitHub App and a check that you can break.

### The public path check

1. From outside the private network, run the public path check, as "Check the path" in `docs/host.md` shows. It must show no `FAIL` line (criterion 50).
2. If a path outside the route of the relay answers 404, find the server that sent it. No answer may come from the service (criterion 51).
3. Check that the router and the host have no port forward and no tunnel to the host (criterion 51).
4. Do this step by hand, because the script of step 1 proves no part of criterion 52. Break the check of the scratch repository. In the GitHub App, read the time of the delivery. In the UI, read the start time of the run. The run must start 30s or less after the delivery, and only one run must start (criterion 52).

### The delivery check

1. Run the delivery check, as "Check the path" in `docs/host.md` shows. Each delivery after the relay setup must show OK.
2. Redeliver the delivery of a run, as "Redeliver events" in `docs/host.md` shows. No second run may start (criterion 54).
3. Run a failed job of the scratch repository again. Check if GitHub sends a new `check_suite` delivery, and record the result in the event watcher spec.

### The stopped service check

1. Stop the service.
2. Make 3 check suites fail on the scratch repository.
3. Start the service inside the keep time of the queue.
4. Check that 3 runs start with no other action (criterion 55).

### The GitHub credential check

Run the GitHub credential check of the event watcher spec (section 2.1), a one-time script kept outside this repository, with an installation token of the App. The read of a repository without the App must fail (criterion 62). Do not turn on its write probe.

### The host trial

1. Break the check of the scratch repository with one commit.
2. Check that the phone gets one notification in 5m or less.
3. Check that the diagnosis names the commit that broke the check.
4. Make the check pass again.
5. Do steps 1 to 4 three times. All 3 tries must pass (criterion 67).

## Version and tag

A release is a version tag on `main` and a GitHub release that carries the packed app as a `.tgz` file with the runner binaries and their `SHA256SUMS`. The release file is the release: nothing goes to npm, and `"private": true` in `package.json` makes `npm publish` refuse. A project installs the app from the URL of that file, `https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz`. The Release workflow (`.github/workflows/release.yml`) makes the release when a version tag is pushed.

`bun pm pack` names the file after the package: `@jrnxf/tiller` at `0.1.0-pre.36` gives `jrnxf-tiller-0.1.0-pre.36.tgz`. The releases up to `0.1.0-pre.35` carry `jrnxf-agents-<version>.tgz`, from the old package name.

1. Bump `version` in `package.json` in its own pull request. In the same pull request, change the release URL of `@jrnxf/tiller` to the new version in `examples/*/package.json` and in the three items of `registry.json` that list it. Before 0.1.0, the version is `0.1.0-pre.<n>`, one more than the last release. The new URL answers 404 until the tag of step 3 makes the release. The pack check does not read it.
2. Merge it. The tag waits for the owner. Wait for the Check workflow on the merge commit. It must pass.
3. Tag the merge commit and push the tag:

   ```sh
   git tag -a v0.1.0-pre.7 -m 0.1.0-pre.7 <merge commit>
   git push origin v0.1.0-pre.7
   ```

4. The push starts the Release workflow. It does these steps, and stops at the first that fails:
   1. It refuses a tag that is not on `main`, or whose `package.json` version is not the tag without its `v`.
   2. It packs the tag with `bun install --frozen-lockfile` and `bun pm pack`. The pack builds the console and the type declarations.
   3. It builds `tiller-runner-linux-x64`, `tiller-runner-linux-arm64` and `tiller-runner-darwin-arm64` from the tag with `scripts/build-runner.ts --sums`, which also writes `SHA256SUMS` in the format that `sha256sum -c` reads (runner issue 35).
   4. It checks that the `.tgz` file holds the version of the tag.
   5. It makes the GitHub release with the `.tgz` file, the runner binaries and `SHA256SUMS`, in one call. A version with a `-`, such as `0.1.0-pre.7`, is marked as a pre-release.

   Watch the run with `gh run watch`, or in the Actions tab.

5. Edit the notes of the release to say what changed for a user.
6. Check that the release has the file: `gh release view v0.1.0-pre.7 --json assets --jq '.assets[].name'` must list the `.tgz` file.
7. In each project, install the new release file, run its checks, and commit `package.json` and `bun.lock`:

   ```sh
   bun add @jrnxf/tiller@https://github.com/jrnxf/tiller/releases/download/v0.1.0-pre.7/jrnxf-tiller-0.1.0-pre.7.tgz
   ```

Never replace the file of a release. Releases are immutable (Settings, then General, then Releases), so GitHub never lets a release file change, and a project keeps the hash of the file in `bun.lock`. A fix is a new version.

### Run a release again

Run the workflow by hand for a tag that exists, for example after a failed run. If the release already has the `.tgz` file, the run downloads it, checks its version and makes nothing. It builds no runner binary: an immutable release takes no new file, so a release made without them stays without them. If the release does not exist, the run packs the tag and makes it. Do a dry run first. It packs and checks the tag, and makes no release:

```sh
gh workflow run release.yml -f tag=v0.1.0-pre.7 -f dry_run=true
gh workflow run release.yml -f tag=v0.1.0-pre.7
```
