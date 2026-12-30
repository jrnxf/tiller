# The remote install keeps every old runner version

Status: built in PR 1003. Found in the review of PR 816.

## Known gaps

- A process that starts from an old folder between the check and the remove (a Reconnect from another app at that moment) loses its folder. The window is a few milliseconds.
- A process that runs the binary of an old folder under a path that names neither the folder nor its real path, such as through a link from another folder, is not seen. The runner starts its server with its own executable path (`process.execPath`, runner/main.ts), so this needs a hand-made start.
- An install that another app runs at the same time is seen only by the time of its download files: a download that writes nothing for 60 minutes, or a folder with no binary that stays unchanged that long, counts as stale and goes. No lock file guards the folder: a lock that a killed install leaves needs the same time rule, and a lock held through a download would make a second app wait for it.

Spec: [the desktop shell](../spec.md), section 5.26, a machine over SSH (the install).

## What happens

The install script puts the runner binary of each app version in its own folder: `$HOME/.tiller/runner/versions/<version>/tiller-runner` (`desktop/main/remote/install.ts:195-196`). It never removes the folder of an older version. So each app update adds one more folder on each remote machine.

The review of PR 816 put each binary at about 200MB. Not measured here.

## Why

The disk of a small home server or a VPS fills over time with binaries that no runner uses.

## What to do

After a new version starts and answers, remove each folder under `versions/` except the new version and the one before it. Keep the previous version, so a step back works with no download. Never remove the folder of a runner that still runs.

## Acceptance check

- After three installs of three versions, the host holds two version folders: the newest and the one before it.
- A runner that runs from an older folder keeps its folder until it stops.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

One test of the install script in `desktop/main/remote/install.test.ts`, bug name "each install keeps every old runner version on the host".

## Dependencies

None.

<!--
Sources of each fact:
- The versions folder and no removal: read, desktop/main/remote/install.ts:6, :190-230 and :281 on origin/main 78884c641.
- About 200MB each: from the review of PR 816. Not measured here.
-->
